/**
 * Makes sbin directories reachable: a non-login SSH session on Debian/Ubuntu
 * has no /usr/sbin on PATH, where nginx lives.
 */
export const PATH_PREFIX = 'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"; export PATH;';
