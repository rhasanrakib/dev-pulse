import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, QueryFilter, Types } from 'mongoose';
import { AppConfigService } from '../config/app-config.service';
import { IntegrationsService } from '../integrations/integrations.service';
import type { IntegrationDocument } from '../integrations/schemas/integration.schema';
import { Project, ProjectDocument } from '../projects/schemas/project.schema';
import {
  attachmentPolicyError,
  decodeBase64Strict,
  normalizeContentType,
  sanitizeFilename,
} from '../../common/methods/attachment-policy';
import { Message, MessageDocument } from './schemas/message.schema';
import { MessageQueue } from './message-queue.service';
import { MAX_EMAIL_RECIPIENTS } from '../../common/constants/messages.constants';
import type {
  EmailInput,
  PreparedAttachment,
  SmsInput,
} from './interfaces/email-input.interface';
import type {
  AcceptedEmail,
  AcceptedSms,
  MessageStatusView,
} from './interfaces/accepted-message.interface';
import type { MessageSource, MessageStatus } from './interfaces/message-status.interface';
import type { MessageChannel } from '../integrations/interfaces/integration-provider.interface';
import type { MessageListFilter } from './interfaces/messages.interface';
import { MESSAGE_PAGE_SIZE } from '../../common/constants/messages.constants';

const PROVIDER_FOR: Record<MessageChannel, string> = { email: 'smtp', sms: 'sms_http' };
const CHANNEL_LABEL: Record<MessageChannel, string> = { email: 'Email', sms: 'SMS' };

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Accepts email and SMS for a Project: picks the Integration, writes the
 * Message log entry, then enqueues it. Fails closed: if the job cannot be
 * queued the Message is marked failed and the caller gets 503.
 */
@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);

  constructor(
    @InjectModel(Message.name) private readonly messages: Model<MessageDocument>,
    @InjectModel(Project.name) private readonly projects: Model<ProjectDocument>,
    private readonly integrations: IntegrationsService,
    private readonly queue: MessageQueue,
    private readonly config: AppConfigService,
  ) {}

  /**
   * The Integration a Message goes through: the named key, else the
   * Project's default for the channel. It must be enabled, of that channel
   * and assigned to the Project.
   */
  async resolveIntegration(
    projectId: string,
    channel: MessageChannel,
    key?: string,
  ): Promise<IntegrationDocument> {
    const label = CHANNEL_LABEL[channel];
    let integration: IntegrationDocument | null;
    if (key) {
      integration = await this.integrations.findByKey(key);
      if (!integration) throw new NotFoundException(`No Integration with key "${key}"`);
    } else {
      const project = await this.projects.findById(projectId, {
        defaultEmailIntegrationId: 1,
        defaultSmsIntegrationId: 1,
      }).lean().exec();
      const defaultId =
        channel === 'email' ? project?.defaultEmailIntegrationId : project?.defaultSmsIntegrationId;
      if (!defaultId) {
        throw new UnprocessableEntityException(
          `No default ${label} Integration for this Project; set one on the Project page or pass "integration"`,
        );
      }
      integration = await this.integrations.findById(defaultId.toString());
      if (!integration) {
        throw new UnprocessableEntityException(`The default ${label} Integration no longer exists`);
      }
    }

    if (integration.provider !== PROVIDER_FOR[channel]) {
      throw new UnprocessableEntityException(`Integration "${integration.key ?? integration.name}" is not an ${label} Integration`);
    }
    if (!(integration.projectIds ?? []).some((p) => p.toString() === projectId)) {
      throw new UnprocessableEntityException(`Integration "${integration.key}" is not assigned to this Project`);
    }
    if (!integration.enabled) {
      throw new UnprocessableEntityException(`Integration "${integration.key}" is disabled`);
    }
    return integration;
  }

  /** Decodes, sanitises and checks attachments against the policy. */
  prepareAttachments(raw: EmailInput['attachments']): PreparedAttachment[] {
    const prepared: PreparedAttachment[] = [];
    for (const [i, a] of (raw ?? []).entries()) {
      const content = Buffer.isBuffer(a.content) ? a.content : decodeBase64Strict(a.content);
      if (!content) throw new BadRequestException(`attachments[${i}].content must be base64`);
      const filename = sanitizeFilename(a.filename);
      prepared.push({
        filename,
        contentType: normalizeContentType(a.contentType),
        content: content.toString('base64'),
        size: content.length,
      });
    }
    const error = attachmentPolicyError(prepared, this.config.emailMaxAttachmentBytes);
    if (error) throw new BadRequestException(error);
    return prepared;
  }

  private expiresAt(): Date {
    return new Date(Date.now() + this.config.messageLogRetentionDays * 86_400_000);
  }

  private async enqueueOrFail(docs: MessageDocument[], jobs: Parameters<MessageQueue['enqueue']>[0]) {
    try {
      await this.queue.enqueue(jobs);
    } catch (err) {
      this.logger.error(`Failed to queue ${docs.length} Message(s): ${(err as Error).message}`);
      await this.messages.updateMany(
        { _id: { $in: docs.map((d) => d._id) } },
        { $set: { status: 'failed', error: 'Message queue unavailable; not sent' } },
      ).exec().catch(() => undefined);
      throw new ServiceUnavailableException('Message queue is temporarily unavailable');
    }
  }

  async acceptEmail(projectId: string, input: EmailInput, source: MessageSource): Promise<AcceptedEmail> {
    const to = input.to ?? [];
    const cc = input.cc ?? [];
    const bcc = input.bcc ?? [];
    if (to.length === 0) throw new BadRequestException('At least one "to" address is required');
    if (to.length + cc.length + bcc.length > MAX_EMAIL_RECIPIENTS) {
      throw new BadRequestException(`At most ${MAX_EMAIL_RECIPIENTS} recipients in to, cc and bcc together`);
    }
    if (!input.text && !input.html) throw new BadRequestException('text or html is required');

    const attachments = this.prepareAttachments(input.attachments);
    const integration = await this.resolveIntegration(projectId, 'email', input.integration);

    const doc = await new this.messages({
      projectId: new Types.ObjectId(projectId),
      integrationId: integration._id,
      integrationKey: integration.key,
      channel: 'email',
      source,
      status: 'queued',
      to, cc, bcc,
      replyTo: input.replyTo || null,
      subject: input.subject,
      text: input.text ?? null,
      html: input.html ?? null,
      attachments: attachments.map(({ filename, contentType, size }) => ({ filename, contentType, size })),
      expiresAt: this.expiresAt(),
    }).save();
    await this.enqueueOrFail([doc], [{
      messageId: doc._id.toString(),
      attachments: attachments.length > 0
        ? attachments.map(({ filename, contentType, content }) => ({ filename, contentType, content }))
        : undefined,
    }]);
    return { status: 'accepted', messageId: doc._id.toString(), integration: integration.key! };
  }

  async acceptSms(projectId: string, input: SmsInput, source: MessageSource): Promise<AcceptedSms> {
    const phones = [...new Set(input.to ?? [])];
    if (phones.length === 0) throw new BadRequestException('At least one phone number is required');
    const integration = await this.resolveIntegration(projectId, 'sms', input.integration);

    const expiresAt = this.expiresAt();
    const docs = (await this.messages.insertMany(
      phones.map((phone) => ({
        projectId: new Types.ObjectId(projectId),
        integrationId: integration._id,
        integrationKey: integration.key,
        channel: 'sms',
        source,
        status: 'queued',
        phone,
        body: input.message,
        expiresAt,
      })),
    )) as unknown as MessageDocument[];
    await this.enqueueOrFail(docs, docs.map((d) => ({ messageId: d._id.toString() })));
    return {
      status: 'accepted',
      integration: integration.key!,
      messages: docs.map((d) => ({ messageId: d._id.toString(), to: d.phone! })),
    };
  }

  /** Status for the Project that sent it; 404 for anyone else's id. */
  async statusForProject(projectId: string, id: string): Promise<MessageStatusView> {
    if (!isValidObjectId(id)) throw new NotFoundException('Message not found');
    const m = await this.messages.findOne({ _id: id, projectId: new Types.ObjectId(projectId) }).lean().exec();
    if (!m) throw new NotFoundException('Message not found');
    return {
      id: m._id.toString(),
      channel: m.channel,
      status: m.status,
      ...(m.error ? { error: m.error } : {}),
      attempts: m.attempts,
      createdAt: m.createdAt,
      ...(m.sentAt ? { sentAt: m.sentAt } : {}),
    };
  }

  // Admin --------------------------------------------------------------------

  async list(filter: MessageListFilter): Promise<{ items: MessageDocument[]; total: number; page: number; pages: number }> {
    const query: QueryFilter<MessageDocument> = {};
    if (filter.projectId && isValidObjectId(filter.projectId)) query.projectId = new Types.ObjectId(filter.projectId);
    if (filter.channel === 'email' || filter.channel === 'sms') query.channel = filter.channel;
    if (['queued', 'sending', 'sent', 'failed'].includes(filter.status ?? '')) query.status = filter.status as MessageStatus;
    const q = (filter.q ?? '').trim().slice(0, 200);
    if (q) {
      const re = new RegExp(escapeRegex(q), 'i');
      query.$or = [{ to: re }, { cc: re }, { bcc: re }, { phone: re }, { subject: re }];
    }
    const total = await this.messages.countDocuments(query).exec();
    const pages = Math.max(1, Math.ceil(total / MESSAGE_PAGE_SIZE));
    const page = Math.min(Math.max(1, Math.floor(filter.page ?? 1)), pages);
    const items = await this.messages
      .find(query, { text: 0, html: 0, body: 0 })
      .sort({ createdAt: -1 })
      .skip((page - 1) * MESSAGE_PAGE_SIZE)
      .limit(MESSAGE_PAGE_SIZE)
      .exec();
    return { items: items as unknown as MessageDocument[], total, page, pages };
  }

  async findById(id: string): Promise<MessageDocument | null> {
    if (!isValidObjectId(id)) return null;
    return this.messages.findById(id).exec();
  }

  /**
   * Re-queues a failed Message. Emails with attachments cannot be retried:
   * the files were never stored.
   */
  async retry(id: string): Promise<MessageDocument> {
    const message = await this.findById(id);
    if (!message) throw new NotFoundException('Message not found');
    if (message.status !== 'failed') throw new BadRequestException('Only failed Messages can be retried');
    if (message.attachments.length > 0) {
      throw new BadRequestException('This email had attachments, which Dev Pulse never stores; send it again from the caller');
    }
    await this.resolveIntegrationForRetry(message);
    message.status = 'queued';
    message.error = null;
    await message.save();
    await this.enqueueOrFail([message], [{ messageId: message._id.toString() }]);
    return message;
  }

  private async resolveIntegrationForRetry(message: MessageDocument): Promise<void> {
    const integration = await this.integrations.findById(message.integrationId.toString());
    if (!integration) throw new BadRequestException('Its Integration was deleted');
    if (!integration.enabled) throw new BadRequestException('Its Integration is disabled');
  }

  /** Sent / failed / pending counts since `since`, for the dashboard. */
  async countSince(since: Date): Promise<{ sent: number; failed: number; pending: number }> {
    const rows = await this.messages.aggregate<{ _id: MessageStatus; n: number }>([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: '$status', n: { $sum: 1 } } },
    ]).exec();
    const by = Object.fromEntries(rows.map((r) => [r._id, r.n]));
    return {
      sent: by.sent ?? 0,
      failed: by.failed ?? 0,
      pending: (by.queued ?? 0) + (by.sending ?? 0),
    };
  }
}
