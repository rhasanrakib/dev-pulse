import { isMap, isScalar, isSeq, parseDocument, type Document } from 'yaml';
import { composeError } from './compose-file';
import { IMAGE_VARIABLE } from '../constants/compose-file.constants';
import { isRelativePath } from './deploy-validators';
import type { RepoComposePlan, Svc } from '../interfaces/repo-compose.interface';
import { MAX_REPO_COMPOSE_BYTES } from '../constants/repo-compose.constants';

/** A compose file path inside the repo, such as `apps/api/docker-compose.yml`. */
export function isComposePath(value: string): boolean {
  return isRelativePath(value) && value !== '.' && /\.ya?ml$/i.test(value);
}

/** A compose service name (Compose's own rule). */
export function isComposeServiceName(value: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(value);
}

function load(text: string, file: string): Document {
  const doc = parseDocument(text, { schema: 'failsafe', merge: true, prettyErrors: false });
  if (doc.errors.length) throw new Error(`${file} is not valid YAML: ${doc.errors[0].message.split('\n')[0]}`);
  return doc;
}

/** Removes `names` from a depends_on or links list or map. */
function dropRefs(doc: Document, service: string, key: string, names: string[]) {
  const node = doc.getIn(['services', service, key], true);
  if (isSeq(node)) {
    node.items = node.items.filter((item) => {
      const value = isScalar(item) ? String(item.value) : '';
      return !names.includes(value.split(':')[0]);
    });
    if (node.items.length === 0) doc.deleteIn(['services', service, key]);
  } else if (isMap(node)) {
    for (const n of names) node.delete(n);
    if (node.items.length === 0) doc.deleteIn(['services', service, key]);
  }
}

/** Whether `key` is written in the service itself (not only inherited through `<<:`). */
function ownKey(doc: Document, service: string, key: string): boolean {
  const node = doc.getIn(['services', service], true);
  return isMap(node) && node.has(key);
}

/**
 * Works out which service is the app and makes the build and run files.
 * Throws an Error whose message is shown in the deployment log.
 */
export function planRepoCompose(
  text: string,
  opts: { file: string; service: string | null; imageTag: string; labels: Record<string, string> },
): RepoComposePlan {
  const { file } = opts;
  if (!text.trim()) throw new Error(`${file} is empty`);
  if (Buffer.byteLength(text) > MAX_REPO_COMPOSE_BYTES) throw new Error(`${file} is larger than 64 KB`);

  const doc = load(text, file);
  const js = doc.toJS({ maxAliasCount: 50 }) as { services?: Record<string, Svc> } | null;
  const services = js && typeof js === 'object' ? js.services : undefined;
  if (!services || typeof services !== 'object' || Array.isArray(services) || Object.keys(services).length === 0) {
    throw new Error(`${file} has no services`);
  }
  const names = Object.keys(services);
  const svc = (n: string): Svc => (services[n] && typeof services[n] === 'object' ? services[n] : {});
  const hasBuild = (n: string) => svc(n).build !== undefined && svc(n).build !== null;
  const imageOf = (n: string) => (typeof svc(n).image === 'string' && svc(n).image !== '' ? (svc(n).image as string) : null);
  const profiled = (n: string) => Array.isArray(svc(n).profiles) && (svc(n).profiles as unknown[]).length > 0;

  let app: string;
  if (opts.service) {
    if (!names.includes(opts.service)) {
      throw new Error(`${file} has no service "${opts.service}" (it has ${names.join(', ')}); fix the service name in the Compose tab`);
    }
    app = opts.service;
  } else {
    const building = names.filter((n) => hasBuild(n) && !profiled(n));
    if (building.length === 0) {
      throw new Error(`No service in ${file} has a build: section. Name the service that runs your app in the Compose tab`);
    }
    // Services that build under the same image name are one image
    const distinct = building.filter((n, i) => !imageOf(n) || building.findIndex((m) => imageOf(m) === imageOf(n)) === i);
    if (distinct.length > 1) {
      throw new Error(
        `${distinct.join(', ')} in ${file} each build an image. Name the one this Service deploys in the Compose tab (use one Service per app)`,
      );
    }
    app = building[0];
  }
  if (!isComposeServiceName(app)) throw new Error(`"${app}" is not a valid compose service name`);

  const appImage = imageOf(app);
  const sharing = names.filter((n) => n !== app && appImage !== null && imageOf(n) === appImage);
  const dropped = names.filter((n) => n !== app && !sharing.includes(n) && hasBuild(n));

  // ---- run file -----------------------------------------------------------
  for (const n of [app, ...sharing]) {
    if (hasBuild(n) && !ownKey(doc, n, 'build')) {
      throw new Error(`Service "${n}" in ${file} gets build: through a YAML merge (<<:); write build: in the service itself`);
    }
    doc.deleteIn(['services', n, 'build']);
    doc.setIn(['services', n, 'image'], `\${${IMAGE_VARIABLE}}`);
    // The image is copied to the server, never pulled
    doc.setIn(['services', n, 'pull_policy'], 'never');
  }
  for (const n of dropped) doc.deleteIn(['services', n]);
  if (dropped.length) {
    for (const n of names.filter((x) => !dropped.includes(x))) {
      dropRefs(doc, n, 'depends_on', dropped);
      dropRefs(doc, n, 'links', dropped);
    }
  }
  const runFile = String(doc);
  const runError = composeError(runFile);
  if (runError) throw new Error(`The run file made from ${file} is not usable: ${runError}`);

  // ---- build file ---------------------------------------------------------
  let buildFile: string | null = null;
  if (hasBuild(app)) {
    // (The run-file pass above already refused a build: inherited through <<:)
    const b = load(text, file);
    // Only the app is built; other services may need files that are not here
    for (const n of names) if (n !== app) b.deleteIn(['services', n]);
    for (const key of ['depends_on', 'links', 'volumes_from', 'profiles']) b.deleteIn(['services', app, key]);
    b.setIn(['services', app, 'image'], opts.imageTag);
    const build = b.getIn(['services', app, 'build'], true);
    if (isScalar(build)) b.setIn(['services', app, 'build'], b.createNode({ context: String(build.value) }));
    const labels = b.getIn(['services', app, 'build', 'labels'], true);
    for (const [k, v] of Object.entries(opts.labels)) {
      if (isSeq(labels)) b.addIn(['services', app, 'build', 'labels'], `${k}=${v}`);
      else b.setIn(['services', app, 'build', 'labels', k], v);
    }
    buildFile = String(b);
  }

  return { app, sharing, dropped, buildFile, runFile };
}

/**
 * Reads the output of the read-compose command: a `DEVPULSE_COMPOSE <path>`
 * line, then the file.
 */
export function parseReadCompose(stdout: string): { file: string; text: string } | null {
  const m = /^DEVPULSE_COMPOSE ([^\n]+)\n/.exec(stdout);
  if (!m || !isComposePath(m[1])) return null;
  return { file: m[1], text: stdout.slice(m[0].length) };
}

/** The folder of a compose path, relative to the repo root (`.` for the root). */
export function composeDir(file: string): string {
  const i = file.lastIndexOf('/');
  return i === -1 ? '.' : file.slice(0, i);
}
