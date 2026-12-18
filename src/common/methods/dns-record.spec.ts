import { describe, expect, it } from '@jest/globals';
import { dnsRecordBody, fullName, isCloudflareId, shortName, ttlLabel } from './dns-record';
import type { DnsRecordInput } from '../interfaces/dns-record.interface';

const ZONE = 'school.com';
const rec = (over: Partial<DnsRecordInput>): DnsRecordInput => ({
  type: 'A', name: 'api', content: '203.0.113.10', ttl: '1', proxied: false, priority: '', comment: '', ...over,
});

describe('record names', () => {
  it('writes names relative to the zone, with @ for the zone itself', () => {
    expect(fullName('@', ZONE)).toBe('school.com');
    expect(fullName('', ZONE)).toBe('school.com');
    expect(fullName('API', ZONE)).toBe('api.school.com');
    expect(fullName('api.school.com.', ZONE)).toBe('api.school.com');
    expect(shortName('school.com', ZONE)).toBe('@');
    expect(shortName('www.api.school.com', ZONE)).toBe('www.api');
    expect(shortName('other.org', ZONE)).toBe('other.org');
  });

  it('labels TTLs', () => {
    expect(ttlLabel(1)).toBe('Auto');
    expect(ttlLabel(300)).toBe('5 min');
    expect(ttlLabel(7200)).toBe('2 hr');
    expect(ttlLabel(90)).toBe('90 s');
  });

  it('recognises Cloudflare ids', () => {
    expect(isCloudflareId('023e105f4ecef8ad9ca31a8372d0c353')).toBe(true);
    expect(isCloudflareId('../zones')).toBe(false);
  });
});

describe('dnsRecordBody', () => {
  it('builds an A record, proxied with an automatic TTL', () => {
    expect(dnsRecordBody(rec({ proxied: true, ttl: '3600' }), ZONE)).toEqual({
      type: 'A', name: 'api.school.com', content: '203.0.113.10', ttl: 1, proxied: true, comment: '',
    });
    expect(dnsRecordBody(rec({ name: '@', ttl: '300' }), ZONE)).toMatchObject({ name: 'school.com', ttl: 300, proxied: false });
    expect(dnsRecordBody(rec({ name: '*.dev' }), ZONE).name).toBe('*.dev.school.com');
  });

  it('builds the other types; only A, AAAA and CNAME can be proxied', () => {
    expect(dnsRecordBody(rec({ type: 'aaaa', content: '2001:db8::1' }), ZONE)).toMatchObject({ type: 'AAAA', content: '2001:db8::1' });
    expect(dnsRecordBody(rec({ type: 'CNAME', name: 'www', content: 'School.com.', proxied: true }), ZONE)).toMatchObject({ content: 'school.com', proxied: true });
    const txt = dnsRecordBody(rec({ type: 'TXT', name: '_dmarc', content: '"v=DMARC1; p=none"', proxied: true }), ZONE);
    expect(txt).toEqual({ type: 'TXT', name: '_dmarc.school.com', content: '"v=DMARC1; p=none"', ttl: 1, comment: '' });
    expect(dnsRecordBody(rec({ type: 'MX', name: '@', content: 'mail.school.com', priority: '10' }), ZONE)).toMatchObject({ priority: 10 });
    expect(dnsRecordBody(rec({ comment: ' web server ' }), ZONE).comment).toBe('web server');
  });

  it('refuses records Cloudflare would refuse, with a reason', () => {
    const bad: [Partial<DnsRecordInput>, RegExp][] = [
      [{ type: 'SRV' }, /Type: one of/],
      [{ name: 'a b' }, /Name:/],
      [{ name: 'api;rm' }, /Name:/],
      [{ name: '-api' }, /Name:/],
      [{ name: 'a.*' }, /Name:/],
      [{ content: '300.1.1.1' }, /IPv4/],
      [{ content: 'example.com' }, /IPv4/],
      [{ type: 'AAAA', content: '203.0.113.10' }, /IPv6/],
      [{ type: 'CNAME', content: 'http://x.com' }, /hostname/],
      [{ type: 'TXT', content: '' }, /TXT content/],
      [{ type: 'TXT', content: 'a\nb' }, /line breaks/],
      [{ type: 'MX', content: 'mail.school.com' }, /MX priority/],
      [{ type: 'MX', content: 'mail.school.com', priority: '70000' }, /MX priority/],
      [{ ttl: '30' }, /TTL/],
      [{ ttl: 'abc' }, /TTL/],
      [{ comment: 'x'.repeat(101) }, /Comment/],
    ];
    for (const [over, message] of bad) expect(() => dnsRecordBody(rec(over), ZONE)).toThrow(message);
  });
});
