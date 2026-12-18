import type { Types } from 'mongoose';
import type { CloudflareToken } from '../schemas/cloudflare-token.schema';
import type { DomainDnsCheck, RunTarget } from '../../../common/interfaces/domain-dns.interface';

/** A Cloudflare token as read with `.lean()`. */
export type CloudflareTokenType = CloudflareToken & { _id: Types.ObjectId };

/** A zone, as the Cloudflare API returns it (fields Dev Pulse uses). */
export interface CloudflareZone {
  id: string;
  name: string;
  status: string;
  paused?: boolean;
  account?: { id: string; name: string };
  plan?: { name: string };
}

/** A DNS record, as the Cloudflare API returns it (fields Dev Pulse uses). */
export interface CloudflareDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied?: boolean;
  proxiable?: boolean;
  ttl: number;
  priority?: number;
  comment?: string | null;
  modified_on?: string;
}

/** A token with its zones, or the error listing them gave. */
export interface TokenZones {
  token: CloudflareTokenType;
  zones: CloudflareZone[];
  error: string | null;
}

/** One Service domain's DNS, for the Service page. */
export interface DomainDnsRow {
  domain: string;
  /** The Cloudflare zone the domain is in, or null when no token manages it. */
  zone: { tokenId: string; id: string; name: string; status: string } | null;
  error: string | null;
  check: DomainDnsCheck | null;
}

/** DNS of all a Service's domains against its run servers. */
export interface ServiceDomainsDns {
  /** Cloudflare tokens in Dev Pulse; with none, nothing is checked. */
  tokens: number;
  targets: RunTarget[];
  /** Run servers whose host name did not resolve. */
  unresolved: string[];
  rows: DomainDnsRow[];
}

export interface Envelope<T> {
  success: boolean;
  errors?: { code?: number; message?: string }[];
  result: T;
  result_info?: { page: number; total_pages: number };
}
