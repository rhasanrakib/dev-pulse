import { BadRequestException } from '@nestjs/common';
import {
  buildSmsGatewayConfig,
  buildSmtpConfig,
  parseKeyValueLines,
} from './messaging-integration-config';

describe('parseKeyValueLines', () => {
  it('splits on the first separator and skips blanks', () => {
    expect(parseKeyValueLines('a=1\n\n b = x=y ', '=', 'P')).toEqual({ a: '1', b: 'x=y' });
    expect(parseKeyValueLines('Authorization: Bearer {secret.T}', ':', 'H')).toEqual({ Authorization: 'Bearer {secret.T}' });
  });

  it('rejects malformed and duplicate lines', () => {
    expect(() => parseKeyValueLines('novalue', '=', 'P')).toThrow(BadRequestException);
    expect(() => parseKeyValueLines('a=1\na=2', '=', 'P')).toThrow(/twice/);
  });
});

describe('buildSmtpConfig', () => {
  const base = { smtpHost: 'smtp.school-a.edu', smtpFromEmail: 'noreply@school-a.edu' };

  it('defaults to STARTTLS on 587 and keeps the password on edit when blank', () => {
    expect(buildSmtpConfig({ ...base, smtpPassword: 'pw' }, true)).toEqual({
      config: { host: 'smtp.school-a.edu', port: 587, security: 'starttls', username: '', fromEmail: 'noreply@school-a.edu', fromName: '', replyTo: '' },
      credentials: { password: 'pw' },
    });
    expect(buildSmtpConfig({ ...base, smtpSecurity: 'tls' }, false)).toEqual({
      config: expect.objectContaining({ port: 465, security: 'tls' }),
    });
  });

  it('rejects a bad From address, port or header-injecting name', () => {
    expect(() => buildSmtpConfig({ ...base, smtpFromEmail: 'nope' }, true)).toThrow(/From address/);
    expect(() => buildSmtpConfig({ ...base, smtpPort: '99999' }, true)).toThrow(/port/);
    expect(() => buildSmtpConfig({ ...base, smtpFromName: 'A\r\nBcc: x@y.z' }, true)).toThrow(/From name/);
  });
});

describe('buildSmsGatewayConfig', () => {
  const base = {
    smsUrl: 'https://gw.example/api/send',
    smsParams: 'api_key={secret.API_KEY}\nnumber={to_digits}\nmessage={message}',
    smsSecrets: 'API_KEY=abc',
  };

  it('builds config with secret names and encrypted values separate', () => {
    const built = buildSmsGatewayConfig(base, null);
    expect(built.config).toMatchObject({ method: 'POST', bodyType: 'json', secretNames: ['API_KEY'] });
    expect(built.credentials).toEqual({ secrets: { API_KEY: 'abc' } });
  });

  it('keeps stored secrets on edit when the field is blank', () => {
    const built = buildSmsGatewayConfig({ ...base, smsSecrets: '' }, ['API_KEY']);
    expect(built.credentials).toBeUndefined();
    expect(built.config.secretNames).toEqual(['API_KEY']);
  });

  it('rejects unknown placeholders and templates missing {to} or {message}', () => {
    expect(() => buildSmsGatewayConfig({ ...base, smsParams: 'k={secret.TOKEN}\nn={to}\nm={message}' }, null)).toThrow(/secret\.TOKEN/);
    expect(() => buildSmsGatewayConfig({ ...base, smsParams: 'm={message}' }, null)).toThrow(/\{to\}/);
    expect(() => buildSmsGatewayConfig({ ...base, smsParams: 'n={to}' }, null)).toThrow(/\{message\}/);
    expect(() => buildSmsGatewayConfig({ ...base, smsSecrets: 'api_key=1' }, null)).toThrow(/UPPER_SNAKE/);
  });
});
