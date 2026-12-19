import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { AuditEvent, AuditEventDocument } from './schemas/audit-event.schema';
import type { AuditActor, AuditEntry } from './interfaces/audit.interface';
import { maskWgKeys } from '../../common/methods/wireguard-config';

const MAX_DETAIL = 500;
const oid = (id?: string | null) => (id && isValidObjectId(id) ? new Types.ObjectId(id) : null);

/** The audit log (ADR 0012). Recording never fails the change it records. */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(@InjectModel(AuditEvent.name) private readonly model: Model<AuditEventDocument>) {}

  async record(actor: AuditActor, entry: AuditEntry): Promise<void> {
    try {
      await this.model.create({
        area: entry.area,
        action: entry.action,
        outcome: entry.outcome,
        actor: actor.name,
        actorId: oid(actor.id),
        target: entry.target,
        targetId: oid(entry.targetId),
        // A key-shaped value never belongs here; hide one if it slips in
        detail: maskWgKeys(entry.detail ?? '').slice(0, MAX_DETAIL),
      });
    } catch (err) {
      this.logger.warn(`Could not record ${entry.action} on ${entry.target}: ${(err as Error).message}`);
    }
  }

  recent(filter: { area?: string; actionPrefix?: string; targetId?: string } = {}, limit = 50) {
    const q: Record<string, unknown> = {};
    if (filter.area) q.area = filter.area;
    if (filter.actionPrefix) q.action = { $regex: `^${filter.actionPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` };
    if (filter.targetId) q.targetId = oid(filter.targetId);
    return this.model.find(q).sort({ at: -1 }).limit(limit).lean().exec();
  }
}
