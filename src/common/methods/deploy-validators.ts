/**
 * Validation for every value that reaches a remote command, a file path or
 * an nginx file on a Server. Quoting (shell-quote.ts) stops shell injection;
 * these checks also stop argument injection (a leading `-`), path traversal
 * and config injection (newlines or `;` in nginx values).
 */

/** Lowercase kebab-case slug, as used for Services and image names. */
export function isSlug(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 63;
}

/** A git branch: a safe subset of `git check-ref-format --branch`. */
export function isBranchName(value: string): boolean {
  if (!value || value.length > 200) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(value)) return false;
  if (value.startsWith('-') || value.startsWith('/') || value.endsWith('/') || value.endsWith('.')) return false;
  if (value.includes('..') || value.includes('//') || value.endsWith('.lock')) return false;
  return value.split('/').every((part) => part && !part.startsWith('.'));
}

/** A full 40-character (or 64 for SHA-256 repos) commit id. */
export function isCommitSha(value: string): boolean {
  return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value);
}

/**
 * A git remote reached over SSH: `git@host:org/repo.git` or
 * `ssh://git@host[:port]/org/repo.git`.
 */
export function isSshRepoUrl(value: string): boolean {
  if (!value || value.length > 300 || /\s/.test(value)) return false;
  const scp = /^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):([A-Za-z0-9._~/-]+?)(\.git)?\/?$/.exec(value);
  if (scp) return isHostname(scp[1]) && isRelativePath(scp[2]);
  const ssh = /^ssh:\/\/(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+)(?::(\d{1,5}))?\/([A-Za-z0-9._~/-]+?)(\.git)?\/?$/.exec(value);
  if (ssh) return isHostname(ssh[1]) && (!ssh[2] || isPort(Number(ssh[2]))) && isRelativePath(ssh[3]);
  return false;
}

/** The host part of an SSH repo URL, for display. */
export function repoHost(value: string): string {
  const m = /^(?:ssh:\/\/)?(?:[^@/]+@)?([^:/]+)/.exec(value);
  return m ? m[1] : value;
}

/**
 * A relative path inside a workspace: no leading `/` or `-`, no `..`
 * segment, no control characters. `.` is allowed (the root).
 */
export function isRelativePath(value: string): boolean {
  if (!value || value.length > 300) return false;
  if (value === '.') return true;
  if (/[\x00-\x1f\\]/.test(value)) return false;
  if (value.startsWith('/') || value.startsWith('-')) return false;
  if (!/^[A-Za-z0-9._@+/-]+$/.test(value)) return false;
  return value.split('/').every((part) => part !== '..' && part !== '');
}

/** An absolute directory for deployments on a Server, e.g. /opt/devpulse. */
export function isAbsoluteDir(value: string): boolean {
  if (!value.startsWith('/') || value.length > 200) return false;
  const rest = value.slice(1).replace(/\/$/, '');
  return rest !== '' && isRelativePath(rest);
}

/** A DNS hostname (no wildcard), or an IPv4 address. */
export function isHostname(value: string): boolean {
  if (!value || value.length > 253) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return value.split('.').every((n) => Number(n) <= 255);
  return value
    .split('.')
    .every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}

/** A domain for nginx `server_name` / certbot: hostname, optionally `*.` wildcard. */
export function isDomain(value: string): boolean {
  const v = value.startsWith('*.') ? value.slice(2) : value;
  return isHostname(v) && v.includes('.') && !/^\d{1,3}(\.\d{1,3}){3}$/.test(v);
}

export function isPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

/** A Unix user name for SSH logins. */
export function isUnixUser(value: string): boolean {
  return /^[a-z_][a-z0-9_-]{0,31}$/.test(value);
}

/** The nginx directories Dev Pulse scans and may write to. */
export const NGINX_DIRS = ['/etc/nginx/sites-available', '/etc/nginx/sites-enabled', '/etc/nginx/conf.d'] as const;
export type NginxDir = (typeof NGINX_DIRS)[number];

/** A file name inside one of the nginx directories (no path). */
export function isNginxFileName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value) && !value.endsWith('.bak') && value !== '.' && value !== '..';
}

/** Absolute path of a file directly inside an allowed nginx directory. */
export function isNginxPath(value: string): boolean {
  const slash = value.lastIndexOf('/');
  return (NGINX_DIRS as readonly string[]).includes(value.slice(0, slash)) && isNginxFileName(value.slice(slash + 1));
}

/** An env-file key, as Docker Compose reads them. */
export function isEnvKey(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(value);
}

/** A Docker image reference created by Dev Pulse: `devpulse/<name>:<tag>`. */
export function isImageTag(value: string): boolean {
  return /^devpulse\/[a-z0-9]+(?:[._-][a-z0-9]+)*:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(value);
}

/** Splits a comma/space/newline separated list, trimming and dropping blanks. */
export function splitList(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}
