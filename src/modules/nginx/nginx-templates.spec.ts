import { describe, expect, it } from '@jest/globals';
import { findTemplate, renderNginxTemplate, templateValuesError } from './nginx-templates';
import { NGINX_TEMPLATES } from '../../common/constants/nginx.constants';
import { parseNginxConf } from '../../common/methods/nginx-conf';

describe('nginx templates', () => {
  it('renders a reverse proxy with WebSocket headers', () => {
    const conf = renderNginxTemplate('proxy', { domains: 'api.example.com, www.api.example.com', port: '3001', maxBodySize: '20m' });
    expect(conf).toContain('server_name api.example.com www.api.example.com;');
    expect(conf).toContain('proxy_pass http://127.0.0.1:3001;');
    expect(conf).toContain('proxy_set_header Upgrade $http_upgrade;');
    expect(conf).toContain('client_max_body_size 20m;');
    expect(parseNginxConf(conf).serverNames).toEqual(['api.example.com', 'www.api.example.com']);
  });

  it('renders static, redirect and blank sites', () => {
    expect(renderNginxTemplate('static', { domains: 'a.example.com', root: '/var/www/a/' })).toContain('root /var/www/a;');
    expect(renderNginxTemplate('redirect', { domains: 'old.example.com', target: 'https://new.example.com/' })).toContain(
      'return 301 https://new.example.com$request_uri;',
    );
    expect(renderNginxTemplate('blank', { domains: 'b.example.com' })).toContain('server_name b.example.com;');
  });

  it('rejects values that could break out of the config', () => {
    const proxy = findTemplate('proxy')!;
    expect(templateValuesError(proxy, { domains: 'a.example.com; include /etc/passwd', port: '80', maxBodySize: '1m' })).toMatch(/not a domain/);
    expect(templateValuesError(proxy, { domains: 'a.example.com', port: '0', maxBodySize: '1m' })).toMatch(/Port/);
    expect(templateValuesError(proxy, { domains: 'a.example.com', port: '80', maxBodySize: '1m; x' })).toMatch(/upload/);
    expect(templateValuesError(findTemplate('static')!, { domains: 'a.example.com', root: '/var/www/../etc' })).toMatch(/Folder/);
    expect(templateValuesError(findTemplate('redirect')!, { domains: 'a.example.com', target: 'https://x.com/a;b' })).toMatch(/URL/);
    expect(templateValuesError(proxy, { domains: '', port: '80' })).toMatch(/at least one/);
  });

  it('every template has a server block and the domains placeholder', () => {
    for (const t of NGINX_TEMPLATES) expect(t.body).toContain('server_name {domains};');
  });
});
