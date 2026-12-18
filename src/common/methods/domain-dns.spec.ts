import { describe, expect, it } from '@jest/globals';
import { checkDomain, sameAddress, zoneFor } from './domain-dns';
import type { DnsRecordLite, RunTarget } from '../interfaces/domain-dns.interface';

const rec = (id: string, type: string, name: string, content: string): DnsRecordLite => ({ id, type, name, content, ttl: 1, proxied: false });
const WEB1: RunTarget = { server: 'web-1', address: '203.0.113.9' };
const WEB2: RunTarget = { server: 'web-2', address: '203.0.113.10' };
const WEB1_V6: RunTarget = { server: 'web-1', address: '2001:db8::9' };

describe('checkDomain', () => {
  it('is fine when every record points at a run server', () => {
    const c = checkDomain('api.school.com', [rec('1', 'A', 'api.school.com', '203.0.113.9'), rec('2', 'A', 'www.school.com', '1.1.1.1')], [WEB1]);
    expect(c).toMatchObject({ state: 'ok', pointsTo: ['web-1'], missing: [], foreign: [], fix: null });
  });

  it('offers to add records when there are none, one per run server address', () => {
    const c = checkDomain('api.school.com', [], [WEB1, WEB2, WEB1_V6]);
    expect(c.state).toBe('missing');
    expect(c.fix).toEqual({ kind: 'add', targets: [WEB1, WEB2, WEB1_V6] });
    expect(checkDomain('api.school.com', [], []).fix).toBeNull();
  });

  it('offers to add the servers a record set leaves out', () => {
    const c = checkDomain('api.school.com', [rec('1', 'A', 'api.school.com', '203.0.113.9')], [WEB1, WEB2]);
    expect(c).toMatchObject({ state: 'partial', pointsTo: ['web-1'], missing: [WEB2] });
    expect(c.fix).toEqual({ kind: 'add', targets: [WEB2] });
  });

  it('offers to move a single record that points elsewhere, and nothing riskier', () => {
    const one = checkDomain('api.school.com', [rec('1', 'A', 'api.school.com', '198.51.100.7')], [WEB1]);
    expect(one.state).toBe('elsewhere');
    expect(one.fix).toEqual({ kind: 'update', record: one.records[0], target: WEB1 });

    const two = checkDomain('api.school.com', [rec('1', 'A', 'api.school.com', '198.51.100.7'), rec('2', 'A', 'api.school.com', '203.0.113.9')], [WEB1]);
    expect(two).toMatchObject({ state: 'elsewhere', fix: null });
    expect(two.foreign.map((r) => r.id)).toEqual(['1']);
    expect(checkDomain('api.school.com', [rec('1', 'A', 'api.school.com', '198.51.100.7')], [WEB1, WEB2]).fix).toBeNull();
  });

  it('reports a CNAME as it is, and answers from a wildcard without editing it', () => {
    expect(checkDomain('api.school.com', [rec('1', 'CNAME', 'api.school.com', 'lb.example.net')], [WEB1]).state).toBe('cname');
    const wild = checkDomain('api.school.com', [rec('1', 'A', '*.school.com', '198.51.100.7')], [WEB1]);
    expect(wild).toMatchObject({ state: 'elsewhere', viaWildcard: true, fix: null });
    const partWild = checkDomain('api.school.com', [rec('1', 'A', '*.school.com', '203.0.113.9')], [WEB1, WEB2]);
    expect(partWild.fix).toEqual({ kind: 'add', targets: [WEB1, WEB2] });
    // A wildcard at the zone apex does not answer for the apex itself
    expect(checkDomain('school.com', [rec('1', 'A', '*.com', '203.0.113.9')], [WEB1]).state).toBe('missing');
  });

  it("can't judge records when no run server address is known", () => {
    expect(checkDomain('api.school.com', [rec('1', 'A', 'api.school.com', '203.0.113.9')], []).state).toBe('unknown');
  });
});

describe('helpers', () => {
  it('compares addresses however they are written', () => {
    expect(sameAddress('2001:DB8:0:0::9', '2001:db8::9')).toBe(true);
    expect(sameAddress('203.0.113.9', '203.0.113.9')).toBe(true);
    expect(sameAddress('203.0.113.9', 'web-1.example.com')).toBe(false);
  });

  it('finds the most specific zone', () => {
    const zones = [{ name: 'school.com' }, { name: 'eu.school.com' }, { name: 'other.org' }];
    expect(zoneFor('api.eu.school.com', zones)!.name).toBe('eu.school.com');
    expect(zoneFor('school.com', zones)!.name).toBe('school.com');
    expect(zoneFor('notschool.com', zones)).toBeNull();
  });
});
