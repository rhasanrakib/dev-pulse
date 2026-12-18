import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type Redis from 'ioredis';
import { RedisService } from '../redis/redis.service';
import { ServersService } from '../servers/servers.service';
import { NginxService } from './nginx.service';
import { LineBuffer } from '../deployments/line-buffer';
import type { NginxOperation } from './interfaces/nginx-operation.interface';
import { OP_END } from '../../common/constants/nginx.constants';

const TTL_SECONDS = 24 * 60 * 60;
const OP_TIMEOUT_MS = 5 * 60_000;
const STALE_MS = OP_TIMEOUT_MS + 60_000;

/**
 * Certbot runs in the background, holding the Server's nginx lock. Its
 * output goes to a Redis stream that the operation page follows live; the
 * record and output expire after a day.
 */
@Injectable()
export class NginxOpsService {
  private readonly logger = new Logger(NginxOpsService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly servers: ServersService,
    private readonly nginx: NginxService,
  ) {}

  private metaKey(id: string) {
    return `devrelay:nginx-op:${id}`;
  }

  logKey(id: string) {
    return `devrelay:nginx-op-log:${id}`;
  }

  async get(id: string): Promise<NginxOperation | null> {
    if (!/^[a-f0-9]{16}$/.test(id)) return null;
    const raw = await this.redis.getClient().get(this.metaKey(id));
    if (!raw) return null;
    const op = JSON.parse(raw) as NginxOperation;
    // The process that ran it stopped before it finished
    if (op.status === 'running' && Date.now() - new Date(op.startedAt).getTime() > STALE_MS) {
      return { ...op, status: 'failed', finishedAt: op.startedAt };
    }
    return op;
  }

  private async put(op: NginxOperation) {
    await this.redis.getClient().set(this.metaKey(op.id), JSON.stringify(op), 'EX', TTL_SECONDS);
  }

  private async append(id: string, text: string) {
    const key = this.logKey(id);
    await this.redis.getClient().multi().xadd(key, 'MAXLEN', '~', 10_000, '*', 't', text).expire(key, TTL_SECONDS).exec();
  }

  /** The whole output so far. */
  async output(id: string): Promise<string> {
    const entries = (await this.redis.getClient().xrange(this.logKey(id), '-', '+')) as [string, string[]][];
    return entries.map(([, f]) => f[1] ?? '').filter((t) => t !== OP_END).join('');
  }

  reader(): Redis {
    return this.redis.getClient().duplicate({ maxRetriesPerRequest: 1, enableOfflineQueue: false });
  }

  async read(reader: Redis, id: string, lastId: string, blockMs: number): Promise<{ id: string; text: string }[]> {
    const res = (await reader.xread('COUNT', 500, 'BLOCK', blockMs, 'STREAMS', this.logKey(id), lastId)) as
      | [string, [string, string[]][]][]
      | null;
    if (!res) return [];
    return res[0][1].map(([entryId, fields]) => ({ id: entryId, text: fields[1] ?? '' }));
  }

  /**
   * Starts `command` on the Server and returns at once with the operation.
   * Throws if another nginx or certbot change holds the Server's lock.
   */
  async start(serverId: string, title: string, command: string, by: string): Promise<NginxOperation> {
    const server = await this.servers.getById(serverId);
    if (!server.hostKey) throw new BadRequestException('Connect this server first');
    const release = await this.nginx.lock(serverId);
    const op: NginxOperation = {
      id: randomBytes(8).toString('hex'),
      serverId,
      serverName: server.name,
      title,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      exitCode: null,
      by,
    };
    try {
      await this.put(op);
      await this.append(op.id, `$ ${title} on ${server.name}\n`);
    } catch (err) {
      await release().catch(() => undefined);
      throw err;
    }

    void (async () => {
      const pending: Promise<unknown>[] = [];
      const buffer = new LineBuffer((text) => pending.push(this.append(op.id, text).catch(() => undefined)));
      try {
        const r = await this.servers.exec(server, command, {
          timeoutMs: OP_TIMEOUT_MS,
          collect: false,
          onData: (chunk) => buffer.push(chunk),
        });
        buffer.flush();
        op.exitCode = r.code;
        op.status = r.code === 0 ? 'succeeded' : 'failed';
        if (r.timedOut) pending.push(this.append(op.id, '\n[devpulse] Timed out\n'));
        else if (r.code !== 0) pending.push(this.append(op.id, `\n[devpulse] certbot exited with ${r.code}\n`));
      } catch (err) {
        buffer.flush();
        op.status = 'failed';
        pending.push(this.append(op.id, `\n[devpulse] ${(err as Error).message}\n`));
      } finally {
        await release().catch(() => undefined);
      }
      await Promise.all(pending);
      // certbot changes nginx files and certificates: read them again
      await this.append(op.id, '\n[devpulse] Scanning nginx and certificates…\n').catch(() => undefined);
      const scan = await this.nginx.scan(serverId).catch((err: Error) => ({ error: err.message }));
      await this.append(op.id, scan.error ? `[devpulse] Scan failed: ${scan.error}\n` : '[devpulse] Scan done.\n').catch(() => undefined);
      op.finishedAt = new Date().toISOString();
      await this.put(op).catch((err) => this.logger.warn(`Could not save operation ${op.id}: ${(err as Error).message}`));
      await this.append(op.id, OP_END).catch(() => undefined);
    })();

    return op;
  }
}
