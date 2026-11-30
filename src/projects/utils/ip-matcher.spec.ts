import {
  isIpAllowed,
  isValidIpOrCidr,
  parseAllowedIps,
} from './ip-matcher';

describe('IP & CIDR Matcher Utility', () => {
  describe('isValidIpOrCidr', () => {
    it('validates standard IPv4 addresses', () => {
      expect(isValidIpOrCidr('127.0.0.1')).toBe(true);
      expect(isValidIpOrCidr('192.168.1.100')).toBe(true);
      expect(isValidIpOrCidr('256.0.0.1')).toBe(false);
      expect(isValidIpOrCidr('not-an-ip')).toBe(false);
    });

    it('validates standard IPv6 addresses', () => {
      expect(isValidIpOrCidr('::1')).toBe(true);
      expect(isValidIpOrCidr('2001:db8::1')).toBe(true);
      expect(isValidIpOrCidr('2001:xyz::1')).toBe(false);
    });

    it('validates IPv4 and IPv6 CIDR notations', () => {
      expect(isValidIpOrCidr('10.0.0.0/8')).toBe(true);
      expect(isValidIpOrCidr('192.168.1.0/24')).toBe(true);
      expect(isValidIpOrCidr('192.168.1.0/33')).toBe(false);
      expect(isValidIpOrCidr('2001:db8::/32')).toBe(true);
      expect(isValidIpOrCidr('2001:db8::/129')).toBe(false);
    });
  });

  describe('parseAllowedIps', () => {
    it('parses multiline and comma-separated inputs into unique trimmed entries', () => {
      const input = '127.0.0.1\n10.0.0.0/8, 192.168.1.1\n127.0.0.1';
      expect(parseAllowedIps(input)).toEqual([
        '127.0.0.1',
        '10.0.0.0/8',
        '192.168.1.1',
      ]);
    });
  });

  describe('isIpAllowed', () => {
    it('allows any IP when allowlist is empty (unrestricted)', () => {
      expect(isIpAllowed('192.168.1.5', [])).toBe(true);
      expect(isIpAllowed('10.0.0.1', [])).toBe(true);
    });

    it('matches exact IPv4 addresses', () => {
      const allowed = ['127.0.0.1', '10.5.5.1'];
      expect(isIpAllowed('127.0.0.1', allowed)).toBe(true);
      expect(isIpAllowed('10.5.5.1', allowed)).toBe(true);
      expect(isIpAllowed('10.5.5.2', allowed)).toBe(false);
    });

    it('matches IPv4-mapped IPv6 client addresses (::ffff:127.0.0.1)', () => {
      const allowed = ['127.0.0.1'];
      expect(isIpAllowed('::ffff:127.0.0.1', allowed)).toBe(true);
    });

    it('matches IPv4 CIDR ranges', () => {
      const allowed = ['192.168.1.0/24', '10.0.0.0/16'];
      expect(isIpAllowed('192.168.1.50', allowed)).toBe(true);
      expect(isIpAllowed('10.0.254.1', allowed)).toBe(true);
      expect(isIpAllowed('192.168.2.1', allowed)).toBe(false);
      expect(isIpAllowed('10.1.0.1', allowed)).toBe(false);
    });

    it('matches IPv6 and IPv6 CIDR ranges', () => {
      const allowed = ['2001:db8::/32', '::1'];
      expect(isIpAllowed('2001:db8::1', allowed)).toBe(true);
      expect(isIpAllowed('2001:db8:ffff::123', allowed)).toBe(true);
      expect(isIpAllowed('::1', allowed)).toBe(true);
      expect(isIpAllowed('2001:dead::1', allowed)).toBe(false);
    });
  });
});
