import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { randomBytes } from 'node:crypto';
import { RedisService } from '../redis/redis.service';
import { ServersService } from '../servers/servers.service';
import { Project, ProjectDocument } from '../projects/schemas/project.schema';
import { NginxSite, NginxSiteDocument } from './schemas/nginx-site.schema';
import { Certificate, CertificateDocument } from './schemas/certificate.schema';
import { applyOutput, nginxApplyCommand, nginxScanCommand, parseNginxConf, parseNginxScan } from '../../common/methods/nginx-conf';
import { NGINX_APPLY_EXIT } from '../../common/constants/nginx-conf.constants';
import type { NginxChange } from '../../common/interfaces/nginx-conf.interface';
import { certbot, parseCertbotCertificates } from '../../common/methods/certbot';
import { isNginxFileName } from '../../common/methods/deploy-validators';
import { NGINX_DIRS } from '../../common/constants/deploy-validators.constants';
import type { NginxScanInfo } from '../servers/schemas/server.schema';
import type { NginxChangeResult, NewSiteInput, ScanResult } from './interfaces/nginx-site.interface';

const SCAN_TIMEOUT_MS = 30_000;
const APPLY_TIMEOUT_MS = 60_000;
const LOCK_MS = 10 * 60_000;
const SITES_AVAILABLE = '/etc/nginx/sites-available';
const SITES_ENABLED = '/etc/nginx/sites-enabled';
const CONF_D = '/etc/nginx/conf.d';

type ServerDoc = Awaited<ReturnType<ServersService['getById']>>;

/**
 * Nginx sites and certbot certificates on Servers. Scans keep a snapshot in
 * Mongo; every change is checked against the live file, tested with
 * `nginx -t` and undone if the test fails.
 */
@Injectable()
export class NginxService {
  private readonly logger = new Logger(NginxService.name);

  constructor(
    @InjectModel(NginxSite.name) private readonly sites: Model<NginxSiteDocument>,
    @InjectModel(Certificate.name) private readonly certs: Model<CertificateDocument>,
    @InjectModel(Project.name) private readonly projects: Model<ProjectDocument>,
    private readonly servers: ServersService,
    private readonly redis: RedisService,
  ) {}

  // ---- Locking: one nginx or certbot change per Server at a time ----

  private lockKey(serverId: string) {
    return `devrelay:nginx-lock:${serverId}`;
  }

  /** Takes the Server's lock, or throws if another change is running. Returns a release function. */
  async lock(serverId: string): Promise<() => Promise<void>> {
    const token = randomBytes(8).toString('hex');
    const ok = await this.redis.getClient().set(this.lockKey(serverId), token, 'PX', LOCK_MS, 'NX');
    if (ok !== 'OK') throw new ConflictException('Another nginx or certbot change is running on this server. Try again when it finishes.');
    return async () => {
      const key = this.lockKey(serverId);
      if ((await this.redis.getClient().get(key)) === token) await this.redis.getClient().del(key);
    };
  }

  private async locked<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
    const release = await this.lock(serverId);
    try {
      return await fn();
    } finally {
      await release().catch(() => undefined);
    }
  }

  // ---- Reading ----

  findSites(filter: { serverId?: string } = {}) {
    const q = filter.serverId && isValidObjectId(filter.serverId) ? { serverId: new Types.ObjectId(filter.serverId) } : {};
    return this.sites.find(q).sort({ path: 1 }).lean().exec();
  }

  findCertificates(filter: { serverId?: string } = {}) {
    const q = filter.serverId && isValidObjectId(filter.serverId) ? { serverId: new Types.ObjectId(filter.serverId) } : {};
    return this.certs.find(q).sort({ name: 1 }).lean().exec();
  }

  async findSite(id: string) {
    if (!isValidObjectId(id)) return null;
    return this.sites.findById(id).lean().exec();
  }

  async getSite(id: string) {
    const site = await this.findSite(id);
    if (!site) throw new NotFoundException('Nginx site not found. Scan the server again.');
    return site;
  }

  async findCertificate(id: string) {
    if (!isValidObjectId(id)) return null;
    return this.certs.findById(id).lean().exec();
  }

  // ---- Scanning ----

  /** Reads every nginx file and certificate on a Server and replaces the snapshot. */
  async scan(serverId: string): Promise<ScanResult> {
    const server = await this.servers.getById(serverId);
    const now = new Date();
    const info: NginxScanInfo = { at: now, ok: false, error: null, dirs: [], certbot: false, certbotError: null };
    let siteCount = 0;
    let certCount = 0;

    try {
      const [files, certs] = await Promise.all([
        this.servers.exec(server, nginxScanCommand(server.useSudo), { timeoutMs: SCAN_TIMEOUT_MS }),
        this.servers.exec(server, certbot.list(server.useSudo), { timeoutMs: SCAN_TIMEOUT_MS }),
      ]);

      if (files.code !== 0) {
        info.error = firstLine(files.stderr || files.stdout) || `The scan exited with ${files.code}`;
      } else {
        const scan = parseNginxScan(files.stdout);
        info.dirs = scan.dirs;
        info.ok = scan.dirs.length > 0;
        if (!info.ok) info.error = 'No nginx directories found (/etc/nginx/sites-available, sites-enabled or conf.d). Is nginx installed?';
        siteCount = await this.storeSites(server, scan, now);
      }

      if (certs.code === 0) {
        info.certbot = true;
        certCount = await this.storeCertificates(server, parseCertbotCertificates(`${certs.stdout}\n${certs.stderr}`), now);
      } else {
        const text = `${certs.stderr}\n${certs.stdout}`;
        info.certbot = !(certs.code === 127 || /command not found|not found/i.test(text));
        info.certbotError = info.certbot ? firstLine(text) || `certbot exited with ${certs.code}` : null;
        if (!info.certbot) await this.certs.deleteMany({ serverId: server._id }).exec();
      }
    } catch (err) {
      info.error = (err as Error).message;
    }

    await this.servers.setNginxScan(server._id, info);
    return { server: server.name, ok: info.ok, error: info.error, sites: siteCount, certificates: certCount };
  }

  /** Scans every connected Server, a few at a time. */
  async scanAll(): Promise<ScanResult[]> {
    const servers = await this.servers.findConnected();
    const results: ScanResult[] = [];
    for (let i = 0; i < servers.length; i += 4) {
      const batch = servers.slice(i, i + 4);
      results.push(...(await Promise.all(batch.map((s) => this.scan(s._id.toString())))));
    }
    return results;
  }

  private async storeSites(server: ServerDoc, scan: ReturnType<typeof parseNginxScan>, now: Date) {
    const projectByDomain = await this.appDomains();
    const seen: string[] = [];
    for (const file of scan.files) {
      const dir = file.path.slice(0, file.path.lastIndexOf('/'));
      const name = file.path.slice(dir.length + 1);
      const enabledBy = scan.links.filter((l) => l.target === file.path).map((l) => l.path);
      const enabled = dir === SITES_ENABLED || (dir === CONF_D ? name.endsWith('.conf') : enabledBy.length > 0);
      const summary = file.content === null ? parseNginxConf('') : parseNginxConf(file.content);
      const projectId = summary.serverNames.map((d) => projectByDomain.get(d.toLowerCase())).find(Boolean) ?? null;
      await this.sites
        .updateOne(
          { serverId: server._id, path: file.path },
          {
            $set: {
              dir,
              name,
              enabled,
              enabledBy,
              content: file.content,
              size: file.size,
              sha256: file.sha256,
              ...summary,
              projectId,
              scannedAt: now,
            },
          },
          { upsert: true },
        )
        .exec();
      seen.push(file.path);
    }
    await this.sites.deleteMany({ serverId: server._id, path: { $nin: seen } }).exec();
    return seen.length;
  }

  private async storeCertificates(server: ServerDoc, found: ReturnType<typeof parseCertbotCertificates>, now: Date) {
    for (const c of found) {
      await this.certs
        .updateOne(
          { serverId: server._id, name: c.name },
          { $set: { domains: c.domains, expiresAt: c.expiresAt, certPath: c.certPath, scannedAt: now } },
          { upsert: true },
        )
        .exec();
    }
    await this.certs.deleteMany({ serverId: server._id, name: { $nin: found.map((c) => c.name) } }).exec();
    return found.length;
  }

  /** Which Project's app serves each domain, to link scanned sites to it. */
  private async appDomains() {
    const map = new Map<string, Types.ObjectId>();
    const projects = await this.projects.find({ 'app.domains.0': { $exists: true } }, { 'app.domains': 1 }).lean().exec();
    for (const p of projects) for (const d of p.app?.domains ?? []) if (!map.has(d.toLowerCase())) map.set(d.toLowerCase(), p._id as Types.ObjectId);
    return map;
  }

  // ---- Changing files ----

  private async apply(server: ServerDoc, change: NginxChange, path: string, wantSha: string, extra = '', content?: string): Promise<NginxChangeResult> {
    const r = await this.servers.exec(server, nginxApplyCommand(change, path, wantSha, extra, server.useSudo), {
      stdin: content ?? '',
      timeoutMs: APPLY_TIMEOUT_MS,
    });
    const output = applyOutput(r.stdout, r.stderr);
    if (r.code === NGINX_APPLY_EXIT.drift) {
      throw new ConflictException(
        wantSha === 'none'
          ? `${path} already exists on the server. Scan again and edit that file instead.`
          : 'This file changed on the server since the last scan. Scan again, then make your change.',
      );
    }
    if (r.code === 0) return { ok: true, output, reloaded: true };
    if (r.code === NGINX_APPLY_EXIT.reloadFailed) return { ok: true, output, reloaded: false };
    if (r.code === NGINX_APPLY_EXIT.testFailed) return { ok: false, output, reloaded: false, restored: true };
    if (r.code === NGINX_APPLY_EXIT.noNginx) throw new BadRequestException('nginx is not installed on this server');
    return { ok: false, output: output || (r.timedOut ? 'Timed out' : `Exited with ${r.code}`), reloaded: false };
  }

  /** Runs one change under the Server's lock, then rescans it. */
  private async change(serverId: string, fn: (server: ServerDoc) => Promise<NginxChangeResult>) {
    const server = await this.servers.getById(serverId);
    const result = await this.locked(serverId, () => fn(server));
    await this.scan(serverId).catch((err) => this.logger.warn(`Rescan of ${server.name} failed: ${(err as Error).message}`));
    return result;
  }

  /** Where a new file goes: `dir` is sites-available or conf.d. */
  newSitePath(dir: string, fileName: string) {
    const name = fileName.trim();
    if (dir !== SITES_AVAILABLE && dir !== CONF_D) throw new BadRequestException('Choose sites-available or conf.d');
    const file = dir === CONF_D && !name.endsWith('.conf') ? `${name}.conf` : name;
    if (!isNginxFileName(file)) {
      throw new BadRequestException('File name may use letters, digits, dots, dashes and underscores, such as api.example.com');
    }
    return `${dir}/${file}`;
  }

  async create(input: NewSiteInput): Promise<NginxChangeResult & { path: string }> {
    const server = await this.servers.getById(input.serverId);
    if (!server.hostKey) throw new BadRequestException('Connect this server first');
    const path = this.newSitePath(input.dir, input.fileName);
    const content = normalise(input.content);
    if (!content.trim()) throw new BadRequestException('The file is empty');
    const link = input.dir === SITES_AVAILABLE && input.enable ? `${SITES_ENABLED}/${path.slice(SITES_AVAILABLE.length + 1)}` : '';
    const result = await this.change(input.serverId, (s) => this.apply(s, 'write', path, 'none', link, content));
    return { ...result, path };
  }

  async save(siteId: string, content: string): Promise<NginxChangeResult> {
    const site = await this.getSite(siteId);
    if (site.sha256 === null) throw new BadRequestException('This file is too large to edit here');
    const text = normalise(content);
    if (!text.trim()) throw new BadRequestException('The file is empty. To remove it, delete it instead.');
    return this.change(site.serverId.toString(), (s) => this.apply(s, 'write', site.path, site.sha256!, '', text));
  }

  async setEnabled(siteId: string, enabled: boolean): Promise<NginxChangeResult> {
    const site = await this.getSite(siteId);
    if (site.enabled === enabled) return { ok: true, output: enabled ? 'Already enabled' : 'Already disabled', reloaded: false };
    if (site.sha256 === null) throw new BadRequestException('This file is too large to manage here');
    let change: NginxChange;
    let extra = '';
    if (site.dir === SITES_AVAILABLE) {
      change = enabled ? 'link' : 'unlink';
      if (enabled) extra = `${SITES_ENABLED}/${site.name}`;
    } else if (site.dir === CONF_D) {
      change = 'rename';
      extra = enabled
        ? `${CONF_D}/${site.name.endsWith('.disabled') ? site.name.slice(0, -'.disabled'.length) : `${site.name}.conf`}`
        : `${CONF_D}/${site.name}.disabled`;
      if (enabled && !extra.endsWith('.conf')) extra = `${extra}.conf`;
    } else {
      throw new BadRequestException('This file lives in sites-enabled, so nginx always loads it. Move it to sites-available on the server to switch it off.');
    }
    return this.change(site.serverId.toString(), (s) => this.apply(s, change, site.path, site.sha256!, extra));
  }

  async delete(siteId: string): Promise<NginxChangeResult> {
    const site = await this.getSite(siteId);
    if (site.sha256 === null) throw new BadRequestException('This file is too large to manage here');
    return this.change(site.serverId.toString(), (s) => this.apply(s, 'delete', site.path, site.sha256!));
  }

  /** Directories a Server can take new files in. */
  newSiteDirs(dirs: string[] | undefined) {
    const known = dirs?.length ? dirs : [...NGINX_DIRS];
    return [SITES_AVAILABLE, CONF_D].filter((d) => known.includes(d));
  }
}

function firstLine(text: string) {
  return text.trim().split('\n')[0]?.slice(0, 200) ?? '';
}

/** Unix line endings and a final newline. */
function normalise(content: string) {
  const text = String(content ?? '').replace(/\r\n?/g, '\n');
  return text.endsWith('\n') ? text : `${text}\n`;
}
