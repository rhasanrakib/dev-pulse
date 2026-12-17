import { isIP } from 'node:net';

/**
 * Whether a Service's domain points at its run servers, from the domain's
 * DNS records: what is wrong, and the one safe fix Dev Pulse can offer.
 */

export interface DnsRecordLite {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied?: boolean;
  ttl?: number;
  comment?: string | null;
}

/** One address of a run server. */
export interface RunTarget {
  server: string;
  address: string;
}

export type DomainDnsState = 'ok' | 'partial' | 'elsewhere' | 'missing' | 'cname' | 'unknown';

export type DomainDnsFix =
  /** Add an A/AAAA record for each of these addresses. */
  | { kind: 'add'; targets: RunTarget[] }
  /** Change this one record to point at the target. */
  | { kind: 'update'; record: DnsRecordLite; target: RunTarget };

export interface DomainDnsCheck {
  state: DomainDnsState;
  /** The A, AAAA and CNAME records that answer for the domain. */
  records: DnsRecordLite[];
  /** The records are a wildcard (`*.parent`), not the domain's own. */
  viaWildcard: boolean;
  /** Run servers the records point at. */
  pointsTo: string[];
  /** Run server addresses no record points at. */
  missing: RunTarget[];
  /** A/AAAA records that point somewhere else. */
  foreign: DnsRecordLite[];
  fix: DomainDnsFix | null;
}

/** The same IP address, however it is written (IPv6 zero compression, case). */
export function sameAddress(a: string, b: string): boolean {
  const norm = (ip: string) => (isIP(ip) === 6 ? new URL(`http://[${ip}]`).hostname : ip.trim());
  if (!isIP(a) || !isIP(b)) return false;
  return norm(a) === norm(b);
}

const ADDRESS_TYPES = ['A', 'AAAA', 'CNAME'];

/** The records that answer for `domain`: its own, else a wildcard one level up. */
export function recordsFor(domain: string, records: DnsRecordLite[]): { records: DnsRecordLite[]; viaWildcard: boolean } {
  const d = domain.toLowerCase();
  const answer = (name: string) => records.filter((r) => ADDRESS_TYPES.includes(r.type) && r.name.toLowerCase() === name);
  const own = answer(d);
  if (own.length) return { records: own, viaWildcard: false };
  const parent = d.split('.').slice(1).join('.');
  const wild = parent.includes('.') ? answer(`*.${parent}`) : [];
  return { records: wild, viaWildcard: wild.length > 0 };
}

const familyOf = (address: string) => (isIP(address) === 6 ? 'AAAA' : 'A');

export function checkDomain(domain: string, all: DnsRecordLite[], targets: RunTarget[]): DomainDnsCheck {
  const { records, viaWildcard } = recordsFor(domain, all);
  const base = { records, viaWildcard, pointsTo: [] as string[], missing: [] as RunTarget[], foreign: [] as DnsRecordLite[] };

  if (records.length === 0) {
    return { ...base, state: 'missing', missing: targets, fix: targets.length ? { kind: 'add', targets } : null };
  }
  if (records.some((r) => r.type === 'CNAME')) return { ...base, state: 'cname', fix: null };
  if (targets.length === 0) return { ...base, state: 'unknown', fix: null };

  const foreign = records.filter((r) => !targets.some((t) => sameAddress(t.address, r.content)));
  const covered = targets.filter((t) => records.some((r) => sameAddress(r.content, t.address)));
  const missing = targets.filter((t) => !covered.includes(t));
  const pointsTo = [...new Set(covered.map((t) => t.server))];
  const found = { ...base, pointsTo, missing, foreign };

  if (foreign.length) {
    // Only the plain case is fixed here: one record, one address of that family
    const sameFamily = targets.filter((t) => familyOf(t.address) === foreign[0].type);
    const fix: DomainDnsFix | null =
      !viaWildcard && records.length === 1 && sameFamily.length === 1 ? { kind: 'update', record: foreign[0], target: sameFamily[0] } : null;
    return { ...found, state: 'elsewhere', fix };
  }
  if (missing.length) {
    // A name's own records hide the wildcard, so replacing a wildcard answer needs every server
    return { ...found, state: 'partial', fix: { kind: 'add', targets: viaWildcard ? targets : missing } };
  }
  return { ...found, state: 'ok', fix: null };
}

/** The Cloudflare zone a domain belongs to: the longest zone name it ends with. */
export function zoneFor<Z extends { name: string }>(domain: string, zones: Z[]): Z | null {
  const d = domain.toLowerCase();
  return (
    zones
      .filter((z) => d === z.name.toLowerCase() || d.endsWith(`.${z.name.toLowerCase()}`))
      .sort((a, b) => b.name.length - a.name.length)[0] ?? null
  );
}
