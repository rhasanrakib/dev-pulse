/**
 * Quoting for commands Dev Pulse runs on remote servers over SSH (POSIX sh).
 *
 * Every remote command is built from an argv array: each argument is
 * single-quoted, so no user text can ever become shell syntax. Shell
 * operators (`&&`, `|`) are only ever joined between already-quoted parts,
 * from fixed strings in code.
 */

/** Single-quotes one argument for POSIX sh. */
export function shq(arg: string | number): string {
  const s = String(arg);
  if (s.includes('\0')) throw new Error('Shell argument contains a NUL byte');
  if (s === '') return "''";
  if (/^[A-Za-z0-9_\-+=/.,:@%]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Quotes and joins an argv array into one command. */
export function cmd(argv: ReadonlyArray<string | number>): string {
  if (argv.length === 0) throw new Error('Empty command');
  return argv.map(shq).join(' ');
}

/** Joins already-built commands so each runs only if the previous succeeded. */
export function and(...commands: string[]): string {
  return commands.filter(Boolean).join(' && ');
}

/** Joins already-built commands into a pipeline (fails if any part fails). */
export function pipeline(...commands: string[]): string {
  return `set -o pipefail 2>/dev/null; ${commands.join(' | ')}`;
}

/** argv prefix that runs a command as root when the Server needs sudo. */
export function sudo(useSudo: boolean): string[] {
  return useSudo ? ['sudo', '-n'] : [];
}

/**
 * Writes stdin to `path` with `mode` (creating the parent directory), so file
 * content (secrets included) travels on stdin and never in argv.
 */
export function writeFileCmd(path: string, mode: string, useSudo: boolean): string {
  return cmd([
    ...sudo(useSudo),
    'sh',
    '-c',
    'umask 077; mkdir -p "$(dirname "$1")" && cat > "$1" && chmod "$2" "$1"',
    'sh',
    path,
    mode,
  ]);
}

/**
 * Makes sbin directories reachable: a non-login SSH session on Debian/Ubuntu
 * has no /usr/sbin on PATH, where nginx lives.
 */
export const PATH_PREFIX = 'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"; export PATH;';
