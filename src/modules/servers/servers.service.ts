import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { randomBytes } from 'node:crypto';
import type { Connection } from 'mongoose';
import { SshService } from '../ssh/ssh.service';
import { SshKeysService } from '../ssh/ssh-keys.service';
import { cmd, sudo } from '../../common/methods/shell-quote';
import { isAbsoluteDir, isHostname, isPort, isUnixUser } from '../../common/methods/deploy-validators';
import { Server, ServerDocument, type NginxScanInfo, type ServerCheckItem } from './schemas/server.schema';
import { SERVER_ROLES } from '../../common/constants/servers.constants';
import type { ServerRole } from './interfaces/server.interface';
import type { ExecOptions, ExecResult, SshTarget } from '../ssh/interfaces/ssh.interface';
import type { ServerInput } from './interfaces/server-input.interface';
import { deployDirCommand, deployDirFix } from '../../common/methods/deploy-dir';

type ServerLike = Pick<Server, 'host' | 'port' | 'username' | 'sshKeyId' | 'hostKey' | 'useSudo'> &
  Partial<Pick<Server, 'managePrivately' | 'privateHost'>> & { _id: Types.ObjectId };

const CHECK_TIMEOUT_MS = 20_000;

@Injectable()
export class ServersService {
  constructor(
    @InjectModel(Server.name) private readonly model: Model<ServerDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly ssh: SshService,
    private readonly keys: SshKeysService,
  ) {}

  findAll() {
    return this.model.find().sort({ name: 1 }).lean().exec();
  }

  findByRole(role: ServerRole) {
    return this.model.find({ roles: role }).sort({ name: 1 }).lean().exec();
  }

  async findById(id: string | Types.ObjectId) {
    if (!isValidObjectId(id)) return null;
    return this.model.findById(id).lean().exec();
  }

  async getById(id: string | Types.ObjectId) {
    const server = await this.findById(id);
    if (!server) throw new NotFoundException('Server not found');
    return server;
  }

  async create(input: ServerInput) {
    const data = await this.validate(input);
    try {
      return await this.model.create(data);
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException(`A Server named "${data.name}" already exists`);
      throw err;
    }
  }

  async update(id: string, input: ServerInput) {
    const current = await this.getById(id);
    const data = await this.validate(input);
    const moved =
      data.host !== current.host || data.port !== current.port || data.sshKeyId.toString() !== current.sshKeyId.toString();
    try {
      await this.model
        .updateOne(
          { _id: id },
          // A different address or key is a different trust decision: unpin
          moved ? { $set: { ...data, hostKey: null, pendingHostKey: null, lastCheck: null } } : { $set: data },
        )
        .exec();
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException(`A Server named "${data.name}" already exists`);
      throw err;
    }
    return { unpinned: moved && !!current.hostKey };
  }

  private async validate(input: ServerInput) {
    const name = (input.name || '').trim();
    if (!name || name.length > 64) throw new BadRequestException('Name is required (at most 64 characters)');
    const host = (input.host || '').trim().toLowerCase();
    if (!isHostname(host)) throw new BadRequestException('Host must be a hostname or IPv4 address');
    const port = Number(input.port || 22);
    if (!isPort(port)) throw new BadRequestException('Port must be between 1 and 65535');
    const username = (input.username || '').trim();
    if (!isUnixUser(username)) throw new BadRequestException('User must be a Unix user name such as root or deploy');
    if (!isValidObjectId(input.sshKeyId) || !(await this.keys.findById(input.sshKeyId))) {
      throw new BadRequestException('Choose an SSH key');
    }
    const roles = [...new Set(input.roles)].filter((r): r is ServerRole => (SERVER_ROLES as readonly string[]).includes(r));
    if (roles.length === 0) throw new BadRequestException('Pick at least one role: build or run');
    const deployRoot = (input.deployRoot || '/opt/devpulse').trim().replace(/\/+$/, '');
    if (!isAbsoluteDir(deployRoot)) throw new BadRequestException('Deploy directory must be an absolute path such as /opt/devpulse');
    return {
      name,
      host,
      port,
      username,
      sshKeyId: new Types.ObjectId(input.sshKeyId),
      useSudo: username === 'root' ? false : !!input.useSudo,
      roles,
      deployRoot,
    };
  }

  /** Projects whose app is deployed to or built on this Server. */
  async usage(id: string) {
    const oid = new Types.ObjectId(id);
    return this.connection
      .collection('projects')
      .find({ $or: [{ 'app.build.serverId': oid }, { 'app.runServerIds': oid }] }, { projection: { name: 1 } })
      .sort({ name: 1 })
      .toArray();
  }

  /** The private network hub on this Server, if it is the hub (ADR 0011). */
  async privateNetworkHub(id: string) {
    if (!isValidObjectId(id)) return null;
    return this.connection.collection('wireguard_hubs').findOne({ serverId: new Types.ObjectId(id) });
  }

  /** The Server's peer record on the private network, if it joined as a peer. */
  async privateNetworkPeer(id: string) {
    if (!isValidObjectId(id)) return null;
    return this.connection.collection('wireguard_peers').findOne({ serverId: new Types.ObjectId(id), active: true });
  }

  /** Whether the network has a hub at all. */
  async privateNetworkHasHub() {
    return !!(await this.connection.collection('wireguard_hubs').findOne({}, { projection: { _id: 1 } }));
  }

  async delete(id: string) {
    await this.getById(id);
    const used = await this.usage(id);
    if (used.length) {
      throw new ConflictException(`Still used by ${used.map((s) => s.name).join(', ')}. Move those Projects' deployments first.`);
    }
    if (await this.privateNetworkHub(id)) {
      throw new ConflictException('This server is the private network hub. Devices and servers on the network connect through it, so it cannot be removed.');
    }
    if (await this.connection.collection('wireguard_peers').findOne({ serverId: new Types.ObjectId(id), active: true })) {
      throw new ConflictException('This server is on the private network. Take it off the network first (Private network panel on this page).');
    }
    const oid = new Types.ObjectId(id);
    await Promise.all([
      this.model.deleteOne({ _id: oid }).exec(),
      this.connection.collection('nginx_sites').deleteMany({ serverId: oid }),
      this.connection.collection('certificates').deleteMany({ serverId: oid }),
      this.connection.collection('wireguard_firewalls').deleteMany({ serverId: oid }),
    ]);
  }

  /** Reads the host key and keeps it pending until the admin confirms it. */
  async fetchHostKey(id: string) {
    const server = await this.getById(id);
    const info = await this.ssh.probeHostKey(server.host, server.port).catch((err: Error) => {
      throw new BadRequestException(err.message);
    });
    await this.model.updateOne({ _id: id }, { $set: { pendingHostKey: info } }).exec();
    return info;
  }

  /** Pins the pending host key; `fingerprint` must match what the admin saw. */
  async confirmHostKey(id: string, fingerprint: string) {
    const server = await this.getById(id);
    if (!server.pendingHostKey || server.pendingHostKey.fingerprint !== fingerprint) {
      throw new BadRequestException('The host key changed while you were confirming it. Fetch it again.');
    }
    await this.model
      .updateOne({ _id: id }, { $set: { hostKey: server.pendingHostKey, pendingHostKey: null } })
      .exec();
  }

  /** Connection details for SshService; the host key must be pinned. */
  async target(server: ServerLike): Promise<SshTarget> {
    if (!server.hostKey) throw new BadRequestException('Confirm the Server\'s host key before connecting');
    const host = server.managePrivately && server.privateHost ? server.privateHost : server.host;
    return {
      id: server._id.toString(),
      host,
      port: server.port,
      username: server.username,
      privateKey: await this.keys.privateKey(server.sshKeyId),
      hostKeySha256: server.hostKey.fingerprint,
      version: [host, server.port, server.username, server.sshKeyId.toString(), server.hostKey.fingerprint].join('|'),
      useSudo: server.useSudo,
    };
  }

  /**
   * Checks Dev Pulse can sign in at `host` (default: how it reaches the
   * Server now) on a new connection of its own, never a pooled one, so the
   * answer reflects the network as it is right now. Same pinned host key.
   */
  async probe(server: ServerLike, host?: string, timeoutMs = 15_000): Promise<{ ok: boolean; error: string | null }> {
    try {
      const base = await this.target(server);
      const target = { ...base, host: host ?? base.host, id: `${base.id}#probe-${randomBytes(6).toString('hex')}` };
      target.version = `${target.host}|${base.version}`;
      // A dead address can stall the TCP connect itself: bound the whole test
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
      const r = await Promise.race([this.ssh.exec(target, 'true', { timeoutMs }).catch((err: Error) => err), deadline]).finally(() => clearTimeout(timer));
      if (r === null) return { ok: false, error: `No answer within ${Math.round(timeoutMs / 1000)} seconds` };
      if (r instanceof Error) return { ok: false, error: r.message };
      if (r.code === 0) return { ok: true, error: null };
      return { ok: false, error: r.timedOut ? 'Timed out' : (r.stderr || r.stdout).trim().split('\n')[0] || `exit ${r.code}` };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  /** Switches how Dev Pulse reaches the Server. The caller has tested the new path with probe(). */
  async setManagementPath(id: string | Types.ObjectId, privateHost: string | null) {
    await this.model.updateOne({ _id: id }, { $set: privateHost ? { managePrivately: true, privateHost } : { managePrivately: false } }).exec();
  }

  /** Runs one command on a Server. */
  async exec(server: ServerLike, command: string, opts?: ExecOptions): Promise<ExecResult> {
    return this.ssh.exec(await this.target(server), command, opts);
  }

  /** Only Servers whose host key is pinned, so Dev Pulse can connect. */
  findConnected() {
    return this.model.find({ hostKey: { $ne: null } }).sort({ name: 1 }).lean().exec();
  }

  async setNginxScan(id: string | Types.ObjectId, info: NginxScanInfo) {
    await this.model.updateOne({ _id: id }, { $set: { nginxScan: info } }).exec();
  }

  /** Checks the tools each role needs, and stores the result. */
  async check(id: string) {
    const server = await this.getById(id);
    const priv = sudo(server.useSudo);
    const needsBuild = server.roles.includes('build');
    const needsRun = server.roles.includes('run');
    let items: ServerCheckItem[] = [];
    let os: string | null = null;
    let error: string | null = null;

    try {
      const target = await this.target(server);
      const run = (c: string) => this.ssh.exec(target, c, { timeoutMs: CHECK_TIMEOUT_MS });
      const first = (r: ExecResult) => (r.stdout || r.stderr).trim().split('\n')[0]?.slice(0, 120) ?? '';
      const osResult = await run('uname -sm; (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME")');
      os = osResult.stdout.trim().split('\n').reverse().join(' · ') || null;

      const checks: { key: string; label: string; command: string; needed: boolean; parse?: (r: ExecResult) => string }[] = [
        ...(server.useSudo ? [{ key: 'sudo', label: 'Passwordless sudo', command: 'sudo -n true', needed: true, parse: () => 'Allowed' }] : []),
        { key: 'docker', label: 'Docker', command: cmd([...priv, 'docker', 'version', '--format', '{{.Server.Version}}']), needed: true },
        { key: 'compose', label: 'Docker Compose', command: cmd([...priv, 'docker', 'compose', 'version', '--short']), needed: needsRun },
        { key: 'git', label: 'git', command: cmd(['git', '--version']), needed: needsBuild },
        ...(needsRun
          ? [{ key: 'deployRoot', label: 'Deploy directory', command: deployDirCommand(server.deployRoot, server.useSudo), needed: true, parse: () => `Writable: ${server.deployRoot}` }]
          : []),
        { key: 'nginx', label: 'nginx', command: cmd([...priv, 'nginx', '-v']), needed: false },
        { key: 'certbot', label: 'certbot', command: cmd([...priv, 'certbot', '--version']), needed: false },
      ];
      const results = await Promise.all(checks.map((c) => run(c.command)));
      items = checks.map((c, i) => {
        const r = results[i];
        const ok = r.code === 0;
        return {
          key: c.key,
          label: c.label,
          ok,
          optional: !c.needed,
          detail: ok
            ? (c.parse ? c.parse(r) : first(r))
            : c.key === 'deployRoot' && !r.timedOut
              ? deployDirFix(server.username, server.deployRoot, server.useSudo, true)
              : hint(c.key, r, server.useSudo),
        };
      });
    } catch (err) {
      error = (err as Error).message;
    }

    const lastCheck = {
      at: new Date(),
      ok: !error && items.every((i) => i.ok || i.optional),
      error,
      os,
      items,
    };
    await this.model.updateOne({ _id: id }, { $set: { lastCheck } }).exec();
    return lastCheck;
  }
}

function hint(key: string, r: ExecResult, useSudo: boolean): string {
  const out = `${r.stderr}\n${r.stdout}`;
  if (r.timedOut) return 'Timed out';
  if (/a password is required|a terminal is required/i.test(out)) return 'sudo asks for a password: allow NOPASSWD for this user';
  if (/command not found|not found|No such file/i.test(out) || r.code === 127) {
    return (
      {
        docker: 'Not installed: see docs.docker.com/engine/install',
        compose: 'Not installed: install the docker-compose-plugin package',
        git: 'Not installed: apt install git',
        nginx: 'Not installed (only needed to manage nginx here)',
        certbot: 'Not installed (only needed for certificates)',
      } as Record<string, string>
    )[key] ?? 'Not installed';
  }
  if (key === 'docker' && /permission denied/i.test(out)) {
    return useSudo ? 'Permission denied' : 'Permission denied: add the user to the docker group, or turn on sudo';
  }
  return out.trim().split('\n')[0]?.slice(0, 160) || `Exited with ${r.code}`;
}
