import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { RedisService } from '../redis/redis.service';
import { ServersService } from '../servers/servers.service';
import { AuditService } from '../audit/audit.service';
import { WireguardService } from './wireguard.service';
import { WireguardOpsService } from './wireguard-ops.service';
import { WireguardFirewall, WireguardFirewallDocument } from './schemas/wireguard-firewall.schema';
import { WireguardPeer, WireguardPeerDocument } from './schemas/wireguard-peer.schema';
import { cmd, sudo } from '../../common/methods/shell-quote';
import { firewallRules, parseFirewallScan, planFirewall, protectedPort } from '../../common/methods/wireguard-firewall';
import { scriptError } from '../../common/methods/wireguard-config';
import {
  WG_EXPOSURES,
  WG_FW_APPLY_SCRIPT,
  WG_FW_CONFIRM_SCRIPT,
  WG_FW_REVERT_NOW_SCRIPT,
  WG_FW_REVERT_SECONDS,
  WG_FW_SCAN_SCRIPT,
  WG_LOCKDOWN_DEVICE_MS,
} from '../../common/constants/wireguard.constants';
import type { WgExposure, WgFwPlan, WgFwScan, WgFwWanted } from '../../common/interfaces/wireguard.interface';
import type { WgActor, WgOperation, WgOpLog } from './interfaces/wireguard.interface';

type ServerDoc = NonNullable<Awaited<ReturnType<ServersService['findById']>>>;

interface FwPlanRecord {
  id: string;
  serverId: string;
  wanted: WgFwWanted[];
  sshLockdown: boolean;
  plan: WgFwPlan;
  rules: string[];
  hash: string;
  by: string;
  createdAt: string;
}

const PLAN_TTL_SECONDS = 15 * 60;
const TIMEOUT_MS = 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A Server's firewall (ADR 0013): who may reach each port, applied in Dev
 * Pulse's own iptables chains with an automatic undo that only a working
 * new connection cancels (safety rule 1).
 */
@Injectable()
export class WireguardFirewallService {
  constructor(
    @InjectModel(WireguardFirewall.name) private readonly firewalls: Model<WireguardFirewallDocument>,
    @InjectModel(WireguardPeer.name) private readonly peers: Model<WireguardPeerDocument>,
    private readonly redis: RedisService,
    private readonly servers: ServersService,
    private readonly wg: WireguardService,
    private readonly ops: WireguardOpsService,
    private readonly audit: AuditService,
  ) {}

  private run(server: ServerDoc, script: string, args: (string | number)[] = [], stdin?: string) {
    return this.servers.exec(server, cmd([...sudo(server.useSudo), 'sh', '-c', script, 'sh', ...args]), { timeoutMs: TIMEOUT_MS, stdin });
  }

  private async connected(serverId: string): Promise<ServerDoc> {
    const server = await this.servers.getById(serverId);
    if (!server.hostKey) throw new BadRequestException('Connect this server first.');
    return server;
  }

  async scan(server: ServerDoc): Promise<WgFwScan> {
    const r = await this.run(server, WG_FW_SCAN_SCRIPT);
    if (r.code !== 0) throw new BadRequestException(`Could not read the server's ports: ${(r.stderr || r.stdout).trim().split('\n')[0] || `exit ${r.code}`}`);
    return parseFirewallScan(r.stdout);
  }

  /** The Server's address on the private network, if it is on it. */
  private async wgIpOf(serverId: string): Promise<string | null> {
    const hub = await this.wg.hubOnServer(serverId);
    if (hub) return hub.wgIp;
    return (await this.wg.serverPeer(serverId))?.wgIp ?? null;
  }

  /** Why "SSH only via the private network" can't be turned on now, or null (safety rule 2). */
  async lockdownBlocker(server: ServerDoc): Promise<string | null> {
    if (!(await this.wgIpOf(server._id.toString()))) return 'Put this server on the private network first.';
    if (!server.managePrivately) return 'Dev Pulse still reaches this server at its public address. Switch it to the private network first, so Dev Pulse keeps access when SSH is limited.';
    if (!(await this.wg.platform()).fresh) return "Dev Pulse's WireGuard sidecar had no handshake in the last 3 minutes, so Dev Pulse may not reach the server over the private network.";
    await this.wg.peerStats();
    const since = new Date(Date.now() - WG_LOCKDOWN_DEVICE_MS);
    if (!(await this.peers.exists({ kind: 'device', active: true, lastHandshakeAt: { $gt: since } }))) {
      return 'No device had a handshake in the last 5 minutes. Connect a device to the private network first, so a person can still sign in.';
    }
    return null;
  }

  async findFirewall(serverId: string) {
    return this.firewalls.findOne({ serverId: new Types.ObjectId(serverId) }).lean().exec();
  }

  /** Everything the firewall page shows. */
  async page(serverId: string) {
    const server = await this.connected(serverId);
    const [fw, wgIp] = await Promise.all([this.findFirewall(serverId), this.wgIpOf(serverId)]);
    let scan: WgFwScan | null = null;
    let error: string | null = null;
    try {
      scan = await this.scan(server);
    } catch (err) {
      error = (err as Error).message;
    }
    const hub = await this.wg.findHub();
    const wgPort = hub?.listenPort ?? 51820;
    const exposureOf = (proto: string, port: number): WgExposure => fw?.ports.find((p) => p.proto === proto && p.port === port)?.exposure ?? 'public';
    const ports = (scan?.ports ?? []).map((p) => ({ ...p, exposure: exposureOf(p.proto, p.port), locked: protectedPort(p, wgPort, server.port) }));
    return { server, fw, wgIp, scan, error, ports, wgPort, lockdownBlocker: fw?.sshLockdown ? null : await this.lockdownBlocker(server) };
  }

  /** What the form asks for: every port it lists, with its exposure. */
  static wantedFrom(body: Record<string, unknown>): WgFwWanted[] {
    const out: WgFwWanted[] = [];
    for (const [k, v] of Object.entries(body)) {
      const m = /^exp:(tcp|udp):(\d{1,5})$/.exec(k);
      if (!m || typeof v !== 'string' || !(WG_EXPOSURES as readonly string[]).includes(v)) continue;
      out.push({ proto: m[1] as 'tcp' | 'udp', port: Number(m[2]), exposure: v as WgExposure });
    }
    return out;
  }

  private async compute(server: ServerDoc, wanted: WgFwWanted[], sshLockdown: boolean) {
    const serverId = server._id.toString();
    const [scan, fw, wgIp, hub] = await Promise.all([this.scan(server), this.findFirewall(serverId), this.wgIpOf(serverId), this.wg.findHub()]);
    if (!wgIp && wanted.some((w) => w.exposure === 'private')) throw new BadRequestException('Put this server on the private network before making ports private.');
    const current = fw?.ports ?? [];
    // Ports the form did not list keep what they had
    const merged = [...wanted, ...current.filter((c) => !wanted.some((w) => w.proto === c.proto && w.port === c.port))];
    const wgPort = hub?.listenPort ?? 51820;
    const currentLockdown = !!fw?.sshLockdown;
    const blockedBecause = sshLockdown && !currentLockdown ? await this.lockdownBlocker(server) : null;
    const plan = planFirewall({
      scan, current, wanted: merged, host: server.host, wgIp: wgIp ?? '(not on the network)', wgPort, sshPort: server.port,
      sshLockdown: { current: currentLockdown, wanted: sshLockdown, blockedBecause },
    });
    const keep = merged.filter((w) => w.exposure !== 'public');
    const rules = plan.ok ? firewallRules({ wanted: keep, ports: scan.ports, wgPort, sshPort: server.port, sshLockdown }) : [];
    const hash = createHash('sha256').update(JSON.stringify({ plan, rules, ports: scan.ports })).digest('hex');
    return { plan, rules, hash, merged };
  }

  async preview(serverId: string, wanted: WgFwWanted[], sshLockdown: boolean, actor: WgActor): Promise<FwPlanRecord> {
    const server = await this.connected(serverId);
    const { plan, rules, hash, merged } = await this.compute(server, wanted, sshLockdown);
    // Every port the change covers, public ones included, so applying it recomputes the same plan
    const record: FwPlanRecord = { id: randomBytes(12).toString('hex'), serverId, wanted: merged, sshLockdown, plan, rules, hash, by: actor.name, createdAt: new Date().toISOString() };
    await this.redis.getClient().set(`devrelay:wg-fwplan:${record.id}`, JSON.stringify(record), 'EX', PLAN_TTL_SECONDS);
    return record;
  }

  async getPlan(id: string): Promise<FwPlanRecord | null> {
    if (!/^[a-f0-9]{24}$/.test(id)) return null;
    const raw = await this.redis.getClient().get(`devrelay:wg-fwplan:${id}`);
    return raw ? (JSON.parse(raw) as FwPlanRecord) : null;
  }

  async apply(planId: string, actor: WgActor): Promise<WgOperation> {
    const record = await this.getPlan(planId);
    if (!record) throw new BadRequestException('That preview expired (previews are kept 15 minutes). Preview again.');
    if (!record.plan.ok) throw new BadRequestException('Fix the problems in the preview first.');
    const server = await this.connected(record.serverId);
    await this.redis.getClient().del(`devrelay:wg-fwplan:${planId}`);
    return this.ops.start(
      { serverId: record.serverId, serverName: server.name, title: 'Change the firewall', by: actor.name, back: `/private-network/firewall/${record.serverId}` },
      (log) => this.applyWork(server, record, actor, log),
    );
  }

  private async applyWork(server: ServerDoc, record: FwPlanRecord, actor: WgActor, log: WgOpLog) {
    const serverId = server._id.toString();
    const result = async (ok: boolean, reverted: boolean, message: string) => {
      await this.firewalls.updateOne({ serverId: server._id }, { $set: { lastResult: { at: new Date(), ok, reverted, message } }, $setOnInsert: { serverId: server._id } }, { upsert: true }).exec();
      await this.audit.record(actor, { area: 'servers', action: 'private-network.firewall.apply', outcome: ok ? 'ok' : 'failed', target: server.name, targetId: serverId, detail: message });
    };
    const fail = async (message: string, reverted = false): Promise<never> => {
      await result(false, reverted, message);
      throw new Error(message);
    };

    log('[devpulse] Checking the server again…\n');
    const again = await this.compute(server, record.wanted, record.sshLockdown);
    if (again.hash !== record.hash) return fail('The ports or the network changed since the preview, so nothing was changed. Preview again.');

    // Safety rule 1: Dev Pulse must reach the server before anything changes
    log('[devpulse] Testing that Dev Pulse can connect now…\n');
    const before = await this.servers.probe(server);
    if (!before.ok) return fail(`Dev Pulse cannot open a new connection to the server even before the change (${before.error}), so nothing was changed.`);

    const token = randomBytes(6).toString('hex');
    log(`[devpulse] Applying, with an automatic undo in ${WG_FW_REVERT_SECONDS} seconds…\n`);
    const r = await this.run(server, WG_FW_APPLY_SCRIPT, [token, WG_FW_REVERT_SECONDS], record.rules.join('\n') + '\n');
    log(r.stdout + (r.stderr ? `\n${r.stderr}` : ''));
    if (r.code !== 0) return fail(scriptError(`${r.stdout}\n${r.stderr}`) ?? `The firewall script exited with ${r.code}`);

    await sleep(1500);
    log('[devpulse] Testing a new connection with the new rules…\n');
    const after = await this.servers.probe(server);
    if (!after.ok) {
      log(`[devpulse] The new connection failed (${after.error}). Undoing now…\n`);
      const undo = await this.run(server, WG_FW_REVERT_NOW_SCRIPT, [token]).catch(() => null);
      const undone = !!undo && undo.code === 0;
      return fail(undone
        ? `Dev Pulse could not open a new connection with the new rules (${after.error}), so the previous rules were restored.`
        : `Dev Pulse could not open a new connection with the new rules (${after.error}). The server restores the previous rules by itself within ${WG_FW_REVERT_SECONDS} seconds.`, true);
    }

    const confirm = await this.run(server, WG_FW_CONFIRM_SCRIPT, [token]).catch((err: Error) => ({ code: 1, stdout: `DEVPULSE_ERROR ${err.message}`, stderr: '' }));
    if (confirm.code !== 0) {
      return fail(`The rules worked but could not be kept (${scriptError(`${confirm.stdout}\n${confirm.stderr}`) ?? `exit ${confirm.code}`}); the server restores the previous rules within ${WG_FW_REVERT_SECONDS} seconds.`, true);
    }
    await this.firewalls
      .updateOne(
        { serverId: server._id },
        { $set: { ports: record.wanted.filter((w) => w.exposure !== 'public'), sshLockdown: record.sshLockdown, appliedAt: new Date(), appliedBy: actor.name }, $setOnInsert: { serverId: server._id } },
        { upsert: true },
      )
      .exec();
    log('\n[devpulse] A new connection worked, so the change is kept and loads again at boot.\n');
    await result(true, false, record.plan.steps.join(' ').slice(0, 480));
  }
}
