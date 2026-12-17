import { buildSmsGatewayRequest } from './sms-http.provider';
import type { SmsGatewayConfig } from '../integrations/interfaces/sms-gateway-config.interface';

const base: SmsGatewayConfig = {
  url: 'https://gw.example/api/send?user={secret.USER}',
  method: 'POST',
  bodyType: 'json',
  params: { number: '{to_digits}', text: '{message}', from: '{senderId}' },
  headers: { Authorization: 'Bearer {secret.TOKEN}' },
  senderId: 'SCHOOL',
  successContains: '',
  secretNames: ['USER', 'TOKEN'],
};
const creds = { secrets: { USER: 'a b', TOKEN: 't0k' } };
const sms = { to: '+8801711000000', message: 'Fees due: 5,000 & "late" fee' };

describe('buildSmsGatewayRequest', () => {
  it('renders a JSON POST with encoded URL values and raw JSON values', () => {
    const req = buildSmsGatewayRequest(base, creds, sms);
    expect(req.url).toBe('https://gw.example/api/send?user=a%20b');
    expect(req.headers).toMatchObject({ Authorization: 'Bearer t0k', 'Content-Type': 'application/json' });
    expect(JSON.parse(req.body!)).toEqual({ number: '8801711000000', text: sms.message, from: 'SCHOOL' });
  });

  it('renders a form POST', () => {
    const req = buildSmsGatewayRequest({ ...base, bodyType: 'form' }, creds, sms);
    expect(req.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(new URLSearchParams(req.body).get('text')).toBe(sms.message);
  });

  it('puts params in the query string for GET', () => {
    const req = buildSmsGatewayRequest({ ...base, method: 'GET' }, creds, sms);
    const url = new URL(req.url);
    expect(url.searchParams.get('number')).toBe('8801711000000');
    expect(url.searchParams.get('text')).toBe(sms.message);
    expect(req.body).toBeUndefined();
  });

  it('refuses header values with line breaks', () => {
    expect(() =>
      buildSmsGatewayRequest({ ...base, headers: { 'X-Msg': '{message}' } }, creds, { ...sms, message: 'a\r\nX-Evil: 1' }),
    ).toThrow(/line break/);
  });
});
