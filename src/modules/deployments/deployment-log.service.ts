import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type Redis from 'ioredis';
import { AppConfigService } from '../config/app-config.service';
import { RedisService } from '../redis/redis.service';
import { Deployment, DeploymentDocument } from './schemas/deployment.schema';
import { CappedLog } from './capped-log';
import type { OpenLog } from './interfaces/deployment-log.interface';
import { END_MARKER } from '../../common/constants/deployments.constants';

const STREAM_TTL_SECONDS = 24 * 60 * 60;
const STREAM_MAX_ENTRIES = 50_000;
const FLUSH_MS = 1000;

/**
 * A Deployment's log. Lines (already masked by the caller) go to a Redis
 * stream, which live viewers in any process follow, and to the Deployment
 * document, capped in size and flushed every second.
 */
@Injectable()
export class DeploymentLogService {
  private readonly logger = new Logger(DeploymentLogService.name);
  private readonly open = new Map<string, OpenLog>();

  constructor(
    @InjectModel(Deployment.name) private readonly deployments: Model<DeploymentDocument>,
    private readonly redis: RedisService,
    private readonly config: AppConfigService,
  ) {}

  streamKey(id: string) {
    return `devrelay:deploy-log:${id}`;
  }

  /** Starts a fresh log (a redeploy of the same id never happens). */
  async begin(id: string) {
    await this.redis.getClient().del(this.streamKey(id));
    const entry: OpenLog = {
      capped: new CappedLog(this.config.deployLogMaxBytes),
      pending: [],
      timer: setInterval(() => void this.flushRedis(id), FLUSH_MS),
    };
    entry.timer.unref();
    this.open.set(id, entry);
  }

  /** Appends text (one or more lines, or a partial line). */
  write(id: string, text: string) {
    const entry = this.open.get(id);
    if (!entry || !text) return;
    entry.capped.append(text);
    entry.pending.push(text);
  }

  line(id: string, text: string) {
    this.write(id, text.endsWith('\n') ? text : `${text}\n`);
  }

  private async flushRedis(id: string) {
    const entry = this.open.get(id);
    if (!entry || entry.pending.length === 0) return;
    const chunk = entry.pending.join('');
    entry.pending = [];
    try {
      const key = this.streamKey(id);
      await this.redis
        .getClient()
        .multi()
        .xadd(key, 'MAXLEN', '~', STREAM_MAX_ENTRIES, '*', 't', chunk)
        .expire(key, STREAM_TTL_SECONDS)
        .exec();
      await this.deployments
        .updateOne({ _id: id }, { $set: { log: entry.capped.toString(), logTruncated: entry.capped.truncated } })
        .exec();
    } catch (err) {
      this.logger.warn(`Could not write the log of deployment ${id}: ${(err as Error).message}`);
    }
  }

  /** Flushes everything and tells live viewers the log is complete. */
  async end(id: string) {
    const entry = this.open.get(id);
    if (!entry) return;
    clearInterval(entry.timer);
    await this.flushRedis(id);
    this.open.delete(id);
    await this.deployments
      .updateOne({ _id: id }, { $set: { log: entry.capped.toString(), logTruncated: entry.capped.truncated } })
      .exec();
    await this.redis
      .getClient()
      .xadd(this.streamKey(id), 'MAXLEN', '~', STREAM_MAX_ENTRIES, '*', 't', END_MARKER)
      .catch(() => undefined);
  }

  /** A separate connection for blocking reads, so XREAD BLOCK never stalls other commands. */
  reader(): Redis {
    return this.redis.getClient().duplicate({ maxRetriesPerRequest: 1, enableOfflineQueue: false });
  }

  /** Reads entries after `lastId`, waiting up to `blockMs` for new ones. */
  async read(reader: Redis, id: string, lastId: string, blockMs: number): Promise<{ id: string; text: string }[]> {
    const res = (await reader.xread('COUNT', 500, 'BLOCK', blockMs, 'STREAMS', this.streamKey(id), lastId)) as
      | [string, [string, string[]][]][]
      | null;
    if (!res) return [];
    return res[0][1].map(([entryId, fields]) => ({ id: entryId, text: fields[1] ?? '' }));
  }
}
