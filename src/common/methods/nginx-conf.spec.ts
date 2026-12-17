import { describe, expect, it } from '@jest/globals';
import { applyOutput, nginxApplyCommand, nginxScanCommand, parseNginxConf, parseNginxScan, sha256 } from './nginx-conf';

describe('parseNginxConf', () => {
  it('reads domains, ports, upstreams and the certificate', () => {
    const conf = `
# managed
server {
    listen 80;
    listen [::]:80;
    server_name api.example.com www.api.example.com; # main
    location / { proxy_pass http://127.0.0.1:3001; }
}
server {
    listen 443 ssl; # managed by Certbot
    server_name api.example.com;
    ssl_certificate /etc/letsencrypt/live/api.example.com/fullchain.pem;
    location / { proxy_pass http://127.0.0.1:3001; }
}`;
    expect(parseNginxConf(conf)).toEqual({
      serverNames: ['api.example.com', 'www.api.example.com'],
      listen: ['80', '[::]:80', '443 ssl'],
      proxyPass: ['http://127.0.0.1:3001'],
      root: null,
      redirect: null,
      sslCertificate: '/etc/letsencrypt/live/api.example.com/fullchain.pem',
    });
  });

  it('ignores comments, the catch-all name and reads redirects and roots', () => {
    const conf = `server { listen 80 default_server; server_name _; # server_name hidden.com;
      root "/var/www/html"; return 301 https://example.com$request_uri; }`;
    const r = parseNginxConf(conf);
    expect(r.serverNames).toEqual([]);
    expect(r.root).toBe('/var/www/html');
    expect(r.redirect).toBe('https://example.com$request_uri');
  });
});

describe('parseNginxScan', () => {
  it('reads directories, files, large files and links, dropping paths outside nginx', () => {
    const content = 'server { listen 80; }\n';
    const out = [
      'D\t/etc/nginx/sites-available',
      'D\t/etc/nginx/sites-enabled',
      'F\t/etc/nginx/sites-available/api',
      Buffer.from(content).toString('base64'),
      'B\t/etc/nginx/conf.d/huge.conf\t999999',
      'L\t/etc/nginx/sites-enabled/api\t/etc/nginx/sites-available/api',
      'F\t/etc/passwd',
      Buffer.from('root:x').toString('base64'),
      'D\t/tmp',
    ].join('\n');
    const scan = parseNginxScan(out);
    expect(scan.dirs).toEqual(['/etc/nginx/sites-available', '/etc/nginx/sites-enabled']);
    expect(scan.files).toEqual([
      { path: '/etc/nginx/sites-available/api', content, size: content.length, sha256: sha256(content) },
      { path: '/etc/nginx/conf.d/huge.conf', content: null, size: 999999, sha256: null },
    ]);
    expect(scan.links).toEqual([{ path: '/etc/nginx/sites-enabled/api', target: '/etc/nginx/sites-available/api' }]);
  });
});

describe('nginx commands', () => {
  it('scans with sudo when asked', () => {
    expect(nginxScanCommand(true).startsWith('sudo -n sh -c ')).toBe(true);
    expect(nginxScanCommand(false).startsWith('sh -c ')).toBe(true);
  });

  it('passes paths as quoted arguments and refuses paths outside nginx', () => {
    const c = nginxApplyCommand('write', '/etc/nginx/sites-available/api.example.com', 'none', '/etc/nginx/sites-enabled/api.example.com', false);
    expect(c).toMatch(/ sh write \/etc\/nginx\/sites-available\/api\.example\.com none \/etc\/nginx\/sites-enabled\/api\.example\.com$/);
    expect(() => nginxApplyCommand('write', '/etc/passwd', 'none', '', false)).toThrow();
    expect(() => nginxApplyCommand('write', '/etc/nginx/conf.d/x;echo INJECTED', 'none', '', false)).toThrow();
    expect(() => nginxApplyCommand('rename', '/etc/nginx/conf.d/a.conf', 'f'.repeat(64), '/etc/nginx/../shadow', false)).toThrow();
    expect(() => nginxApplyCommand('delete', '/etc/nginx/conf.d/a.conf', 'abc', '', false)).toThrow();
  });

  it('strips the script markers from output', () => {
    expect(applyOutput('Backed up\nDEVPULSE_ERROR Could not write\nDEVPULSE_RESTORED\n', 'nginx: test failed\n')).toBe(
      'Backed up\nCould not write\nnginx: test failed',
    );
  });
});
