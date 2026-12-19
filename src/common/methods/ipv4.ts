/** IPv4 addresses and CIDR subnets as plain numbers, for the private network. */

export interface Ipv4Subnet {
  /** The network address, as an unsigned 32-bit number. */
  network: number;
  prefix: number;
}

/** Private ranges a WireGuard subnet may come from (RFC 1918 and carrier-grade NAT). */
const PRIVATE_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'];
/** Smallest and largest subnets allowed: a /16 holds 65k peers, a /29 holds the hub and 5 peers. */
export const MIN_PREFIX = 16;
export const MAX_PREFIX = 29;

/** `10.8.0.1` → number, or null when it is not a dotted-quad IPv4 address. */
export function parseIpv4(text: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text.trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p, i) => p > 255 || (m[i + 1].length > 1 && m[i + 1].startsWith('0')))) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

export function formatIpv4(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

const maskOf = (prefix: number) => (prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);

/** `10.8.0.0/24` → subnet, or null. With `strict`, host bits must be zero. */
export function parseCidr(text: string, strict = true): Ipv4Subnet | null {
  const m = /^([\d.]+)\/(\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const ip = parseIpv4(m[1]);
  const prefix = Number(m[2]);
  if (ip === null || prefix > 32) return null;
  const network = (ip & maskOf(prefix)) >>> 0;
  if (strict && network !== ip) return null;
  return { network, prefix };
}

export function formatCidr(s: Ipv4Subnet): string {
  return `${formatIpv4(s.network)}/${s.prefix}`;
}

export function size(s: Ipv4Subnet): number {
  return 2 ** (32 - s.prefix);
}

export function contains(s: Ipv4Subnet, ip: number): boolean {
  return ((ip & maskOf(s.prefix)) >>> 0) === s.network;
}

export function overlaps(a: Ipv4Subnet, b: Ipv4Subnet): boolean {
  const prefix = Math.min(a.prefix, b.prefix);
  return ((a.network & maskOf(prefix)) >>> 0) === ((b.network & maskOf(prefix)) >>> 0);
}

/** The n-th usable host (1 is the first after the network address); null past the broadcast address. */
export function hostAt(s: Ipv4Subnet, n: number): number | null {
  if (n < 1 || n >= size(s) - 1) return null;
  return (s.network + n) >>> 0;
}

/**
 * Why `text` can't be the private network's subnet, or null when it can.
 * It must be a private range, aligned, and between /16 and /29.
 */
export function subnetError(text: string): string | null {
  const loose = parseCidr(text, false);
  if (!loose) return 'Write the subnet as an IPv4 range, e.g. 10.8.0.0/24';
  if (loose.prefix < MIN_PREFIX || loose.prefix > MAX_PREFIX) return `Use a range between /${MIN_PREFIX} and /${MAX_PREFIX}`;
  const strict = parseCidr(text, true);
  if (!strict) return `That is not the start of a range; did you mean ${formatCidr(loose)}?`;
  const inside = PRIVATE_RANGES.map((r) => parseCidr(r)!).some((r) => r.prefix <= strict.prefix && contains(r, strict.network));
  if (!inside) return 'Use a private range: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 or 100.64.0.0/10';
  return null;
}
