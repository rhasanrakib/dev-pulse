import crypto from 'node:crypto';

/** What a GitHub or GitLab push webhook asked for. */
export interface PushEvent {
  provider: 'github' | 'gitlab';
  branch: string;
  sha: string | null;
  message: string | null;
  author: string | null;
  /** True when the push deleted the branch. */
  deleted: boolean;
  /** Changed paths, or null when the payload doesn't list them all. */
  files: string[] | null;
}

export type HookProvider = 'github' | 'gitlab' | null;

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Which git host sent the request, from its headers. */
export function hookProvider(headers: Record<string, string | string[] | undefined>): HookProvider {
  if (headers['x-github-event']) return 'github';
  if (headers['x-gitlab-event']) return 'gitlab';
  return null;
}

/**
 * GitHub signs the raw body with HMAC-SHA256 (`X-Hub-Signature-256`);
 * GitLab sends the secret itself (`X-Gitlab-Token`). Both compared in
 * constant time.
 */
export function verifyHook(provider: HookProvider, headers: Record<string, string | string[] | undefined>, rawBody: Buffer, secret: string): boolean {
  if (provider === 'github') {
    const sig = headers['x-hub-signature-256'];
    if (typeof sig !== 'string' || !sig.startsWith('sha256=')) return false;
    const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    return safeEqual(sig, expected);
  }
  if (provider === 'gitlab') {
    const token = headers['x-gitlab-token'];
    return typeof token === 'string' && safeEqual(token, secret);
  }
  return false;
}

/** The event name: `push`, `ping`, … (GitLab's "Push Hook" becomes `push`). */
export function hookEvent(provider: HookProvider, headers: Record<string, string | string[] | undefined>): string {
  const raw = String(headers[provider === 'github' ? 'x-github-event' : 'x-gitlab-event'] ?? '').toLowerCase();
  if (provider === 'gitlab') return raw === 'push hook' ? 'push' : raw.replace(/ hook$/, '');
  return raw;
}

const ZERO_SHA = /^0+$/;

/** Reads a push payload from either host. Returns null if it isn't one. */
export function parsePush(provider: 'github' | 'gitlab', body: any): PushEvent | null {
  if (!body || typeof body !== 'object' || typeof body.ref !== 'string') return null;
  if (!body.ref.startsWith('refs/heads/')) return null; // tags are not deployed
  const branch = body.ref.slice('refs/heads/'.length);
  const after: string | null = typeof body.after === 'string' ? body.after : null;
  const sha = provider === 'gitlab' && typeof body.checkout_sha === 'string' ? body.checkout_sha : after;
  const deleted = provider === 'github' ? body.deleted === true : !!after && ZERO_SHA.test(after);
  const commits: any[] = Array.isArray(body.commits) ? body.commits : [];
  const head = provider === 'github' ? body.head_commit : commits.find((c) => c?.id === sha) ?? commits[commits.length - 1];

  // GitHub lists at most 20 commits, GitLab at most 20 of total_commits_count
  const complete =
    provider === 'github' ? commits.length > 0 && commits.length < 20 : commits.length > 0 && commits.length >= (Number(body.total_commits_count) || commits.length);
  const files = complete
    ? [...new Set(commits.flatMap((c) => [...(c.added ?? []), ...(c.modified ?? []), ...(c.removed ?? [])]).filter((f) => typeof f === 'string'))]
    : null;

  return {
    provider,
    branch,
    sha: sha && /^[0-9a-f]{40,64}$/.test(sha) && !ZERO_SHA.test(sha) ? sha : null,
    message: typeof head?.message === 'string' ? head.message.split('\n')[0].slice(0, 200) : null,
    author: typeof head?.author?.name === 'string' ? head.author.name.slice(0, 100) : null,
    deleted,
    files,
  };
}

/** Turns a watch path into a regex: `**` any depth, `*` within a folder, a plain folder means everything in it. */
function globToRegExp(glob: string): RegExp {
  let pattern = glob.replace(/\/+$/, '');
  if (!/[*?]/.test(pattern)) pattern = `${pattern}{,/**}`;
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (pattern.startsWith('{,/**}', i)) {
      re += '(?:/.*)?';
      i += 5;
    } else if (pattern.startsWith('**/', i)) {
      re += '(?:.*/)?';
      i += 2;
    } else if (pattern.startsWith('**', i)) {
      re += '.*';
      i += 1;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/**
 * Whether a push touched the watched paths. `!pattern` excludes. Unknown
 * file lists (very large pushes) count as a match, so nothing is missed.
 */
export function touchesWatchPaths(files: string[] | null, patterns: string[]): boolean {
  if (patterns.length === 0 || files === null) return true;
  const include = patterns.filter((p) => !p.startsWith('!')).map(globToRegExp);
  const exclude = patterns.filter((p) => p.startsWith('!')).map((p) => globToRegExp(p.slice(1)));
  return files.some((f) => (include.length === 0 || include.some((r) => r.test(f))) && !exclude.some((r) => r.test(f)));
}
