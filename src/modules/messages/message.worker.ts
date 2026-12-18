import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Job, UnrecoverableError, Worker } from 'bullmq';
import { Model } from 'mongoose';
import { AppConfigService } from '../config/app-config.service';
import { IntegrationsService, isAssignedToProject } from '../integrations/integrations.service';
import { SmtpProvider } from '../providers/smtp.provider';
import { SmsHttpProvider } from '../providers/sms-http.provider';
import { RateLimitedDeliveryError } from '../queue/delivery-backoff';
import { Message, MessageDocument } from './schemas/message.schema';
import { MESSAGE_QUEUE_NAME } from '../../common/constants/messages.constants';
import { messageBackoff } from './message-backoff';
import type { MessageJobData, MessageJobResult } from './interfaces/message-job-data.interface';
import type { MessageSendResult } from '../providers/interfaces/message-provider.interface';
import type { SmtpConfig, SmtpCredentials } from '../integrations/interfaces/smtp-config.interface';
import type { SmsGatewayConfig, SmsGatewayCredentials } from '../integrations/interfaces/sms-gateway-config.interface';
import { redactRecipients } from '../../common/methods/redact-recipients';

/**
 * Sends Messages. Before every attempt it re-reads the Message and its
 * Integration, so disabling or unassigning an Integration stops in-flight
 * retries. Writes the outcome to the Message log. Logs ids only, never
 * addresses or content.
 */

@Injectable()
export class MessageWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MessageWorker.name);
  private _worker?: Worker<MessageJobData, MessageJobResult>;

  constructor(
    private readonly config: AppConfigService,
    @InjectModel(Message.name) private readonly messages: Model<MessageDocument>,
    private readonly integrations: IntegrationsService,
    private readonly smtp: SmtpProvider,
    private readonly sms: SmsHttpProvider,
  ) {}

  get worker(): Worker<MessageJobData, MessageJobResult> {
    if (!this._worker) throw new Error('Message worker not started');
    return this._worker;
  }

  onApplicationBootstrap() {
    this._worker = new Worker<MessageJobData, MessageJobResult>(
      MESSAGE_QUEUE_NAME,
      (job) => this.process(job),
      {
        prefix: this.config.redisBullPrefix,
        concurrency: this.config.queueConcurrency,
        connection: {
          host: this.config.redisHost,
          port: this.config.redisPort,
          password: this.config.redisPassword || undefined,
          db: this.config.redisDb,
          maxRetriesPerRequest: null,
        },
        settings: { backoffStrategy: messageBackoff },
      },
    );
    this._worker.on('failed', (job, err) => {
      if (!job) return;
      const final = err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
      this.logger.warn(
        `Message ${job.data.messageId} ${final ? 'failed permanently' : 'will retry'} (attempt ${job.attemptsMade}): ${redactRecipients(err.message)}`,
      );
    });
    this._worker.on('error', (err) => this.logger.error(`Message worker error: ${err.message}`));
  }

  async onModuleDestroy() {
    await this._worker?.close();
  }

  private async fail(id: string, attempts: number, error: string): Promise<void> {
    await this.messages.updateOne({ _id: id }, { $set: { status: 'failed', error, attempts } }).exec();
  }

  async process(job: Job<MessageJobData>): Promise<MessageJobResult> {
    const id = job.data.messageId;
    const attempt = job.attemptsMade + 1;
    const lastAttempt = attempt >= (job.opts.attempts ?? 1);

    const message = await this.messages.findById(id).exec();
    if (!message) return { dropped: 'message-missing' };
    if (message.status === 'sent') return { dropped: 'already-sent' };

    const integration = await this.integrations.findByIdCached(message.integrationId.toString());
    const unavailable = !integration
      ? 'Integration was deleted'
      : !integration.enabled
        ? 'Integration is disabled'
        : !isAssignedToProject(integration, message.projectId.toString())
          ? 'Integration is no longer assigned to the Project'
          : null;
    if (unavailable) {
      await this.fail(id, attempt, unavailable);
      return { dropped: 'integration-unavailable' };
    }

    await this.messages.updateOne({ _id: id }, { $set: { status: 'sending', attempts: attempt } }).exec();

    let result: MessageSendResult;
    try {
      const creds = this.integrations.decryptMessagingCredentials(integration!);
      result =
        message.channel === 'email'
          ? await this.smtp.send(integration!.config as SmtpConfig, creds as SmtpCredentials, {
              to: message.to,
              cc: message.cc,
              bcc: message.bcc,
              replyTo: message.replyTo ?? undefined,
              subject: message.subject ?? '',
              text: message.text ?? undefined,
              html: message.html ?? undefined,
              attachments: (job.data.attachments ?? []).map((a) => ({
                filename: a.filename,
                contentType: a.contentType,
                content: Buffer.from(a.content, 'base64'),
              })),
            })
          : await this.sms.send(integration!.config as SmsGatewayConfig, creds as SmsGatewayCredentials, {
              to: message.phone ?? '',
              message: message.body ?? '',
            });
    } catch {
      await this.fail(id, attempt, 'Integration credentials could not be decrypted');
      throw new UnrecoverableError('Integration credentials could not be decrypted');
    }

    if (result.success) {
      await this.messages.updateOne(
        { _id: id },
        {
          $set: {
            status: 'sent',
            sentAt: new Date(),
            error: null,
            providerMessageId: result.providerMessageId ?? null,
            rejectedRecipients: result.rejectedRecipients ?? [],
          },
        },
      ).exec();
      return { sent: true };
    }

    const error = result.error ?? 'Provider error';
    if (result.outcome === 'permanent' || lastAttempt) {
      await this.fail(id, attempt, error);
      throw new UnrecoverableError(error);
    }
    await this.messages.updateOne({ _id: id }, { $set: { status: 'queued', error: `Attempt ${attempt} failed, retrying: ${error}` } }).exec();
    if (result.outcome === 'rate_limited') {
      throw new RateLimitedDeliveryError((result.retryAfterSeconds ?? 1) * 1000, error);
    }
    throw new Error(error);
  }
}
