import { describe, expect, it } from '@jest/globals';
import { contains, formatCidr, formatIpv4, hostAt, overlaps, parseCidr, parseIpv4, size, subnetError } from './ipv4';

describe('ipv4', () => {
  it('parses and formats addresses, refusing out-of-range and zero-padded parts', () => {
    expect(formatIpv4(parseIpv4('10.8.0.1')!)).toBe('10.8.0.1');
    expect(formatIpv4(parseIpv4('255.255.255.255')!)).toBe('255.255.255.255');
    for (const bad of ['10.8.0', '10.8.0.256', '10.08.0.1', 'a.b.c.d', '10.8.0.1/24']) expect(parseIpv4(bad)).toBeNull();
  });

  it('parses subnets strictly unless asked not to', () => {
    expect(formatCidr(parseCidr('10.8.0.0/24')!)).toBe('10.8.0.0/24');
    expect(parseCidr('10.8.0.5/24')).toBeNull();
    expect(formatCidr(parseCidr('10.8.0.5/24', false)!)).toBe('10.8.0.0/24');
    expect(parseCidr('10.8.0.0/33')).toBeNull();
  });

  it('works out size, membership, overlap and hosts', () => {
    const s = parseCidr('10.8.0.0/24')!;
    expect(size(s)).toBe(256);
    expect(contains(s, parseIpv4('10.8.0.200')!)).toBe(true);
    expect(contains(s, parseIpv4('10.8.1.1')!)).toBe(false);
    expect(overlaps(s, parseCidr('10.8.0.128/25')!)).toBe(true);
    expect(overlaps(s, parseCidr('10.0.0.0/8')!)).toBe(true);
    expect(overlaps(s, parseCidr('10.9.0.0/24')!)).toBe(false);
    expect(formatIpv4(hostAt(s, 1)!)).toBe('10.8.0.1');
    expect(formatIpv4(hostAt(s, 254)!)).toBe('10.8.0.254');
    expect(hostAt(s, 0)).toBeNull();
    expect(hostAt(s, 255)).toBeNull(); // broadcast
  });

  it('accepts only aligned private subnets of a sensible size', () => {
    expect(subnetError('10.8.0.0/24')).toBeNull();
    expect(subnetError('192.168.77.0/28')).toBeNull();
    expect(subnetError('100.64.10.0/24')).toBeNull();
    expect(subnetError('10.8.0.1/24')).toMatch(/did you mean 10\.8\.0\.0\/24/);
    expect(subnetError('8.8.8.0/24')).toMatch(/private range/);
    expect(subnetError('172.32.0.0/24')).toMatch(/private range/);
    expect(subnetError('10.0.0.0/8')).toMatch(/between \/16 and \/29/);
    expect(subnetError('10.8.0.0/30')).toMatch(/between/);
    expect(subnetError('nope')).toMatch(/IPv4 range/);
  });
});
