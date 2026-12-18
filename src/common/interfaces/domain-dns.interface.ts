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
