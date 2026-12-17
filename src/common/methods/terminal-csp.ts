/**
 * The Content-Security-Policy for the terminal page. xterm.js writes small
 * <style> blocks and style attributes for its grid and colours, so this one
 * page allows inline styles. Scripts stay 'self' only: inline styles cannot
 * run code. The page may also open a WebSocket back to this host.
 */
export function terminalCsp(current: string, host: string): string {
  const directives = current
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .filter((d) => !/^(style-src|style-src-attr|style-src-elem|connect-src)\b/i.test(d));
  const safeHost = /^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host) ? host : '';
  directives.push("style-src 'self' 'unsafe-inline'");
  directives.push(`connect-src 'self'${safeHost ? ` ws://${safeHost} wss://${safeHost}` : ''}`);
  return directives.join(';');
}
