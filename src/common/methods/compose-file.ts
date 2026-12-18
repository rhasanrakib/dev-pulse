import { parse } from 'yaml';
import { IMAGE_VARIABLE } from '../constants/compose-file.constants';
const MAX_COMPOSE_BYTES = 64 * 1024;

/** The compose file a new Service starts with. */
export function defaultCompose(hostPort: number | null, containerPort: number | null): string {
  const lines = [
    'services:',
    '  app:',
    `    image: \${${IMAGE_VARIABLE}}`,
    '    restart: unless-stopped',
    '    env_file:',
    '      - path: .env',
    '        required: false',
  ];
  if (hostPort && containerPort) {
    lines.push('    ports:', `      - "127.0.0.1:${hostPort}:${containerPort}"`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Checks a Service's compose file before it is saved. Returns the error to
 * show, or null. Docker runs `docker compose config` on the server too.
 */
export function composeError(text: string): string | null {
  if (!text.trim()) return 'The compose file is empty';
  if (Buffer.byteLength(text) > MAX_COMPOSE_BYTES) return 'The compose file is larger than 64 KB';
  let doc: any;
  try {
    doc = parse(text, { maxAliasCount: 50 });
  } catch (err) {
    return `Not valid YAML: ${(err as Error).message.split('\n')[0]}`;
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 'The compose file must be a YAML mapping';
  const services = doc.services;
  if (!services || typeof services !== 'object' || Array.isArray(services) || Object.keys(services).length === 0) {
    return 'The compose file needs a "services" section with at least one service';
  }
  const names = Object.keys(services);
  for (const name of names) {
    const svc = services[name];
    if (!svc || typeof svc !== 'object') return `Service "${name}" is empty`;
    if (svc.build !== undefined) {
      return `Service "${name}" has "build": images are built on the build server, so use image: \${${IMAGE_VARIABLE}}`;
    }
  }
  const usesImage = names.some((n) => typeof services[n].image === 'string' && new RegExp(`\\$\\{?${IMAGE_VARIABLE}\\b`).test(services[n].image));
  if (!usesImage) return `One service must use the built image: image: \${${IMAGE_VARIABLE}}`;
  return null;
}
