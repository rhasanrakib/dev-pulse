import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type Redis from 'ioredis';
import { RedisService } from '../redis/redis.service';
import { LineBuffer } from '../deployments/line-buffer';
import { maskWgKeys } from '../../common/methods/wireguard-config';
import { OP_END } from '../../common/constants/nginx.constants';
import type { WgOperation, WgOpLog } from './interfaces/wireguard.interface';

const TTL_SECONDS = 24 * 60 * 60;
const OP_TIMEOUT_MS = 10 * 60_000;
const STALE_MS = OP_TIMEOUT_MS + 60_000;
const LOCK_MS = OP_TIMEOUT_MS + 60_000;

/**
 * WireGuard changes run in the background under the Server's WireGuard lock.
 * Their output goes to a Redis stream the operation page follows live, with
 * anything shaped like a WireGuard key hidden (safety rule 4).
 */
@Injectable()
export class WireguardOpsService {
  private readonly logger = new Logger(WireguardOpsService.name);

  constructor(private readonly redis: RedisService) {}

  private metaKey(id: string) {
    return `devrelay:wg-op:${id}`;
  }

  logKey(id: string) {
    return `devrelay:wg-op-log:${id}`;
  }

  private lockKey(serverId: string) {
    return `devrelay:wg-lock:${serverId}`;
  }

  /** Takes the Server's WireGuard lock, or throws if another change is running. */
  async lock(serverId: string): Promise<() => Promise<void>> {
    const token = randomBytes(8).toString('hex');
    const ok = await this.redis.getClient().set(this.lockKey(serverId), token, 'PX', LOCK_MS, 'NX');
    if (ok !== 'OK') throw new ConflictException('Another private network change is running on this server. Try again when it finishes.');
    return async () => {
      const key = this.lockKey(serverId);
      if ((await this.redis.getClient().get(key)) === token) await this.redis.getClient().del(key);
    };
  }

  async get(id: string): Promise<WgOperation | null> {
    if (!/^[a-f0-9]{16}$/.test(id)) return null;
    const raw = await this.redis.getClient().get(this.metaKey(id));
    if (!raw) return null;
    const op = JSON.parse(raw) as WgOperation;
    if (op.status === 'running' && Date.now() - new Date(op.startedAt).getTime() > STALE_MS) {
      return { ...op, status: 'failed', finishedAt: op.startedAt };
    }
    return op;
  }

  private async put(op: WgOperation) {
    await this.redis.getClient().set(this.metaKey(op.id), JSON.stringify(op), 'EX', TTL_SECONDS);
  }

  private async append(id: string, text: string) {
    const key = this.logKey(id);
    await this.redis.getClient().multi().xadd(key, 'MAXLEN', '~', 10_000, '*', 't', text).expire(key, TTL_SECONDS).exec();
  }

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
   * Takes the Server's lock, then runs `work` in the background and returns
   * the operation at once. `work` throws to fail the operation; the lock is
   * released when it ends either way.
   */
  async start(
    input: { serverId: string; serverName: string; title: string; by: string; back: string },
    work: (log: WgOpLog) => Promise<void>,
  ): Promise<WgOperation> {
    const release = await this.lock(input.serverId);
    const op: WgOperation = {
      id: randomBytes(8).toString('hex'),
      ...input,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    try {
      await this.put(op);
      await this.append(op.id, `$ ${op.title} on ${op.serverName}\n`);
    } catch (err) {
      await release().catch(() => undefined);
      throw err;
    }

    void (async () => {
      const pending: Promise<unknown>[] = [];
      const log: WgOpLog = (text, allow = []) => {
        pending.push(this.append(op.id, maskWgKeys(text, allow)).catch(() => undefined));
      };
      try {
        await work(log);
        op.status = 'succeeded';
      } catch (err) {
        op.status = 'failed';
        log(`\n[devpulse] ${(err as Error).message}\n`);
      } finally {
        await release().catch(() => undefined);
      }
      await Promise.all(pending);
      op.finishedAt = new Date().toISOString();
      await this.put(op).catch((err) => this.logger.warn(`Could not save operation ${op.id}: ${(err as Error).message}`));
      await this.append(op.id, OP_END).catch(() => undefined);
    })();

    return op;
  }

  /** A line splitter for streamed command output that writes through `log`. */
  lines(log: WgOpLog, allow: () => string[] = () => []) {
    return new LineBuffer((text) => log(text, allow()));
  }
}
