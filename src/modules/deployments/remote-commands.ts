import { cmd, pipeline, sudo } from '../../common/methods/shell-quote';
import { READ_COMPOSE_SCRIPT } from '../../common/constants/deployments.constants';
import type { ComposeContainer } from './interfaces/remote-commands.interface';

/**
 * Remote commands the deployment pipeline runs. Every value is quoted by
 * `cmd`; paths and names are validated before they get here.
 */

/** Compose arguments shared by every compose command for one Service. */
function compose(useSudo: boolean, image: string, project: string, dir: string, args: string[]): string {
  return cmd([
    ...sudo(useSudo),
    'env',
    `DEVPULSE_IMAGE=${image}`,
    'docker',
    'compose',
    '--project-directory',
    dir,
    '-f',
    `${dir}/compose.yaml`,
    '-p',
    project,
    ...args,
  ]);
}

export const remote = {
  mktemp: () => cmd(['mktemp', '-d', '-t', 'devpulse-build-XXXXXXXX']),

  removeDir: (dir: string) => cmd(['rm', '-rf', '--', dir]),

  build: (useSudo: boolean, dockerfile: string, context: string, tag: string, labels: Record<string, string>) =>
    cmd([
      ...sudo(useSudo),
      'env',
      'DOCKER_BUILDKIT=1',
      'docker',
      'build',
      '--progress=plain',
      '-f',
      dockerfile,
      '-t',
      tag,
      ...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]),
      '--',
      context,
    ]),

  readCompose: (checkout: string, path: string) => cmd(['sh', '-c', READ_COMPOSE_SCRIPT, 'sh', checkout, path]),

  /**
   * `docker compose build` of one service, from the build copy of the repo's compose file.
   * It runs in a pty, so BuildKit would redraw its progress table every few
   * hundred ms and flood the stored log; plain progress prints each line once.
   */
  composeBuild: (useSudo: boolean, dir: string, file: string, project: string, service: string) =>
    cmd([
      ...sudo(useSudo),
      'env',
      'BUILDKIT_PROGRESS=plain',
      'COMPOSE_PROGRESS=plain',
      'docker',
      'compose',
      '--project-directory',
      dir,
      '-f',
      file,
      '-p',
      project,
      'build',
      service,
    ]),

  imageExists: (useSudo: boolean, tag: string) => cmd([...sudo(useSudo), 'docker', 'image', 'inspect', '--format', '{{.Id}}', tag]),

  save: (useSudo: boolean, tag: string) => pipeline(cmd([...sudo(useSudo), 'docker', 'save', tag]), cmd(['gzip', '-1'])),

  load: (useSudo: boolean) => pipeline(cmd(['gunzip']), cmd([...sudo(useSudo), 'docker', 'load'])),

  /** Image tags of one repository, newest first. */
  listImages: (useSudo: boolean, repository: string) =>
    cmd([...sudo(useSudo), 'docker', 'image', 'ls', '--format', '{{.Repository}}:{{.Tag}}', repository]),

  removeImages: (useSudo: boolean, tags: string[]) => cmd([...sudo(useSudo), 'docker', 'image', 'rm', ...tags]),

  composeConfig: (useSudo: boolean, image: string, project: string, dir: string) =>
    compose(useSudo, image, project, dir, ['config', '--quiet']),

  composeUp: (useSudo: boolean, image: string, project: string, dir: string) =>
    compose(useSudo, image, project, dir, ['up', '--detach', '--remove-orphans']),

  composePs: (useSudo: boolean, image: string, project: string, dir: string) =>
    compose(useSudo, image, project, dir, ['ps', '--all', '--format', 'json']),

  composeLogs: (useSudo: boolean, image: string, project: string, dir: string, tail: number, follow: boolean) =>
    compose(useSudo, image, project, dir, ['logs', '--no-color', '--timestamps', '--tail', String(tail), ...(follow ? ['--follow'] : [])]),

  composeDown: (useSudo: boolean, image: string, project: string, dir: string) =>
    compose(useSudo, image, project, dir, ['down', '--remove-orphans']),
};

/** Parses compose ps JSON: an array (older Compose) or one object per line (newer). */
export function parseComposePs(stdout: string): ComposeContainer[] {
  const text = stdout.trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return text
      .split('\n')
      .map((l) => {
        try {
          return JSON.parse(l) as ComposeContainer;
        } catch {
          return null;
        }
      })
      .filter((c): c is ComposeContainer => !!c);
  }
}

/**
 * Whether a Service's containers are up: each is running (and healthy, if it
 * has a healthcheck), or has exited with code 0 (a one-off job).
 */
export function containersReady(containers: ComposeContainer[]): { ready: boolean; failed: boolean; summary: string } {
  if (containers.length === 0) return { ready: false, failed: false, summary: 'no containers yet' };
  let ready = true;
  let failed = false;
  const parts = containers.map((c) => {
    const state = (c.State ?? '').toLowerCase();
    const health = (c.Health ?? '').toLowerCase();
    const ok = (state === 'running' && (health === '' || health === 'healthy')) || (state === 'exited' && c.ExitCode === 0);
    if (!ok) ready = false;
    if (health === 'unhealthy' || (state === 'exited' && c.ExitCode !== 0) || state === 'dead') failed = true;
    return `${c.Service ?? c.Name ?? '?'}: ${state}${health ? ` (${health})` : ''}${state === 'exited' ? ` code ${c.ExitCode}` : ''}`;
  });
  return { ready, failed, summary: parts.join(', ') };
}
