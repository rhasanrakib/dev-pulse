import { describe, expect, it } from '@jest/globals';
import { terminalCsp } from './terminal-csp';

describe('terminalCsp', () => {
  const base = "default-src 'self';script-src 'self';style-src 'self';script-src-attr 'none';object-src 'none'";

  it('allows inline styles and a WebSocket to this host, and keeps scripts locked', () => {
    const csp = terminalCsp(base, 'devpulse.example.com:8443');
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("script-src-attr 'none'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("connect-src 'self' ws://devpulse.example.com:8443 wss://devpulse.example.com:8443");
    expect(csp.match(/style-src/g)).toHaveLength(1);
  });

  it('ignores a host header that is not a plain host', () => {
    expect(terminalCsp(base, 'evil.com; script-src *')).toMatch(/connect-src 'self'$/);
  });
});
