import { describe, expect, it } from '@jest/globals';
import { certbot, certificateHealth, parseCertbotCertificates } from './certbot';

const OUTPUT = `Saving debug log to /var/log/letsencrypt/letsencrypt.log

- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -
Found the following certs:
  Certificate Name: api.example.com
    Serial Number: 4b1f
    Key Type: ECDSA
    Domains: api.example.com www.api.example.com
    Expiry Date: 2027-02-01 10:20:30+00:00 (VALID: 46 days)
    Certificate Path: /etc/letsencrypt/live/api.example.com/fullchain.pem
    Private Key Path: /etc/letsencrypt/live/api.example.com/privkey.pem
  Certificate Name: old.example.com-0001
    Domains: old.example.com
    Expiry Date: 2026-11-01 00:00:00+00:00 (INVALID: EXPIRED)
    Certificate Path: /etc/letsencrypt/live/old.example.com-0001/fullchain.pem
- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -`;

describe('certbot', () => {
  it('parses `certbot certificates`', () => {
    const certs = parseCertbotCertificates(OUTPUT);
    expect(certs).toHaveLength(2);
    expect(certs[0]).toEqual({
      name: 'api.example.com',
      domains: ['api.example.com', 'www.api.example.com'],
      expiresAt: new Date('2027-02-01T10:20:30+00:00'),
      certPath: '/etc/letsencrypt/live/api.example.com/fullchain.pem',
      keyPath: '/etc/letsencrypt/live/api.example.com/privkey.pem',
    });
    expect(certs[1].name).toBe('old.example.com-0001');
    expect(parseCertbotCertificates('No certificates found.')).toEqual([]);
  });

  it('rates expiry', () => {
    const now = new Date('2026-12-17T00:00:00Z');
    expect(certificateHealth(new Date('2027-02-01T00:00:00Z'), now)).toBe('valid');
    expect(certificateHealth(new Date('2026-12-30T00:00:00Z'), now)).toBe('expiring');
    expect(certificateHealth(new Date('2026-12-01T00:00:00Z'), now)).toBe('expired');
    expect(certificateHealth(null, now)).toBe('unknown');
  });

  it('builds commands from validated values only', () => {
    expect(certbot.issue(true, ['api.example.com', 'www.api.example.com'], 'ops@example.com', true)).toBe(
      'sudo -n certbot --nginx --non-interactive --agree-tos -m ops@example.com --cert-name api.example.com -d api.example.com -d www.api.example.com --redirect',
    );
    expect(() => certbot.issue(false, ['*.example.com'], 'ops@example.com', true)).toThrow();
    expect(() => certbot.issue(false, ['a.example.com;echo INJECTED'], 'ops@example.com', true)).toThrow();
    expect(() => certbot.issue(false, ['a.example.com'], 'not-an-email', true)).toThrow();
    expect(certbot.renew(false, 'api.example.com', true)).toBe('certbot renew --cert-name api.example.com --non-interactive --dry-run');
    expect(() => certbot.delete(false, '../x')).toThrow();
  });
});
