import {
  assertPublicHost,
  assertSmtpPort,
  normalizeHost,
  smsGatewayUrlHost,
} from './provider-host.validator';

const strict = { allowPrivate: false };

describe('provider host guard', () => {
  it('rejects private, loopback and link-local IP literals', async () => {
    for (const host of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1']) {
      await expect(assertPublicHost(host, strict)).rejects.toThrow(/private|loopback|reserved/);
    }
    await expect(assertPublicHost('8.8.8.8', strict)).resolves.toEqual(['8.8.8.8']);
  });

  it('rejects names that resolve to loopback', async () => {
    await expect(assertPublicHost('localhost', strict)).rejects.toThrow();
  });

  it('allows anything when allowPrivate is set', async () => {
    await expect(assertPublicHost('127.0.0.1', { allowPrivate: true })).resolves.toEqual(['127.0.0.1']);
  });

  it('validates host syntax and SMTP ports', () => {
    expect(normalizeHost(' SMTP.Example.com ')).toBe('smtp.example.com');
    expect(() => normalizeHost('bad host')).toThrow();
    expect(() => assertSmtpPort(587, strict)).not.toThrow();
    expect(() => assertSmtpPort(6379, strict)).toThrow(/one of/);
    expect(() => assertSmtpPort(6379, { allowPrivate: true })).not.toThrow();
  });

  it('requires HTTPS, no credentials and no placeholders in the gateway host', () => {
    expect(smsGatewayUrlHost('https://api.gw.example/send?to={to}', strict)).toBe('api.gw.example');
    expect(() => smsGatewayUrlHost('http://api.gw.example/send', strict)).toThrow(/HTTPS/);
    expect(() => smsGatewayUrlHost('https://u:p@api.gw.example/', strict)).toThrow(/Secrets/);
    expect(() => smsGatewayUrlHost('https://{secret.HOST}/send', strict)).toThrow();
  });
});
