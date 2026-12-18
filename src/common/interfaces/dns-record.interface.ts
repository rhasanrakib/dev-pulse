import type { DNS_RECORD_TYPES } from '../constants/dns-record.constants';

export type DnsRecordType = (typeof DNS_RECORD_TYPES)[number];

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
