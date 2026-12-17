import { cmd } from '../../common/methods/shell-quote';

/**
 * Shell lines that make a deploy key, read from stdin, the only identity git
 * uses for the rest of the script. The key lives in a private temp dir that
 * is removed on exit, and is never in argv.
 */
const WITH_STDIN_KEY = [
  'set -e',
  'd=$(mktemp -d)',
  'trap \'rm -rf "$d"\' EXIT',
  'cat > "$d/key"',
  'chmod 600 "$d/key"',
  'export GIT_SSH_COMMAND="ssh -i $d/key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=20"',
  'export GIT_TERMINAL_PROMPT=0',
].join('\n');

/** `git ls-remote` for one branch; exit 2 when the branch does not exist. */
export function gitLsRemoteCommand(url: string, branch: string): string {
  return cmd(['sh', '-c', `${WITH_STDIN_KEY}\ngit ls-remote --exit-code --heads -- "$1" "refs/heads/$2"`, 'sh', url, branch]);
}

/**
 * Shallow-clones `branch` of `url` into `dir` (which must not exist) with the
 * key on stdin, then checks out `sha` when given. Prints the commit as
 * `DEVPULSE_COMMIT <sha>` / `DEVPULSE_AUTHOR …` / `DEVPULSE_SUBJECT …` lines.
 */
export function gitCloneCommand(url: string, branch: string, dir: string, sha: string | null): string {
  const script = `${WITH_STDIN_KEY}
git clone --depth 1 --single-branch --branch "$2" -- "$1" "$3"
cd "$3"
if [ -n "$4" ] && [ "$(git rev-parse HEAD)" != "$4" ]; then
  git fetch --depth 1 origin "$4"
  git checkout --quiet --detach "$4"
fi
echo "DEVPULSE_COMMIT $(git rev-parse HEAD)"
echo "DEVPULSE_AUTHOR $(git log -1 --format=%an)"
echo "DEVPULSE_SUBJECT $(git log -1 --format=%s)"`;
  return cmd(['sh', '-c', script, 'sh', url, branch, dir, sha ?? '']);
}

/** Commit details from the marker lines gitCloneCommand prints. */
export function parseCloneOutput(output: string): { sha: string | null; author: string | null; message: string | null } {
  const pick = (k: string) => new RegExp(`^DEVPULSE_${k} (.*)$`, 'm').exec(output)?.[1]?.trim() || null;
  const sha = pick('COMMIT');
  return { sha: sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null, author: pick('AUTHOR'), message: pick('SUBJECT') };
}
