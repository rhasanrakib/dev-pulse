import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { isCloudflareId, type DnsRecordBody } from '../../common/methods/dns-record';
import type { CloudflareDnsRecord, CloudflareZone } from './interfaces/cloudflare.interface';

const TIMEOUT_MS = 15_000;
const MAX_PAGES = 50;

/** A Cloudflare API failure; the message is safe to show (it never holds the token). */
export class CloudflareError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
  }
}

interface Envelope<T> {
  success: boolean;
  errors?: { code?: number; message?: string }[];
  result: T;
  result_info?: { page: number; total_pages: number };
}

/**
 * Calls the Cloudflare v4 API with a token. Ids are checked before they go
 * into a path, and the token only ever travels in the Authorization header.
 */
@Injectable()
export class CloudflareClient {
  constructor(private readonly config: AppConfigService) {}

  private async request<T>(token: string, method: string, path: string, body?: unknown): Promise<Envelope<T>> {
    let res: Response;
    try {
      res = await fetch(`${this.config.cloudflareApiUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch (err) {
      const e = err as Error;
      throw new CloudflareError(
        e.name === 'TimeoutError' ? `Cloudflare did not answer within ${TIMEOUT_MS / 1000} s` : 'Cloudflare could not be reached',
        null,
      );
    }
    const data = (await res.json().catch(() => null)) as Envelope<T> | null;
    if (!res.ok || !data?.success) {
      const first = data?.errors?.[0];
      const detail = first?.message ? `${first.message}${first.code ? ` (${first.code})` : ''}` : `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) {
        throw new CloudflareError(
          `Cloudflare refused the token: ${detail}. It needs Zone → Zone → Read and Zone → DNS → Edit for these zones`,
          res.status,
        );
      }
      throw new CloudflareError(`Cloudflare: ${detail}`, res.status);
    }
    return data;
  }

  private async all<T>(token: string, path: string, perPage: number): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const data = await this.request<T[]>(token, 'GET', `${path}${sep}page=${page}&per_page=${perPage}`);
      out.push(...(data.result ?? []));
      if (!data.result_info || page >= data.result_info.total_pages) break;
    }
    return out;
  }

  private zonePath(zoneId: string, rest = ''): string {
    if (!isCloudflareId(zoneId)) throw new CloudflareError('Not a Cloudflare zone id', 400);
    return `/zones/${zoneId}${rest}`;
  }

  async listZones(token: string): Promise<CloudflareZone[]> {
    return this.all<CloudflareZone>(token, '/zones?order=name', 50);
  }

  async getZone(token: string, zoneId: string): Promise<CloudflareZone> {
    return (await this.request<CloudflareZone>(token, 'GET', this.zonePath(zoneId))).result;
  }

  async listRecords(token: string, zoneId: string): Promise<CloudflareDnsRecord[]> {
    return this.all<CloudflareDnsRecord>(token, this.zonePath(zoneId, '/dns_records?order=type'), 100);
  }

  async getRecord(token: string, zoneId: string, recordId: string): Promise<CloudflareDnsRecord> {
    if (!isCloudflareId(recordId)) throw new CloudflareError('Not a Cloudflare record id', 400);
    return (await this.request<CloudflareDnsRecord>(token, 'GET', this.zonePath(zoneId, `/dns_records/${recordId}`))).result;
  }

  async createRecord(token: string, zoneId: string, body: DnsRecordBody): Promise<CloudflareDnsRecord> {
    return (await this.request<CloudflareDnsRecord>(token, 'POST', this.zonePath(zoneId, '/dns_records'), body)).result;
  }

  /** Replaces a record (PUT): every field is sent. */
  async updateRecord(token: string, zoneId: string, recordId: string, body: DnsRecordBody): Promise<CloudflareDnsRecord> {
    if (!isCloudflareId(recordId)) throw new CloudflareError('Not a Cloudflare record id', 400);
    return (await this.request<CloudflareDnsRecord>(token, 'PUT', this.zonePath(zoneId, `/dns_records/${recordId}`), body)).result;
  }

  async deleteRecord(token: string, zoneId: string, recordId: string): Promise<void> {
    if (!isCloudflareId(recordId)) throw new CloudflareError('Not a Cloudflare record id', 400);
    await this.request<{ id: string }>(token, 'DELETE', this.zonePath(zoneId, `/dns_records/${recordId}`));
  }
}
