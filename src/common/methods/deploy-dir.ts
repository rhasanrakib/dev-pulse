import { cmd, sudo } from './shell-quote';

/**
 * Creates a Server's deploy folder (or a Service folder inside it) if it is
 * missing, then checks it can be written: by the SSH user, or by root when
 * the Server uses sudo.
 */
export function deployDirCommand(dir: string, useSudo: boolean): string {
  return cmd([...sudo(useSudo), 'sh', '-c', 'mkdir -p -- "$1" && test -w "$1"', 'sh', dir]);
}

/** What to do when the deploy folder can't be written. */
export function deployDirFix(user: string, root: string, useSudo: boolean, short = false): string {
  if (useSudo) return `sudo could not create ${root}; check that it is not on a read-only disk`;
  const fix = `sudo mkdir -p ${root} && sudo chown -R ${user} ${root}`;
  return short
    ? `${user} can't write ${root}. Run: ${fix}`
    : `${user} can't write ${root}. On the server, run: ${fix}. Or turn on sudo for this Server, or set its deploy directory to a folder ${user} owns`;
}
