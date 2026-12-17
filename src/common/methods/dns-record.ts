import { isIPv4, isIPv6 } from 'node:net';

/**
 * DNS record rules for the Cloudflare pages: which types can be edited here,
 * how names are written (relative to the zone, `@` for the zone itself), and
 * the checks a record passes before it is sent to Cloudflare.
 */

/** Types that can be added and edited here; others are shown read-only. */
export const DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS'] as const;
export type DnsRecordType = (typeof DNS_RECORD_TYPES)[number];

/** Types Cloudflare can proxy (orange cloud). */
export const PROXIABLE_TYPES: ReadonlyArray<string> = ['A', 'AAAA', 'CNAME'];

/** TTL choices; 1 means Cloudflare's automatic TTL. */
export const TTL_CHOICES: ReadonlyArray<[number, string]> = [
  [1, 'Auto'],
  [60, '1 min'],
  [300, '5 min'],
  [1800, '30 min'],
  [3600, '1 hr'],
  [43200, '12 hr'],
  [86400, '1 day'],
];

export interface DnsRecordInput {
  type: string;
  name: string;
  content: string;
  ttl: string;
  proxied: boolean;
  priority: string;
  comment: string;
}

/** A checked record, as Cloudflare's API takes it. */
export interface DnsRecordBody {
  type: DnsRecordType;
  name: string;
  content: string;
  ttl: number;
  proxied?: boolean;
  priority?: number;
  comment?: string;
}

/** A Cloudflare zone or record id. */
export function isCloudflareId(value: string): boolean {
  return /^[a-f0-9]{32}$/.test(value);
}

export function isEditableType(type: string): type is DnsRecordType {
  return (DNS_RECORD_TYPES as ReadonlyArray<string>).includes(type);
}

/** A hostname a record can point to (CNAME, MX, NS). */
export function isTargetHostname(value: string): boolean {
  const v = value.replace(/\.$/, '');
  if (!v || v.length > 253) return false;
  return v.split('.').every((l) => /^[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9])?$/.test(l));
}

/** The full record name: `@` or blank is the zone; a relative name gets the zone added. */
export function fullName(name: string, zone: string): string {
  const n = name.trim().toLowerCase().replace(/\.$/, '');
  const z = zone.toLowerCase();
  if (n === '' || n === '@') return z;
  if (n === z || n.endsWith(`.${z}`)) return n;
  return `${n}.${z}`;
}

/** The name as shown and typed: `@` for the zone, else relative to it. */
export function shortName(full: string, zone: string): string {
  const f = full.toLowerCase();
  const z = zone.toLowerCase();
  if (f === z) return '@';
  return f.endsWith(`.${z}`) ? f.slice(0, -(z.length + 1)) : f;
}

export function ttlLabel(ttl: number): string {
  const known = TTL_CHOICES.find(([v]) => v === ttl);
  if (known) return known[1];
  if (ttl % 3600 === 0) return `${ttl / 3600} hr`;
  if (ttl % 60 === 0) return `${ttl / 60} min`;
  return `${ttl} s`;
}

/** Checks a record from the form. Throws an Error whose message is shown to the admin. */
export function dnsRecordBody(input: DnsRecordInput, zone: string): DnsRecordBody {
  const type = input.type.trim().toUpperCase();
  if (!isEditableType(type)) throw new Error(`Type: one of ${DNS_RECORD_TYPES.join(', ')}`);

  const rel = input.name.trim().toLowerCase().replace(/\.$/, '');
  const name = fullName(rel, zone);
  const labels = shortName(name, zone) === '@' ? [] : name.slice(0, -(zone.length + 1)).split('.');
  const labelOk = (l: string, i: number) => (i === 0 && l === '*') || /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(l);
  if (name.length > 253 || !name.endsWith(zone.toLowerCase()) || !labels.every(labelOk)) {
    throw new Error(`Name: @ for ${zone}, or a name such as api, www or *.dev`);
  }

  const content = input.content.trim();
  switch (type) {
    case 'A':
      if (!isIPv4(content)) throw new Error('An A record points to an IPv4 address, such as 203.0.113.10');
      break;
    case 'AAAA':
      if (!isIPv6(content)) throw new Error('An AAAA record points to an IPv6 address, such as 2001:db8::1');
      break;
    case 'CNAME':
    case 'NS':
    case 'MX':
      if (!isTargetHostname(content)) throw new Error(`A ${type} record points to a hostname, such as ${type === 'MX' ? 'mail.example.com' : 'app.example.com'}`);
      break;
    case 'TXT':
      if (!content || content.length > 2048) throw new Error('TXT content: 1 to 2048 characters');
      if (/[\x00-\x1f\x7f]/.test(content)) throw new Error('TXT content cannot contain line breaks or control characters');
      break;
  }

  const ttl = Number(input.ttl || '1');
  if (!Number.isInteger(ttl) || !(ttl === 1 || (ttl >= 60 && ttl <= 86400))) throw new Error('TTL: Auto, or 60 to 86400 seconds');

  const pointsToHost = type === 'CNAME' || type === 'NS' || type === 'MX';
  const body: DnsRecordBody = { type, name, content: pointsToHost ? content.replace(/\.$/, '').toLowerCase() : content, ttl };
  if (PROXIABLE_TYPES.includes(type)) {
    body.proxied = input.proxied;
    // Cloudflare sets the TTL of proxied records itself
    if (input.proxied) body.ttl = 1;
  }
  if (type === 'MX') {
    const priority = Number(input.priority);
    if (input.priority.trim() === '' || !Number.isInteger(priority) || priority < 0 || priority > 65535) {
      throw new Error('MX priority: 0 to 65535 (lower is tried first)');
    }
    body.priority = priority;
  }
  const comment = input.comment.trim();
  if (comment.length > 100) throw new Error('Comment: at most 100 characters');
  if (/[\x00-\x1f\x7f]/.test(comment)) throw new Error('Comment cannot contain line breaks');
  body.comment = comment;
  return body;
}
