import { createHash } from 'node:crypto';
import { cmd, sudo } from './shell-quote';
import { isNginxPath } from './deploy-validators';
import { NGINX_DIRS } from '../constants/deploy-validators.constants';
import type { NginxConfSummary, NginxScan, NginxChange } from '../interfaces/nginx-conf.interface';
import { NGINX_SCAN_SCRIPT, NGINX_APPLY_SCRIPT } from '../constants/nginx-conf.constants';

export function sha256(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Removes `# …` comments, keeping `#` inside quotes. */
function stripComments(text: string): string {
  return text.replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|#[^\n]*/g, (_m, quoted: string | undefined) => quoted ?? '');
}

function unquote(token: string): string {
  return token.replace(/^(['"])(.*)\1$/, '$2');
}

/**
 * Reads the directives Dev Pulse shows from an nginx file. Not a full
 * parser: it reads `name args;` statements anywhere in the file, which is
 * enough for server blocks.
 */
export function parseNginxConf(text: string): NginxConfSummary {
  const out: NginxConfSummary = { serverNames: [], listen: [], proxyPass: [], root: null, redirect: null, sslCertificate: null };
  const statement = /(?<=^|[;{}])\s*(server_name|listen|proxy_pass|ssl_certificate|root|return)\s+([^;{}]*);/g;
  for (const m of stripComments(text).matchAll(statement)) {
    const args = m[2].trim().split(/\s+/).filter(Boolean).map(unquote);
    if (args.length === 0) continue;
    switch (m[1]) {
      case 'server_name':
        for (const name of args) {
          if (name !== '_' && name !== '""' && !out.serverNames.includes(name)) out.serverNames.push(name);
        }
        break;
      case 'listen': {
        const value = args.join(' ');
        if (!out.listen.includes(value)) out.listen.push(value);
        break;
      }
      case 'proxy_pass':
        if (!out.proxyPass.includes(args[0])) out.proxyPass.push(args[0]);
        break;
      case 'root':
        out.root ??= args[0];
        break;
      case 'return':
        if (/^30[1278]$/.test(args[0]) && args[1]) out.redirect ??= args[1];
        break;
      case 'ssl_certificate':
        out.sslCertificate ??= args[0];
        break;
    }
  }
  return out;
}

export function nginxScanCommand(useSudo: boolean): string {
  return cmd([...sudo(useSudo), 'sh', '-c', NGINX_SCAN_SCRIPT]);
}

/** Reads `nginxScanCommand` output. Paths outside the nginx directories are dropped. */
export function parseNginxScan(output: string): NginxScan {
  const scan: NginxScan = { dirs: [], files: [], links: [] };
  const lines = output.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const [kind, path, extra] = lines[i].split('\t');
    if (kind === 'D' && (NGINX_DIRS as readonly string[]).includes(path)) scan.dirs.push(path);
    else if (kind === 'F') {
      const b64 = lines[++i] ?? '';
      if (!isNginxPath(path ?? '')) continue;
      const bytes = Buffer.from(b64, 'base64');
      scan.files.push({ path, content: bytes.toString('utf8'), size: bytes.length, sha256: sha256(bytes) });
    } else if (kind === 'B' && isNginxPath(path ?? '')) {
      scan.files.push({ path, content: null, size: Number(extra) || 0, sha256: null });
    } else if (kind === 'L' && isNginxPath(path ?? '')) {
      scan.links.push({ path, target: extra ?? '' });
    }
  }
  return scan;
}

export function nginxApplyCommand(change: NginxChange, path: string, wantSha: string, extra: string, useSudo: boolean): string {
  if (!isNginxPath(path)) throw new Error(`Not an nginx file: ${path}`);
  if (extra && !isNginxPath(extra)) throw new Error(`Not an nginx file: ${extra}`);
  if (wantSha !== 'none' && !/^[a-f0-9]{64}$/.test(wantSha)) throw new Error('Bad checksum');
  return cmd([...sudo(useSudo), 'sh', '-c', NGINX_APPLY_SCRIPT, 'sh', change, path, wantSha, extra]);
}

/** Output lines without the script's own markers. */
export function applyOutput(stdout: string, stderr = ''): string {
  return `${stdout}${stderr}`
    .split('\n')
    .filter((l) => !/^DEVPULSE_(DRIFT|RESTORED)/.test(l))
    .map((l) => l.replace(/^DEVPULSE_ERROR /, ''))
    .join('\n')
    .trim();
}
