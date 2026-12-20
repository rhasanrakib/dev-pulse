import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, type Types } from 'mongoose';
import { AppConfigService } from '../config/app-config.service';
import { decryptSecret, encryptSecret } from '../../common/methods/crypto.util';
import { dnsRecordBody, isEditableType } from '../../common/methods/dns-record';
import type { DnsRecordInput } from '../../common/interfaces/dns-record.interface';
import { checkDomain, zoneFor } from '../../common/methods/domain-dns';
import type { RunTarget } from '../../common/interfaces/domain-dns.interface';
import { CloudflareClient, CloudflareError } from './cloudflare.client';
import { CloudflareToken, CloudflareTokenDocument } from './schemas/cloudflare-token.schema';
import type {
  CloudflareDnsRecord,
  CloudflareTokenType,
  CloudflareZone,
  DomainDnsRow,
  ServiceDomainsDns,
  TokenZones,
} from './interfaces/cloudflare.interface';

/** How long a token's zone list is reused for Service domain checks. */
const ZONE_CACHE_MS = 5 * 60_000;
const RESOLVE_TIMEOUT_MS = 3000;

/** Turns a Cloudflare or validation failure into a 400 whose text is shown. */
async function cf<T>(work: Promise<T> | (() => T)): Promise<T> {
  try {
    return typeof work === 'function' ? work() : await work;
  } catch (err) {
    if (err instanceof CloudflareError) throw new BadRequestException(err.message);
    if (err instanceof Error && !(err instanceof HttpException)) throw new BadRequestException(err.message);
    throw err;
  }
}

/**
 * Cloudflare tokens and the DNS records of their zones. Zones and records
 * are read live from Cloudflare; only the (encrypted) tokens are stored.
 */
@Injectable()
export class DnsService {
  private readonly logger = new Logger('Dns');
  /** Zone lists per token id; records are always read fresh. */
  private readonly zoneCache = new Map<string, { at: number; zones: CloudflareZone[] }>();

  constructor(
    @InjectModel(CloudflareToken.name) private readonly model: Model<CloudflareTokenDocument>,
    private readonly config: AppConfigService,
    private readonly client: CloudflareClient,
  ) {}

  findTokens(): Promise<CloudflareTokenType[]> {
    return this.model.find().sort({ name: 1 }).lean().exec() as Promise<CloudflareTokenType[]>;
  }

  async getToken(id: string): Promise<CloudflareTokenType> {
    const token = isValidObjectId(id) ? ((await this.model.findById(id).lean().exec()) as CloudflareTokenType | null) : null;
    if (!token) throw new NotFoundException('Cloudflare token not found');
    return token;
  }

  private secret(token: CloudflareTokenType): string {
    return decryptSecret(token.tokenEncrypted, this.config.encryptionKey, `the Cloudflare token "${token.name}"`);
  }

  private async recordCheck(id: Types.ObjectId, ok: boolean, error: string | null, zones: number) {
    await this.model.updateOne({ _id: id }, { $set: { lastCheck: { at: new Date(), ok, error, zones } } }).exec();
  }

  /** Saves a token after Cloudflare accepts it for listing zones. */
  async addToken(nameRaw: string, tokenRaw: string): Promise<{ token: CloudflareTokenType; zones: number }> {
    const name = (nameRaw || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(name)) throw new BadRequestException('Name: letters, numbers, spaces, dots or dashes, at most 64');
    const secret = (tokenRaw || '').trim();
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(secret)) throw new BadRequestException('Paste the API token Cloudflare showed when you created it');
    if (await this.model.exists({ name })) throw new ConflictException(`There is already a token named ${name}`);

    const zones = await cf(this.client.listZones(secret));
    const doc = await this.model.create({
      name,
      tokenEncrypted: encryptSecret(secret, this.config.encryptionKey),
      tokenHint: secret.slice(-4),
      lastCheck: { at: new Date(), ok: true, error: null, zones: zones.length },
    });
    this.logger.log(`Cloudflare token "${name}" added (${zones.length} zones)`);
    return { token: doc.toObject() as CloudflareTokenType, zones: zones.length };
  }

  async removeToken(id: string): Promise<CloudflareTokenType> {
    const token = await this.getToken(id);
    await this.model.deleteOne({ _id: token._id }).exec();
    this.zoneCache.delete(token._id.toString());
    this.logger.log(`Cloudflare token "${token.name}" removed`);
    return token;
  }

  /** Lists the token's zones and records whether that worked. */
  async check(id: string): Promise<TokenZones> {
    return this.zonesOf(await this.getToken(id));
  }

  private async zonesOf(token: CloudflareTokenType): Promise<TokenZones> {
    try {
      const zones = await this.client.listZones(this.secret(token));
      this.zoneCache.set(token._id.toString(), { at: Date.now(), zones });
      await this.recordCheck(token._id, true, null, zones.length);
      return { token, zones, error: null };
    } catch (err) {
      this.zoneCache.delete(token._id.toString());
      const error = err instanceof CloudflareError ? err.message : 'The token could not be used';
      await this.recordCheck(token._id, false, error, 0);
      return { token, zones: [], error };
    }
  }

  /** Every token with its zones, read from Cloudflare now. */
  async tokensWithZones(): Promise<TokenZones[]> {
    return Promise.all((await this.findTokens()).map((t) => this.zonesOf(t)));
  }

  async zone(tokenId: string, zoneId: string): Promise<{ token: CloudflareTokenType; zone: CloudflareZone; records: CloudflareDnsRecord[] }> {
    const token = await this.getToken(tokenId);
    const secret = this.secret(token);
    const [zone, records] = await cf(Promise.all([this.client.getZone(secret, zoneId), this.client.listRecords(secret, zoneId)]));
    return { token, zone, records };
  }

  async record(tokenId: string, zoneId: string, recordId: string) {
    const token = await this.getToken(tokenId);
    const secret = this.secret(token);
    const [zone, record] = await cf(Promise.all([this.client.getZone(secret, zoneId), this.client.getRecord(secret, zoneId, recordId)]));
    return { token, zone, record };
  }

  async createRecord(tokenId: string, zoneId: string, input: DnsRecordInput, by: string): Promise<CloudflareDnsRecord> {
    const token = await this.getToken(tokenId);
    const secret = this.secret(token);
    const zone = await cf(this.client.getZone(secret, zoneId));
    const body = await cf(() => dnsRecordBody(input, zone.name));
    const created = await cf(this.client.createRecord(secret, zoneId, body));
    this.logger.log(`DNS record added: ${body.type} ${body.name} by ${by}`);
    return created;
  }

  async updateRecord(tokenId: string, zoneId: string, recordId: string, input: DnsRecordInput, by: string): Promise<CloudflareDnsRecord> {
    const { token, zone, record } = await this.record(tokenId, zoneId, recordId);
    if (!isEditableType(record.type)) throw new BadRequestException(`${record.type} records can only be edited in Cloudflare`);
    // The type of an existing record stays as it is
    const body = await cf(() => dnsRecordBody({ ...input, type: record.type }, zone.name));
    const updated = await cf(this.client.updateRecord(this.secret(token), zoneId, recordId, body));
    this.logger.log(`DNS record changed: ${body.type} ${body.name} by ${by}`);
    return updated;
  }

  async deleteRecord(tokenId: string, zoneId: string, recordId: string, by: string): Promise<CloudflareDnsRecord> {
    const { token, record } = await this.record(tokenId, zoneId, recordId);
    await cf(this.client.deleteRecord(this.secret(token), zoneId, recordId));
    this.logger.log(`DNS record deleted: ${record.type} ${record.name} by ${by}`);
    return record;
  }

  // ---- Service domains ----------------------------------------------------

  private async cachedZones(token: CloudflareTokenType): Promise<CloudflareZone[]> {
    const hit = this.zoneCache.get(token._id.toString());
    if (hit && Date.now() - hit.at < ZONE_CACHE_MS) return hit.zones;
    const zones = await this.client.listZones(this.secret(token));
    this.zoneCache.set(token._id.toString(), { at: Date.now(), zones });
    return zones;
  }

  /** The addresses of the run servers: IPs as they are, host names looked up. */
  async runTargets(servers: { name: string; host: string }[]): Promise<{ targets: RunTarget[]; unresolved: string[] }> {
    const targets: RunTarget[] = [];
    const unresolved: string[] = [];
    await Promise.all(
      servers.map(async (s) => {
        if (isIP(s.host)) {
          targets.push({ server: s.name, address: s.host });
          return;
        }
        const found = await Promise.race([
          lookup(s.host, { all: true }).catch(() => []),
          new Promise<[]>((r) => setTimeout(() => r([]), RESOLVE_TIMEOUT_MS).unref()),
        ]);
        if (found.length === 0) unresolved.push(s.name);
        for (const a of found) targets.push({ server: s.name, address: a.address });
      }),
    );
    // Keep the order of the servers as given
    const order = servers.map((s) => s.name);
    targets.sort((a, b) => order.indexOf(a.server) - order.indexOf(b.server));
    return { targets, unresolved };
  }

  /**
   * Whether each domain points at the run servers. Zone lists are cached for
   * a few minutes; records are read fresh, once per zone.
   */
  async serviceDomains(domains: string[], runServers: { name: string; host: string }[]): Promise<ServiceDomainsDns> {
    const tokens = await this.findTokens();
    if (tokens.length === 0 || domains.length === 0) return { tokens: tokens.length, targets: [], unresolved: [], rows: [] };
    const { targets, unresolved } = await this.runTargets(runServers);

    const zones: { token: CloudflareTokenType; zone: CloudflareZone }[] = [];
    let tokenError: string | null = null;
    for (const token of tokens) {
      try {
        for (const zone of await this.cachedZones(token)) zones.push({ token, zone });
      } catch (err) {
        tokenError = err instanceof CloudflareError ? `${token.name}: ${err.message}` : `${token.name} could not be used`;
      }
    }

    const records = new Map<string, Promise<CloudflareDnsRecord[]>>();
    const rows: DomainDnsRow[] = [];
    for (const domain of domains) {
      const match = zoneFor(domain, zones.map((z) => ({ ...z, name: z.zone.name })));
      if (!match) {
        rows.push({ domain, zone: null, error: tokenError, check: null });
        continue;
      }
      const zone = { tokenId: match.token._id.toString(), id: match.zone.id, name: match.zone.name, status: match.zone.status };
      if (!records.has(zone.id)) records.set(zone.id, this.client.listRecords(this.secret(match.token), zone.id));
      try {
        rows.push({ domain, zone, error: null, check: checkDomain(domain, await records.get(zone.id)!, targets) });
      } catch (err) {
        rows.push({ domain, zone, error: err instanceof CloudflareError ? err.message : 'The records could not be read', check: null });
      }
    }
    return { tokens: tokens.length, targets, unresolved, rows };
  }

  /**
   * Applies the fix the check offers for one domain, after checking again:
   * `add` creates DNS-only records for the run servers, `update` points the
   * one record elsewhere at the run server. Returns what was done.
   */
  async fixServiceDomain(
    serviceName: string,
    domain: string,
    kind: string,
    runServers: { name: string; host: string }[],
    by: string,
  ): Promise<string> {
    const { rows } = await this.serviceDomains([domain], runServers);
    const row = rows[0];
    if (!row?.zone) throw new BadRequestException(`No Cloudflare token manages ${domain}`);
    if (row.error || !row.check) throw new BadRequestException(row.error ?? `The records of ${domain} could not be read`);
    const fix = row.check.fix;
    if (!fix || fix.kind !== kind) throw new BadRequestException(`${domain} changed since the page loaded; check it again`);
    const token = await this.getToken(row.zone.tokenId);
    const secret = this.secret(token);
    const comment = `Dev Pulse: ${serviceName}`.slice(0, 100);

    if (fix.kind === 'add') {
      for (const t of fix.targets) {
        const body = await cf(() =>
          dnsRecordBody({ type: isIP(t.address) === 6 ? 'AAAA' : 'A', name: domain, content: t.address, ttl: '1', proxied: false, priority: '', comment }, row.zone!.name),
        );
        await cf(this.client.createRecord(secret, row.zone.id, body));
        this.logger.log(`DNS record added: ${body.type} ${body.name} by ${by} (Service ${serviceName})`);
      }
      const servers = [...new Set(fix.targets.map((t) => t.server))];
      return `${domain} now points to ${servers.join(', ')}.`;
    }

    const r = fix.record;
    const body = await cf(() =>
      dnsRecordBody(
        { type: r.type, name: r.name, content: fix.target.address, ttl: String(r.ttl ?? 1), proxied: !!r.proxied, priority: '', comment: r.comment ?? '' },
        row.zone!.name,
      ),
    );
    await cf(this.client.updateRecord(secret, row.zone.id, r.id, body));
    this.logger.log(`DNS record changed: ${body.type} ${body.name} by ${by} (Service ${serviceName})`);
    return `${domain} now points to ${fix.target.server} instead of ${r.content}.`;
  }
}
