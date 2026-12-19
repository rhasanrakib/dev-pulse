import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import { isValidObjectId, Model, Types } from 'mongoose';
import { RedisService } from '../redis/redis.service';
import { ServersService } from '../servers/servers.service';
import { AuditService } from '../audit/audit.service';
import { WireguardOpsService } from './wireguard-ops.service';
import { WireguardNetwork, WireguardNetworkDocument } from './schemas/wireguard-network.schema';
import { WireguardHub, WireguardHubDocument } from './schemas/wireguard-hub.schema';
import { WireguardPeer, WireguardPeerDocument } from './schemas/wireguard-peer.schema';
import { allocatePeerIp, clientConfigTemplate, parsePeerDump, parseSidecarStatus, peerConfigTemplate, peerNameError } from '../../common/methods/wireguard-peers';
import { AppConfigService } from '../config/app-config.service';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cmd, sudo } from '../../common/methods/shell-quote';
import { subnetError } from '../../common/methods/ipv4';
import {
  hubConfig,
  isWgKey,
  parseApplyResult,
  parsePreflight,
  parseStatus,
  planHub,
  planPeer,
  scriptError,
} from '../../common/methods/wireguard-config';
import {
  WG_APPLY_SCRIPT,
  WG_DEFAULT_NETWORK_NAME,
  WG_DEFAULT_PORT,
  WG_PREFLIGHT_SCRIPT,
  WG_STATUS_SCRIPT,
  WG_DUMP_SCRIPT,
  WG_IP_COOLDOWN_MS,
  WG_ONLINE_MS,
  WG_STATS_CACHE_SECONDS,
  WG_TUNNELS,
  WG_LEAVE_SCRIPT,
  WG_PLATFORM_FRESH_MS,
} from '../../common/constants/wireguard.constants';
import type { WgHubPlan, WgTunnel } from '../../common/interfaces/wireguard.interface';
import type { WgActor, WgHubPlanRecord, WgOperation, WgOpLog } from './interfaces/wireguard.interface';

const PLAN_TTL_SECONDS = 15 * 60;
const READ_TIMEOUT_MS = 30_000;
const APPLY_TIMEOUT_MS = 8 * 60_000;
const PEER_APPLY_TIMEOUT_MS = 60_000;

type ServerDoc = NonNullable<Awaited<ReturnType<ServersService['findById']>>>;

const planHash = (plan: WgHubPlan) => createHash('sha256').update(JSON.stringify(plan)).digest('hex');

/** The private network: one per organization, with one hub (ADR 0011). */
@Injectable()
export class WireguardService {
  constructor(
    @InjectModel(WireguardNetwork.name) private readonly networks: Model<WireguardNetworkDocument>,
    @InjectModel(WireguardHub.name) private readonly hubs: Model<WireguardHubDocument>,
    @InjectModel(WireguardPeer.name) private readonly peers: Model<WireguardPeerDocument>,
    private readonly redis: RedisService,
    private readonly servers: ServersService,
    private readonly ops: WireguardOpsService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  // ---- The network ----

  /** The organization's network, made with the defaults the first time. */
  async getNetwork(by = '') {
    const found = await this.networks.findOne({ key: 'default' }).lean().exec();
    if (found) return found;
    await this.networks
      .updateOne({ key: 'default' }, { $setOnInsert: { key: 'default', name: WG_DEFAULT_NETWORK_NAME, createdBy: by } }, { upsert: true })
      .exec();
    return (await this.networks.findOne({ key: 'default' }).lean().exec())!;
  }

  async updateNetwork(input: { name: string; subnet: string }, actor: WgActor) {
    const network = await this.getNetwork(actor.name);
    const name = input.name.trim();
    if (!name || name.length > 64) throw new BadRequestException('Name is required (at most 64 characters)');
    const subnet = input.subnet.trim();
    if (subnet !== network.subnet) {
      if (await this.findHub()) throw new BadRequestException('The subnet is fixed once a server is the hub: every address on the network comes from it.');
      const err = subnetError(subnet);
      if (err) throw new BadRequestException(err);
    }
    await this.networks.updateOne({ _id: network._id }, { $set: { name, subnet } }).exec();
    await this.audit.record(actor, {
      area: 'servers',
      action: 'private-network.settings',
      outcome: 'ok',
      target: name,
      targetId: network._id.toString(),
      detail: subnet === network.subnet ? `Name: ${name}` : `Subnet ${network.subnet} → ${subnet}`,
    });
  }

  // ---- The hub ----

  findHub() {
    return this.hubs.findOne().lean().exec();
  }

  async hubOnServer(serverId: string) {
    if (!isValidObjectId(serverId)) return null;
    return this.hubs.findOne({ serverId: new Types.ObjectId(serverId) }).lean().exec();
  }

  private async connectedServer(serverId: string): Promise<ServerDoc> {
    const server = await this.servers.getById(serverId);
    if (!server.hostKey) throw new BadRequestException('Connect this server first: confirm its host key on the server page.');
    return server;
  }

  private run(server: ServerDoc, script: string, args: (string | number)[] = [], opts: Parameters<ServersService['exec']>[2] = {}) {
    return this.servers.exec(server, cmd([...sudo(server.useSudo), 'sh', '-c', script, 'sh', ...args]), { timeoutMs: READ_TIMEOUT_MS, ...opts });
  }

  /** Reads the server and works out what turning on the hub, or joining as a peer, would do there. */
  private async planFor(server: ServerDoc, kind: 'hub' | 'peer' = 'hub') {
    const [network, existing] = await Promise.all([this.getNetwork(), this.findHub()]);
    const isHub = !!existing && existing.serverId.toString() === server._id.toString();
    if (kind === 'hub' && existing && !isHub) {
      const other = await this.servers.findById(existing.serverId);
      throw new BadRequestException(`${other?.name ?? 'Another server'} is already the hub. The network has one hub.`);
    }
    if (kind === 'peer') {
      if (!existing || existing.status !== 'up' || !existing.publicKey) throw new BadRequestException('Turn on the hub first: servers join the network through it.');
      if (isHub) throw new BadRequestException('This server is the hub: it is on the network already.');
    }
    const r = await this.run(server, WG_PREFLIGHT_SCRIPT);
    if (r.code !== 0) throw new BadRequestException(`Could not read the server: ${(r.stderr || r.stdout).trim().split('\n')[0] || `exit ${r.code}`}`);
    const pre = parsePreflight(r.stdout);
    if (kind === 'peer') {
      const hubServer = await this.servers.findById(existing!.serverId);
      const plan = planPeer({ pre, subnet: network.subnet, hubName: hubServer?.name ?? 'hub', hubEndpoint: existing!.endpoint, listenPort: existing!.listenPort });
      return { network, plan };
    }
    const plan = planHub({ pre, subnet: network.subnet, listenPort: existing?.listenPort ?? WG_DEFAULT_PORT, host: server.host, reapply: !!existing });
    return { network, plan };
  }

  /** Step one: read the server and keep the preview for the user to confirm. */
  async preview(serverId: string, actor: WgActor, kind: 'hub' | 'peer' = 'hub'): Promise<WgHubPlanRecord> {
    const server = await this.connectedServer(serverId);
    const { network, plan } = await this.planFor(server, kind);
    const record: WgHubPlanRecord = {
      id: randomBytes(12).toString('hex'),
      kind,
      serverId: server._id.toString(),
      networkId: network._id.toString(),
      plan,
      hash: planHash(plan),
      by: actor.name,
      createdAt: new Date().toISOString(),
    };
    await this.redis.getClient().set(`devrelay:wg-plan:${record.id}`, JSON.stringify(record), 'EX', PLAN_TTL_SECONDS);
    return record;
  }

  async getPlan(id: string): Promise<WgHubPlanRecord | null> {
    if (!/^[a-f0-9]{24}$/.test(id)) return null;
    const raw = await this.redis.getClient().get(`devrelay:wg-plan:${id}`);
    return raw ? (JSON.parse(raw) as WgHubPlanRecord) : null;
  }

  /**
   * Step two: applies the preview the user confirmed, as a background
   * operation. Refused when the server no longer matches the preview.
   */
  async enable(planId: string, actor: WgActor): Promise<WgOperation> {
    const record = await this.getPlan(planId);
    if (!record) throw new BadRequestException('That preview expired (previews are kept 15 minutes). Preview again.');
    if (!record.plan.ok) throw new BadRequestException('Fix the problems in the preview first.');
    const server = await this.connectedServer(record.serverId);
    await this.redis.getClient().del(`devrelay:wg-plan:${planId}`);
    const peer = record.kind === 'peer';
    return this.ops.start(
      { serverId: server._id.toString(), serverName: server.name, title: peer ? 'Join the private network' : 'Turn on the private network hub', by: actor.name, back: `/private-network` },
      (log) => (peer ? this.applyPeer(server, record, actor, log) : this.applyHub(server, record, actor, log)),
    );
  }

  private async applyHub(server: ServerDoc, record: WgHubPlanRecord, actor: WgActor, log: WgOpLog) {
    const fail = async (message: string, hubId?: Types.ObjectId) => {
      if (hubId) await this.hubs.updateOne({ _id: hubId }, { $set: { status: 'error', lastError: message } }).exec();
      await this.audit.record(actor, { area: 'servers', action: 'private-network.hub.enable', outcome: 'failed', target: server.name, targetId: server._id.toString(), detail: message });
      throw new Error(message);
    };

    log('[devpulse] Checking the server again…\n');
    const { network, plan } = await this.planFor(server);
    if (planHash(plan) !== record.hash || network._id.toString() !== record.networkId) {
      return fail('The server or the network changed since the preview, so nothing was changed. Preview again.');
    }

    const hub = await this.hubs
      .findOneAndUpdate(
        { networkId: network._id },
        {
          $set: { serverId: server._id, endpoint: server.host, wgIp: plan.address, firewall: plan.firewall, forward: plan.forward, listenPort: plan.listenPort, lastError: null },
          $setOnInsert: { networkId: network._id, status: 'enabling', publicKey: null },
        },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .exec();

    const config = await this.renderHubConfig({ networkId: network._id, wgIp: plan.address, listenPort: plan.listenPort, firewall: plan.firewall, forward: plan.forward }, plan.subnet);
    log(`[devpulse] Applying the hub config (${plan.address} on ${plan.subnet}, UDP ${plan.listenPort})…\n`);
    const lines = this.ops.lines(log);
    const r = await this.run(server, WG_APPLY_SCRIPT, [plan.listenPort, plan.firewall], {
      stdin: config,
      timeoutMs: APPLY_TIMEOUT_MS,
      onData: (chunk) => lines.push(chunk),
    });
    lines.flush();
    const out = `${r.stdout}\n${r.stderr}`;
    if (r.timedOut) return fail('Timed out while turning on WireGuard', hub!._id);
    if (r.code !== 0) return fail(scriptError(out) ?? `The setup script exited with ${r.code}`, hub!._id);

    let result;
    try {
      result = parseApplyResult(r.stdout);
    } catch (err) {
      return fail((err as Error).message, hub!._id);
    }
    await this.hubs
      .updateOne(
        { _id: hub!._id },
        {
          $set: {
            status: 'up',
            publicKey: result.publicKey,
            listenPort: result.listenPort,
            lastError: null,
            enabledBy: actor.name,
            enabledAt: new Date(),
            lastCheck: { at: new Date(), installed: true, up: true, enabled: true, error: null },
          },
        },
      )
      .exec();
    log(`\n[devpulse] The hub is up. Public key: ${result.publicKey}\n`, [result.publicKey]);
    log(`[devpulse] Devices will connect to ${server.host}:${result.listenPort}.\n`);
    await this.audit.record(actor, {
      area: 'servers',
      action: 'private-network.hub.enable',
      outcome: 'ok',
      target: server.name,
      targetId: server._id.toString(),
      detail: `${plan.address} on ${plan.subnet}, UDP ${result.listenPort}, firewall: ${plan.firewall}`,
    });
  }

  // ---- Servers as peers ----

  private async applyPeer(server: ServerDoc, record: WgHubPlanRecord, actor: WgActor, log: WgOpLog) {
    const fail = async (message: string): Promise<never> => {
      await this.audit.record(actor, { area: 'servers', action: 'private-network.server.join', outcome: 'failed', target: server.name, targetId: server._id.toString(), detail: message });
      throw new Error(message);
    };
    log('[devpulse] Checking the server again…\n');
    const { network, plan } = await this.planFor(server, 'peer');
    if (planHash(plan) !== record.hash || network._id.toString() !== record.networkId) {
      return fail('The server or the network changed since the preview, so nothing was changed. Preview again.');
    }
    const hub = await this.readyHub();
    // Addresses are handed out under the hub's lock
    const releaseHub = await this.ops.lock(hub.serverId.toString());
    try {
      const existing = await this.peers.findOne({ serverId: server._id, active: true }).lean().exec();
      let wgIp = existing?.wgIp ?? null;
      if (!wgIp) {
        const since = new Date(Date.now() - WG_IP_COOLDOWN_MS);
        const taken = await this.peers.find({ networkId: network._id, $or: [{ active: true }, { revokedAt: { $gt: since } }] }, { wgIp: 1, revokedAt: 1, active: 1 }).lean().exec();
        wgIp = allocatePeerIp(network.subnet, taken.map((p) => ({ wgIp: p.wgIp, revokedAt: p.active ? null : p.revokedAt })));
        if (!wgIp) return fail(`The network ${network.subnet} is full.`);
      }
      const config = peerConfigTemplate({ address: wgIp, subnet: network.subnet, hubPublicKey: hub.publicKey!, endpoint: hub.endpoint, listenPort: hub.listenPort, managed: true });
      log(`[devpulse] Writing wg0.conf (${wgIp}, through ${hub.endpoint}:${hub.listenPort})…\n`);
      const lines = this.ops.lines(log);
      const r = await this.run(server, WG_APPLY_SCRIPT, [hub.listenPort, 'none'], { stdin: config, timeoutMs: APPLY_TIMEOUT_MS, onData: (chunk) => lines.push(chunk) });
      lines.flush();
      if (r.timedOut) return fail('Timed out while setting up WireGuard');
      if (r.code !== 0) return fail(scriptError(`${r.stdout}\n${r.stderr}`) ?? `The setup script exited with ${r.code}`);
      let publicKey: string;
      try {
        publicKey = parseApplyResult(r.stdout).publicKey;
      } catch (err) {
        return fail((err as Error).message);
      }

      let createdId: Types.ObjectId | null = null;
      if (existing) {
        await this.peers.updateOne({ _id: existing._id }, { $set: { publicKey, name: server.name } }).exec();
      } else {
        const peer = await this.peers.create({
          networkId: network._id, kind: 'server', name: server.name, publicKey, wgIp, tunnel: 'split', serverId: server._id,
          ownerId: actor.id && isValidObjectId(actor.id) ? new Types.ObjectId(actor.id) : null, ownerName: actor.name,
        });
        createdId = peer._id as Types.ObjectId;
      }
      log('[devpulse] Adding the server to the hub…\n');
      try {
        await this.pushHubConfig(hub);
      } catch (err) {
        if (createdId) await this.peers.deleteOne({ _id: createdId }).exec();
        return fail(`The hub could not be updated: ${(err as Error).message}. wg0 on this server is up but cannot reach the hub yet; join again.`);
      }
      await this.redis.getClient().del('devrelay:wg-stats');
      log(`\n[devpulse] ${server.name} is on the network at ${wgIp}. Public key: ${publicKey}\n`, [publicKey]);
      await this.audit.record(actor, { area: 'servers', action: 'private-network.server.join', outcome: 'ok', target: server.name, targetId: server._id.toString(), detail: `${wgIp} through ${hub.endpoint}:${hub.listenPort}` });
    } finally {
      await releaseHub().catch(() => undefined);
    }
  }

  /** The active peer record of a Server on the network, if it is one. */
  async serverPeer(serverId: string) {
    if (!isValidObjectId(serverId)) return null;
    return this.peers.findOne({ serverId: new Types.ObjectId(serverId), active: true }).lean().exec();
  }

  /**
   * Takes a Server off the network: off the hub first (so it can't connect
   * any more), then wg0 is stopped on the Server and its wg0.conf moved to
   * the backups. Refused while Dev Pulse manages the Server over WireGuard.
   */
  async leave(serverId: string, actor: WgActor): Promise<{ error: string | null; name: string }> {
    const server = await this.connectedServer(serverId);
    const peer = await this.serverPeer(serverId);
    if (!peer) throw new BadRequestException('This server is not on the private network.');
    if (server.managePrivately) throw new BadRequestException('Dev Pulse reaches this server over the private network. Switch it to its public address first.');
    const revoked = await this.revokePeer(peer._id.toString(), actor);
    let error = revoked.error;
    const release = await this.ops.lock(serverId);
    try {
      const r = await this.run(server, WG_LEAVE_SCRIPT, [], { timeoutMs: 60_000 });
      if (r.code !== 0) error = scriptError(`${r.stdout}\n${r.stderr}`) ?? `Stopping wg0 exited with ${r.code}`;
    } catch (err) {
      error = (err as Error).message;
    } finally {
      await release().catch(() => undefined);
    }
    await this.audit.record(actor, { area: 'servers', action: 'private-network.server.leave', outcome: error ? 'failed' : 'ok', target: server.name, targetId: serverId, detail: error ?? `${peer.wgIp} removed; wg0 stopped` });
    return { error, name: server.name };
  }

  // ---- Dev Pulse itself (the sidecar) ----

  /** What the WireGuard sidecar reports, read from the shared folder. Never holds a private key. */
  async platform() {
    const dir = this.config.wgSharedDir;
    const peer = await this.peers.findOne({ kind: 'platform', active: true }).lean().exec();
    if (!dir) return { available: false as const, peer, publicKey: null, status: null, fresh: false };
    const read = (name: string) => readFile(join(dir, name), 'utf8').catch(() => '');
    const [pub, statusText] = await Promise.all([read('public_key'), read('status')]);
    const publicKey = isWgKey(pub.trim()) ? pub.trim() : null;
    const status = statusText ? parseSidecarStatus(statusText) : null;
    const fresh = !!peer && !!status?.handshake && Date.now() - status.handshake.getTime() < WG_PLATFORM_FRESH_MS && peer.publicKey === publicKey;
    return { available: true as const, peer, publicKey, status, fresh };
  }

  /** Puts Dev Pulse on the network: a peer on the hub, and the sidecar's config template. */
  async connectPlatform(actor: WgActor) {
    const info = await this.platform();
    if (!info.available) throw new BadRequestException('Dev Pulse runs without the WireGuard sidecar. Start it with docker-compose.private-network.yml.');
    if (!info.publicKey) throw new BadRequestException('The WireGuard sidecar has not published its public key yet. Check that the wg container is running.');
    const hub = await this.readyHub();
    const network = await this.getNetwork();
    const release = await this.ops.lock(hub.serverId.toString());
    try {
      let peer = info.peer;
      if (peer && peer.publicKey !== info.publicKey) {
        await this.peers.updateOne({ _id: peer._id }, { $set: { publicKey: info.publicKey } }).exec();
      } else if (!peer) {
        const since = new Date(Date.now() - WG_IP_COOLDOWN_MS);
        const taken = await this.peers.find({ networkId: network._id, $or: [{ active: true }, { revokedAt: { $gt: since } }] }, { wgIp: 1, revokedAt: 1, active: 1 }).lean().exec();
        const wgIp = allocatePeerIp(network.subnet, taken.map((p) => ({ wgIp: p.wgIp, revokedAt: p.active ? null : p.revokedAt })));
        if (!wgIp) throw new BadRequestException(`The network ${network.subnet} is full.`);
        peer = (await this.peers.create({ networkId: network._id, kind: 'platform', name: 'Dev Pulse', publicKey: info.publicKey, wgIp, tunnel: 'split', ownerName: actor.name })).toObject();
      }
      try {
        await this.pushHubConfig(hub);
      } catch (err) {
        if (!info.peer) await this.peers.deleteOne({ _id: peer!._id }).exec();
        throw new BadRequestException(`The hub could not be updated: ${(err as Error).message}`);
      }
      const template = peerConfigTemplate({ address: peer!.wgIp, subnet: network.subnet, hubPublicKey: hub.publicKey!, endpoint: hub.endpoint, listenPort: hub.listenPort, managed: false });
      const file = join(this.config.wgSharedDir!, 'wg0.conf.tmpl');
      await writeFile(`${file}.tmp`, template, { mode: 0o644 });
      await rename(`${file}.tmp`, file);
      await this.redis.getClient().del('devrelay:wg-stats');
      await this.audit.record(actor, { area: 'servers', action: 'private-network.platform.connect', outcome: 'ok', target: 'Dev Pulse', detail: peer!.wgIp });
      return peer!;
    } finally {
      await release().catch(() => undefined);
    }
  }

  async disconnectPlatform(actor: WgActor) {
    const managed = await this.servers.findAll().then((all) => all.filter((s) => s.managePrivately));
    if (managed.length) throw new BadRequestException(`Dev Pulse reaches ${managed.map((s) => s.name).join(', ')} over the private network. Switch them to their public address first.`);
    const info = await this.platform();
    if (info.peer) await this.revokePeer(info.peer._id.toString(), actor);
    if (this.config.wgSharedDir) await unlink(join(this.config.wgSharedDir, 'wg0.conf.tmpl')).catch(() => undefined);
    await this.audit.record(actor, { area: 'servers', action: 'private-network.platform.disconnect', outcome: 'ok', target: 'Dev Pulse' });
  }

  // ---- How Dev Pulse reaches a Server ----

  /**
   * Switches Dev Pulse's SSH to the Server's private address, or back to its
   * public one. The new path is tested on a fresh connection first; nothing
   * changes if the test fails. Nothing changes on the Server either.
   */
  async setManagement(serverId: string, path: 'private' | 'public', actor: WgActor): Promise<string> {
    const server = await this.connectedServer(serverId);
    let host: string;
    if (path === 'private') {
      const hub = await this.hubOnServer(serverId);
      const peer = hub ? null : await this.serverPeer(serverId);
      const privateHost = hub?.wgIp ?? peer?.wgIp;
      if (!privateHost) throw new BadRequestException('Put this server on the private network first.');
      const platform = await this.platform();
      if (!platform.fresh) throw new BadRequestException('Dev Pulse is not connected to the private network (no handshake from its WireGuard sidecar in the last 3 minutes). Connect Dev Pulse first.');
      host = privateHost;
    } else {
      host = server.host;
    }
    const probe = await this.servers.probe(server, host);
    const where = path === 'private' ? `over the private network at ${host}` : `at its public address ${host}`;
    if (!probe.ok) {
      await this.audit.record(actor, { area: 'servers', action: 'private-network.server.management', outcome: 'failed', target: server.name, targetId: serverId, detail: `Test ${where} failed: ${probe.error}` });
      throw new BadRequestException(`Dev Pulse could not sign in ${where}: ${probe.error}. Nothing was changed.`);
    }
    await this.servers.setManagementPath(serverId, path === 'private' ? host : null);
    await this.audit.record(actor, { area: 'servers', action: 'private-network.server.management', outcome: 'ok', target: server.name, targetId: serverId, detail: `Managed ${where}` });
    return where;
  }

  /** The hub's wg0.conf with every active peer, the private key left as a placeholder. */
  private async renderHubConfig(
    hub: Pick<WireguardHub, 'networkId' | 'wgIp' | 'listenPort' | 'firewall' | 'forward'>,
    subnet: string,
  ): Promise<string> {
    const peers = await this.peers.find({ networkId: hub.networkId, active: true }).sort({ createdAt: 1 }).lean().exec();
    return hubConfig({
      address: hub.wgIp,
      subnet,
      listenPort: hub.listenPort,
      firewall: hub.firewall,
      forward: hub.forward,
      peers: peers.map((p) => ({
        name: `${{ server: 'Server', platform: 'Dev Pulse', device: 'Device' }[p.kind]}: ${p.name}`,
        publicKey: p.publicKey,
        allowedIps: [`${p.wgIp}/32`],
      })),
    });
  }

  /**
   * Rewrites the hub's wg0.conf from the database and applies it live
   * (`wg syncconf`, no restart). The caller holds the hub's lock.
   */
  private async pushHubConfig(hub: WireguardHub & { _id: Types.ObjectId }, log?: WgOpLog): Promise<void> {
    const [server, network] = await Promise.all([this.connectedServer(hub.serverId.toString()), this.getNetwork()]);
    const config = await this.renderHubConfig(hub, network.subnet);
    const lines = log ? this.ops.lines(log) : null;
    const r = await this.run(server, WG_APPLY_SCRIPT, [hub.listenPort, hub.firewall], {
      stdin: config,
      timeoutMs: PEER_APPLY_TIMEOUT_MS,
      onData: lines ? (chunk) => lines.push(chunk) : undefined,
    });
    lines?.flush();
    if (r.timedOut) throw new Error('Timed out while updating the hub');
    if (r.code !== 0) throw new Error(scriptError(`${r.stdout}\n${r.stderr}`) ?? `The hub update exited with ${r.code}`);
    const result = parseApplyResult(r.stdout);
    if (hub.publicKey && result.publicKey !== hub.publicKey) {
      throw new Error("The hub's WireGuard key is not the one Dev Pulse set up. Set the hub up again from the Private network page.");
    }
  }

  /** The hub, when it is ready for peers. */
  private async readyHub() {
    const hub = await this.findHub();
    if (!hub) throw new BadRequestException('Turn on the hub first.');
    if (hub.status !== 'up' || !hub.publicKey) throw new BadRequestException('The hub is not up. Check it, or set it up again, before adding peers.');
    return hub;
  }

  // ---- Peers ----

  listPeers(filter: { active?: boolean } = {}) {
    const q: Record<string, unknown> = {};
    if (filter.active !== undefined) q.active = filter.active;
    return this.peers.find(q).sort({ active: -1, createdAt: -1 }).limit(200).lean().exec();
  }

  async findPeer(id: string) {
    if (!isValidObjectId(id)) return null;
    return this.peers.findById(id).lean().exec();
  }

  /**
   * Adds a device. The browser made its key pair and sends only the public
   * key; the private key never reaches Dev Pulse. Returns the config
   * without its private key, for the browser to complete.
   */
  async addDevice(input: { name: string; tunnel: string; publicKey: string }, actor: WgActor) {
    const name = input.name.trim();
    const nameError = peerNameError(name);
    if (nameError) throw new BadRequestException(nameError);
    const tunnel = (WG_TUNNELS as readonly string[]).includes(input.tunnel) ? (input.tunnel as WgTunnel) : null;
    if (!tunnel) throw new BadRequestException('Choose split or full tunnel');
    if (!isWgKey(input.publicKey)) throw new BadRequestException('The device key is not a WireGuard public key. Reload the page and try again.');
    const hub = await this.readyHub();
    if (tunnel === 'full' && !hub.forward) throw new BadRequestException('Full tunnel needs iptables on the hub. Use split tunnel.');
    const network = await this.getNetwork();

    const release = await this.ops.lock(hub.serverId.toString());
    let peerId: Types.ObjectId | null = null;
    try {
      const since = new Date(Date.now() - WG_IP_COOLDOWN_MS);
      const taken = await this.peers
        .find({ networkId: network._id, $or: [{ active: true }, { revokedAt: { $gt: since } }] }, { wgIp: 1, revokedAt: 1, active: 1 })
        .lean()
        .exec();
      const wgIp = allocatePeerIp(network.subnet, taken.map((p) => ({ wgIp: p.wgIp, revokedAt: p.active ? null : p.revokedAt })));
      if (!wgIp) throw new BadRequestException(`The network ${network.subnet} is full. Revoke unused devices first.`);
      try {
        const peer = await this.peers.create({
          networkId: network._id, kind: 'device', name, publicKey: input.publicKey, wgIp, tunnel,
          ownerId: actor.id && isValidObjectId(actor.id) ? new Types.ObjectId(actor.id) : null, ownerName: actor.name,
        });
        peerId = peer._id as Types.ObjectId;
      } catch (err: any) {
        if (err?.code === 11000) throw new BadRequestException('That key is already on the network. Reload the page to make a new one.');
        throw err;
      }
      try {
        await this.pushHubConfig(hub);
      } catch (err) {
        await this.peers.deleteOne({ _id: peerId }).exec();
        await this.audit.record(actor, { area: 'servers', action: 'private-network.device.add', outcome: 'failed', target: name, detail: (err as Error).message });
        throw new BadRequestException(`The hub could not be updated, so the device was not added: ${(err as Error).message}`);
      }
      await this.redis.getClient().del('devrelay:wg-stats');
      await this.audit.record(actor, { area: 'servers', action: 'private-network.device.add', outcome: 'ok', target: name, targetId: peerId.toString(), detail: `${wgIp}, ${tunnel} tunnel` });
      return {
        peerId: peerId.toString(),
        address: wgIp,
        config: clientConfigTemplate({ address: wgIp, subnet: network.subnet, hubPublicKey: hub.publicKey!, endpoint: hub.endpoint, listenPort: hub.listenPort, tunnel }),
      };
    } finally {
      await release().catch(() => undefined);
    }
  }

  /**
   * Takes a peer off the network: it is removed from the hub's config and
   * applied live, so its handshakes stop at once. The record stays, marked
   * revoked, and its address is not reused for a day.
   */
  async revokePeer(id: string, actor: WgActor): Promise<{ applied: boolean; error: string | null; name: string }> {
    const peer = await this.findPeer(id);
    if (!peer) throw new NotFoundException('Peer not found');
    if (!peer.active) return { applied: true, error: null, name: peer.name };
    // Never cut the path Dev Pulse manages a Server through
    if (peer.kind === 'server' && peer.serverId && (await this.servers.findById(peer.serverId))?.managePrivately) {
      throw new BadRequestException(`Dev Pulse reaches ${peer.name} over the private network. Switch it to its public address first.`);
    }
    if (peer.kind === 'platform') {
      const managed = (await this.servers.findAll()).filter((s) => s.managePrivately);
      if (managed.length) throw new BadRequestException(`Dev Pulse reaches ${managed.map((s) => s.name).join(', ')} over the private network. Switch them to their public address first.`);
    }
    const hub = await this.findHub();
    const release = hub ? await this.ops.lock(hub.serverId.toString()) : async () => undefined;
    try {
      // Revoked in the database first: whatever happens next, it is never written back to the hub
      await this.peers.updateOne({ _id: peer._id }, { $set: { active: false, revokedAt: new Date(), revokedBy: actor.name } }).exec();
      let error: string | null = null;
      if (hub) {
        try {
          await this.pushHubConfig(hub);
        } catch (err) {
          error = (err as Error).message;
          await this.hubs.updateOne({ _id: hub._id }, { $set: { lastError: `A revoked peer (${peer.name}) may still be on the hub: ${error} Set the hub up again.` } }).exec();
        }
      }
      await this.redis.getClient().del('devrelay:wg-stats');
      await this.audit.record(actor, {
        area: 'servers', action: 'private-network.peer.revoke', outcome: error ? 'failed' : 'ok', target: peer.name, targetId: peer._id.toString(),
        detail: error ? `Revoked in Dev Pulse; the hub was not updated: ${error}` : `${peer.wgIp} removed from the hub`,
      });
      return { applied: !error, error, name: peer.name };
    } finally {
      await release().catch(() => undefined);
    }
  }

  /**
   * Handshakes and traffic per peer, read from the hub and stored. Reused
   * for 20 seconds so several open pages don't each open an SSH command.
   */
  async peerStats(): Promise<{ at: string; error: string | null; peers: { id: string; online: boolean; lastHandshakeAt: string | null; rxBytes: number; txBytes: number; endpoint: string | null }[] }> {
    const cacheKey = 'devrelay:wg-stats';
    const cached = await this.redis.getClient().get(cacheKey);
    if (cached) return JSON.parse(cached);
    const hub = await this.findHub();
    let error: string | null = null;
    if (hub) {
      try {
        const server = await this.connectedServer(hub.serverId.toString());
        const r = await this.run(server, WG_DUMP_SCRIPT);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n')[0] || `exit ${r.code}`);
        const stats = parsePeerDump(r.stdout);
        await Promise.all(
          stats.map((s) =>
            this.peers
              .updateOne(
                { publicKey: s.publicKey, active: true },
                { $set: { lastHandshakeAt: s.latestHandshake, endpoint: s.endpoint, rxBytes: s.rxBytes, txBytes: s.txBytes } },
              )
              .exec(),
          ),
        );
      } catch (err) {
        error = (err as Error).message;
      }
    }
    const now = Date.now();
    const peers = (await this.peers.find({ active: true }).lean().exec()).map((p) => ({
      id: p._id.toString(),
      online: !!p.lastHandshakeAt && now - new Date(p.lastHandshakeAt).getTime() < WG_ONLINE_MS,
      lastHandshakeAt: p.lastHandshakeAt ? new Date(p.lastHandshakeAt).toISOString() : null,
      rxBytes: p.rxBytes,
      txBytes: p.txBytes,
      endpoint: p.endpoint,
    }));
    const result = { at: new Date().toISOString(), error, peers };
    await this.redis.getClient().set(cacheKey, JSON.stringify(result), 'EX', WG_STATS_CACHE_SECONDS);
    return result;
  }

  /** Reads the hub's state from its server and stores it. */
  async refresh(serverId: string) {
    const hub = await this.hubOnServer(serverId);
    if (!hub) throw new NotFoundException('This server is not the hub');
    const server = await this.connectedServer(serverId);
    let check = { at: new Date(), installed: false, up: false, enabled: false, error: null as string | null };
    let lastError: string | null = hub.lastError;
    try {
      const r = await this.run(server, WG_STATUS_SCRIPT);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n')[0] || `exit ${r.code}`);
      const s = parseStatus(r.stdout);
      check = { ...check, installed: s.installed, up: s.up, enabled: s.enabled };
      if (hub.publicKey && s.publicKey && isWgKey(s.publicKey) && s.publicKey !== hub.publicKey) {
        lastError = "The server's WireGuard key is not the one Dev Pulse set up. Turn the hub on again to re-read it.";
      } else if (s.up) {
        lastError = null;
      }
    } catch (err) {
      check.error = (err as Error).message;
    }
    const status = hub.status === 'enabling' || (hub.status === 'error' && !check.up) ? hub.status : check.up ? 'up' : 'down';
    await this.hubs.updateOne({ _id: hub._id }, { $set: { lastCheck: check, status, lastError } }).exec();
    return { ...check, status };
  }
}
