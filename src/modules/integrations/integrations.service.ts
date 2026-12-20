import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { Integration, IntegrationDocument } from './schemas/integration.schema';
import { Project, ProjectDocument } from '../projects/schemas/project.schema';
import { AppConfigService } from '../config/app-config.service';
import { ConfigCacheService } from '../cache/config-cache.service';
import { decryptSecret, encryptSecret } from '../../common/methods/crypto.util';
import { validateWebhookUrl } from '../../common/methods/webhook-url.validator';
import { ProviderRegistry } from '../providers/provider-registry.service';
import { RouteStore } from '../routing/route-store.service';
import {
  IntegrationProviderConfig,
  NotificationPayload,
  ProviderSendResult,
} from '../providers/interfaces/notification-provider.interface';
import {
  isHttpUrl,
  normalizeSlackEmoji,
} from '../../common/methods/bot-identity.util';
import type { IntegrationProvider } from './interfaces/integration-provider.interface';
import type { CachedIntegration } from './interfaces/cached-integration.interface';
import type { ProjectIdsInput } from './interfaces/project-ids-input.interface';
import type { BotIdentityInput } from './interfaces/bot-identity-input.interface';
import type { MessagingIntegrationInput } from './interfaces/messaging-integration-input.interface';
import type { SmtpConfig, SmtpCredentials } from './interfaces/smtp-config.interface';
import type {
  SmsGatewayConfig,
  SmsGatewayCredentials,
} from './interfaces/sms-gateway-config.interface';
import type { MessageSendResult } from '../providers/interfaces/message-provider.interface';
import { isChatProvider, isIntegrationProvider } from '../../common/methods/integration-channel';
import { INTEGRATION_KEY_MAX, INTEGRATION_KEY_REGEX } from '../../common/constants/integration-channel.constants';
import {
  assertPublicHost,
  assertSmtpPort,
  ProviderHostError,
  smsGatewayUrlHost,
} from '../../common/methods/provider-host.validator';
import { isE164, isEmailAddress, normalizePhone } from '../../common/methods/address-list';
import {
  buildSmsGatewayConfig,
  buildSmtpConfig,
} from './messaging-integration-config';
import { SmtpProvider } from '../providers/smtp.provider';
import { SmsHttpProvider } from '../providers/sms-http.provider';
import type { IntegrationInput } from './interfaces/integrations.interface';

/** Slack shows at most 80 characters of a sender name. */
const SLACK_USERNAME_MAX = 80;

function httpUrlOrThrow(value: string, message: string): string {
  if (!isHttpUrl(value)) throw new BadRequestException(message);
  return value;
}

const TEST_NOTIFICATION: NotificationPayload = {
  title: 'DevRelay test notification',
  message:
    'This is a test Notification sent from the DevRelay admin dashboard to verify this Integration.',
  priority: 'normal',
  projectName: 'DevRelay',
  notificationType: 'devrelay.integration-test',
  metadata: { source: 'admin-dashboard' },
};

function toCachedIntegration(doc: IntegrationDocument): CachedIntegration {
  return {
    id: doc._id.toString(),
    name: doc.name,
    provider: doc.provider,
    key: doc.key ?? null,
    credentialsEncrypted: doc.credentialsEncrypted,
    config: doc.config || {},
    enabled: doc.enabled,
    projectIds: (doc.projectIds ?? []).map((id) => id.toString()),
  };
}

/**
 * True when the Integration belongs to the Project. Cache entries written
 * before Integrations had Projects lack `projectIds`; they expire within
 * CACHE_TTL_SENSITIVE_SECONDS, so they are treated as assigned meanwhile.
 */
export function isAssignedToProject(
  integration: Pick<CachedIntegration, 'projectIds'>,
  projectId: string,
): boolean {
  return (
    !Array.isArray(integration.projectIds) ||
    integration.projectIds.includes(projectId)
  );
}

@Injectable()
export class IntegrationsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    @InjectModel(Integration.name)
    private readonly integrationModel: Model<IntegrationDocument>,
    @InjectModel(Project.name)
    private readonly projectModel: Model<ProjectDocument>,
    private readonly config: AppConfigService,
    private readonly cache: ConfigCacheService,
    private readonly providers: ProviderRegistry,
    private readonly routeStore: RouteStore,
    private readonly smtp: SmtpProvider,
    private readonly sms: SmsHttpProvider,
  ) {}

  private get hostOptions() {
    return {
      allowPrivate: this.config.allowCustomWebhookHosts && !this.config.isProduction,
    };
  }

  /**
   * Sends a fixed test Notification through the Integration's Provider
   * synchronously, bypassing BullMQ. Works on disabled Integrations so admins
   * can verify a webhook before enabling it. Never throws for delivery or
   * decryption failures; the returned `error` is safe to show to admins.
   */
  async sendTestNotification(id: string): Promise<ProviderSendResult> {
    const integration = await this.integrationModel
      .findById(id)
      .exec()
      .catch(() => null);
    if (!integration) {
      throw new NotFoundException('Integration not found');
    }
    if (!isChatProvider(integration.provider)) {
      throw new BadRequestException('Use the Email / SMS test for this Integration');
    }

    let webhookUrl: string;
    try {
      webhookUrl = this.decryptWebhookUrl(integration);
    } catch {
      return {
        outcome: 'permanent',
        success: false,
        retryable: false,
        error:
          'Stored credentials could not be decrypted. Re-enter the webhook URL.',
      };
    }

    return this.providers
      .get(integration.provider)
      .send(webhookUrl, TEST_NOTIFICATION, integration.config ?? {});
  }

  /**
   * Admin test for an Email or SMS Integration, synchronous like the chat
   * test. Email: connects and authenticates, then sends a test email when a
   * recipient is given. SMS: sends a test text to the given number.
   */
  async sendTestMessage(id: string, recipient: string): Promise<MessageSendResult> {
    const integration = await this.integrationModel.findById(id).exec().catch(() => null);
    if (!integration) throw new NotFoundException('Integration not found');

    const to = (recipient ?? '').trim();
    let creds: SmtpCredentials | SmsGatewayCredentials;
    try {
      creds = this.decryptMessagingCredentials(integration);
    } catch {
      return {
        outcome: 'permanent', success: false, retryable: false,
        error: 'Stored credentials could not be decrypted. Re-enter the secrets.',
      };
    }

    if (integration.provider === 'smtp') {
      const config = integration.config as SmtpConfig;
      if (!to) return this.smtp.verify(config, creds as SmtpCredentials);
      if (!isEmailAddress(to)) throw new BadRequestException('Enter a valid email address to send the test to');
      return this.smtp.send(config, creds as SmtpCredentials, {
        to: [to], cc: [], bcc: [], attachments: [],
        subject: 'Dev Pulse test email',
        text: `This is a test email from Dev Pulse, sent through the "${integration.name}" Integration (${integration.key}).`,
      });
    }
    if (integration.provider === 'sms_http') {
      const phone = normalizePhone(to);
      if (!isE164(phone)) throw new BadRequestException('Enter a phone number in E.164 format, e.g. +8801711000000');
      return this.sms.send(integration.config as SmsGatewayConfig, creds as SmsGatewayCredentials, {
        to: phone,
        message: `Dev Pulse test SMS via ${integration.key}`,
      });
    }
    throw new BadRequestException('Use the chat test for this Integration');
  }

  /** Secrets of an Email / SMS Integration (JSON inside the ciphertext). */
  decryptMessagingCredentials<T = SmtpCredentials | SmsGatewayCredentials>(
    integration: { credentialsEncrypted: string; name?: string },
  ): T {
    return JSON.parse(
      decryptSecret(integration.credentialsEncrypted, this.config.encryptionKey, integrationLabel(integration.name)),
    ) as T;
  }

  private encryptJson(value: unknown): string {
    return encryptSecret(JSON.stringify(value), this.config.encryptionKey);
  }

  private normalizeKey(raw: string | undefined): string {
    const key = (raw ?? '').trim().toLowerCase();
    if (!key) throw new BadRequestException('Key is required for Email and SMS Integrations');
    if (key.length > INTEGRATION_KEY_MAX || !INTEGRATION_KEY_REGEX.test(key)) {
      throw new BadRequestException('Key must be kebab-case: lowercase letters, numbers and hyphens');
    }
    return key;
  }

  /** Validates Email / SMS settings, including the SSRF host check. */
  private async buildMessaging(
    provider: IntegrationProvider,
    input: MessagingIntegrationInput,
    existing: { config: Record<string, any> } | null,
  ): Promise<{ config: SmtpConfig | SmsGatewayConfig; credentialsEncrypted?: string }> {
    try {
      if (provider === 'smtp') {
        const built = buildSmtpConfig(input, existing === null);
        assertSmtpPort(built.config.port, this.hostOptions);
        await assertPublicHost(built.config.host, this.hostOptions);
        return {
          config: built.config,
          credentialsEncrypted: built.credentials ? this.encryptJson(built.credentials) : undefined,
        };
      }
      const storedNames = existing ? ((existing.config?.secretNames as string[]) ?? []) : null;
      const built = buildSmsGatewayConfig(input, storedNames);
      await assertPublicHost(smsGatewayUrlHost(built.config.url, this.hostOptions), this.hostOptions);
      return {
        config: built.config,
        credentialsEncrypted: built.credentials ? this.encryptJson(built.credentials) : undefined,
      };
    } catch (err) {
      if (err instanceof ProviderHostError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  /** Saves, turning a duplicate `key` into a readable 400. */
  private async saveIntegration(doc: IntegrationDocument): Promise<IntegrationDocument> {
    try {
      return await doc.save();
    } catch (err: any) {
      if (err?.code === 11000 && err?.keyPattern?.key) {
        throw new BadRequestException(`Integration key "${doc.key}" is already in use`);
      }
      throw err;
    }
  }

  /** Clears Project defaults that point at this Integration (all, or only these Projects). */
  private async clearProjectDefaults(integrationId: string, projectIds?: string[]): Promise<void> {
    const id = new Types.ObjectId(integrationId);
    const scope = projectIds
      ? { _id: { $in: projectIds.map((p) => new Types.ObjectId(p)) } }
      : {};
    if (projectIds && projectIds.length === 0) return;
    await Promise.all([
      this.projectModel.updateMany({ ...scope, defaultEmailIntegrationId: id }, { $set: { defaultEmailIntegrationId: null } }).exec(),
      this.projectModel.updateMany({ ...scope, defaultSmsIntegrationId: id }, { $set: { defaultSmsIntegrationId: null } }).exec(),
    ]);
  }

  async onApplicationBootstrap() {
    await this.assignLegacyIntegrations();
  }

  /**
   * One-time upgrade for Integrations created before they belonged to
   * Projects: assign each one to every Project that already has a Route to
   * it, so existing deliveries keep working. Idempotent: only touches
   * documents with no `projectIds` field at all.
   */
  async assignLegacyIntegrations(): Promise<number> {
    const legacy = await this.integrationModel
      .find({ projectIds: { $exists: false } }, { _id: 1 })
      .lean()
      .exec();
    for (const { _id } of legacy) {
      const id = _id.toString();
      const projectIds = await this.routeStore.findProjectIdsByIntegration(id);
      await this.integrationModel
        .updateOne(
          { _id, projectIds: { $exists: false } },
          {
            $set: {
              projectIds: projectIds.map((p) => new Types.ObjectId(p)),
            },
          },
        )
        .exec();
      await this.cache.invalidate(this.cache.buildKey('integration', id));
    }
    if (legacy.length > 0) {
      this.logger.log(
        `Assigned ${legacy.length} existing Integration(s) to the Projects that route to them`,
      );
    }
    return legacy.length;
  }

  async findAll(): Promise<IntegrationDocument[]> {
    return this.integrationModel.find().sort({ createdAt: -1 }).exec();
  }

  /** Integrations assigned to the Project. */
  async findByProject(projectId: string): Promise<IntegrationDocument[]> {
    if (!isValidObjectId(projectId)) return [];
    return this.integrationModel
      .find({ projectIds: new Types.ObjectId(projectId) })
      .sort({ createdAt: -1 })
      .exec();
  }

  /** Enabled-or-not Email / SMS Integrations assigned to the Project. */
  async findMessagingByProject(
    projectId: string,
    channel: 'email' | 'sms',
  ): Promise<IntegrationDocument[]> {
    if (!isValidObjectId(projectId)) return [];
    return this.integrationModel
      .find({
        projectIds: new Types.ObjectId(projectId),
        provider: channel === 'email' ? 'smtp' : 'sms_http',
      })
      .sort({ key: 1 })
      .exec();
  }

  /** Looks an Email / SMS Integration up by its key. */
  async findByKey(key: string): Promise<IntegrationDocument | null> {
    const normalized = String(key ?? '').trim().toLowerCase();
    if (!normalized || !INTEGRATION_KEY_REGEX.test(normalized)) return null;
    return this.integrationModel.findOne({ key: normalized }).exec();
  }

  /**
   * Normalises and validates a Project selection: at least one id, every id
   * well-formed and an existing Project. Returns de-duplicated ids.
   */
  private async resolveProjectIds(input: ProjectIdsInput): Promise<string[]> {
    const raw = Array.isArray(input) ? input : input ? [input] : [];
    const ids = [
      ...new Set(raw.map((id) => String(id).trim()).filter(Boolean)),
    ];
    if (ids.length === 0) {
      throw new BadRequestException('Select at least one Project');
    }
    if (!ids.every((id) => isValidObjectId(id))) {
      throw new BadRequestException('Invalid Project selection');
    }
    const found = await this.projectModel
      .countDocuments({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } })
      .exec();
    if (found !== ids.length) {
      throw new BadRequestException('One or more selected Projects do not exist');
    }
    return ids;
  }

  async findById(id: string): Promise<IntegrationDocument | null> {
    return this.integrationModel.findById(id).exec();
  }

  async findByIds(ids: string[]): Promise<IntegrationDocument[]> {
    if (ids.length === 0) return [];
    return this.integrationModel.find({ _id: { $in: ids } }).exec();
  }

  async findByIdCached(id: string): Promise<CachedIntegration | null> {
    const cacheKey = this.cache.buildKey('integration', id);
    return this.cache.getOrSet<CachedIntegration | null>(
      cacheKey,
      async () => {
        const doc = await this.integrationModel.findById(id).exec();
        return doc ? toCachedIntegration(doc) : null;
      },
      { ttlSeconds: this.cache.sensitiveTtl, cacheNull: false },
    );
  }

  async findCachedById(id: string): Promise<CachedIntegration | null> {
    return this.findByIdCached(id);
  }

  /**
   * Batch cache-aside lookup: one MGET, then a single `$in` query for any
   * misses. Missing Integrations are omitted; input order is preserved.
   */
  async findManyCached(ids: string[]): Promise<CachedIntegration[]> {
    if (ids.length === 0) return [];
    const keys = ids.map((id) => this.cache.buildKey('integration', id));
    const cached = await this.cache.getMany<CachedIntegration>(keys);

    const missing = ids.filter((_, i) => cached[i] === null);
    const loaded = new Map<string, CachedIntegration>();
    if (missing.length > 0) {
      const docs = await this.integrationModel
        .find({ _id: { $in: missing } })
        .exec();
      for (const doc of docs) {
        const entry = toCachedIntegration(doc);
        loaded.set(entry.id, entry);
        await this.cache.set(
          this.cache.buildKey('integration', entry.id),
          entry,
          this.cache.sensitiveTtl,
        );
      }
    }

    return ids
      .map((id, i) => cached[i] ?? loaded.get(id) ?? null)
      .filter((i): i is CachedIntegration => i !== null);
  }

  async countAll(): Promise<{ total: number; enabled: number }> {
    const [total, enabled] = await Promise.all([
      this.integrationModel.countDocuments().exec(),
      this.integrationModel.countDocuments({ enabled: true }).exec(),
    ]);
    return { total, enabled };
  }

  decryptWebhookUrl(
    integration: { credentialsEncrypted: string; name?: string } | string,
  ): string {
    if (typeof integration === 'string') {
      return decryptSecret(integration, this.config.encryptionKey, integrationLabel());
    }
    return decryptSecret(integration.credentialsEncrypted, this.config.encryptionKey, integrationLabel(integration.name));
  }

  getDecryptedWebhookUrl(
    integration: { credentialsEncrypted: string } | string,
  ): string {
    return this.decryptWebhookUrl(integration);
  }

  /**
   * Validates the bot identity fields for the Integration's Provider and
   * keeps only the keys that Provider uses (see IntegrationProviderConfig).
   */
  private buildProviderConfig(
    provider: IntegrationProvider,
    raw: BotIdentityInput = {},
  ): IntegrationProviderConfig {
    const result: IntegrationProviderConfig = {};

    if (provider === 'discord') {
      const username = raw.username?.trim();
      if (username) result.username = username;
      const avatar = raw.avatarUrl?.trim();
      if (avatar) result.avatarUrl = httpUrlOrThrow(avatar, 'Invalid Discord avatar URL');
      return result;
    }

    if (provider === 'slack') {
      const username = raw.slackUsername?.trim();
      if (username) {
        if (username.length > SLACK_USERNAME_MAX) {
          throw new BadRequestException(
            `Slack bot username must be at most ${SLACK_USERNAME_MAX} characters`,
          );
        }
        result.username = username;
      }
      const iconUrl = raw.slackIconUrl?.trim();
      const iconEmoji = normalizeSlackEmoji(raw.slackIconEmoji);
      if (iconEmoji === null) {
        throw new BadRequestException(
          'Slack icon emoji must be an emoji name such as :rocket:',
        );
      }
      if (iconUrl && iconEmoji) {
        throw new BadRequestException(
          'Choose either a Slack icon URL or an icon emoji, not both',
        );
      }
      if (iconUrl) result.iconUrl = httpUrlOrThrow(iconUrl, 'Invalid Slack icon URL');
      if (iconEmoji) result.iconEmoji = iconEmoji;
      return result;
    }

    return result;
  }

  async create(
    dto: IntegrationInput & { provider: IntegrationProvider },
  ): Promise<IntegrationDocument> {
    const name = dto.name?.trim();
    if (!name) {
      throw new BadRequestException('Integration name is required');
    }
    if (!isIntegrationProvider(dto.provider)) {
      throw new BadRequestException('Choose a Provider: Discord, Slack, Email (SMTP) or SMS (HTTP gateway)');
    }

    const projectIds = await this.resolveProjectIds(dto.projectIds);
    const base = {
      name,
      provider: dto.provider,
      enabled: true,
      projectIds: projectIds.map((id) => new Types.ObjectId(id)),
    };

    if (!isChatProvider(dto.provider)) {
      const key = this.normalizeKey(dto.key);
      const built = await this.buildMessaging(dto.provider, dto, null);
      return this.saveIntegration(
        new this.integrationModel({
          ...base,
          key,
          config: built.config,
          credentialsEncrypted: built.credentialsEncrypted,
        }),
      );
    }

    const validatedUrl = validateWebhookUrl(dto.webhookUrl ?? '', dto.provider as 'discord' | 'slack', {
      allowCustomHosts: this.config.allowCustomWebhookHosts,
      isProduction: this.config.isProduction,
    });

    const credentialsEncrypted = encryptSecret(
      validatedUrl,
      this.config.encryptionKey,
    );

    const integrationConfig = this.buildProviderConfig(dto.provider, dto);

    const integration = new this.integrationModel({
      ...base,
      key: null,
      credentialsEncrypted,
      config: integrationConfig,
    });

    return integration.save();
  }

  async update(id: string, dto: IntegrationInput): Promise<IntegrationDocument> {
    const integration = await this.integrationModel
      .findById(id)
      .exec()
      .catch(() => null);
    if (!integration) {
      throw new NotFoundException('Integration not found');
    }

    const name = dto.name?.trim();
    if (!name) {
      throw new BadRequestException('Integration name is required');
    }
    const projectIds = await this.resolveProjectIds(dto.projectIds);
    integration.name = name;

    if (!isChatProvider(integration.provider)) {
      integration.key = this.normalizeKey(dto.key);
      const built = await this.buildMessaging(integration.provider, dto, integration);
      integration.config = built.config;
      if (built.credentialsEncrypted) integration.credentialsEncrypted = built.credentialsEncrypted;
    } else if (dto.webhookUrl && dto.webhookUrl.trim()) {
      // Blank webhookUrl retains existing encrypted credentials untouched
      const validatedUrl = validateWebhookUrl(
        dto.webhookUrl,
        integration.provider as 'discord' | 'slack',
        {
          allowCustomHosts: this.config.allowCustomWebhookHosts,
          isProduction: this.config.isProduction,
        },
      );
      integration.credentialsEncrypted = encryptSecret(
        validatedUrl,
        this.config.encryptionKey,
      );
    }

    if (isChatProvider(integration.provider)) {
      integration.config = this.buildProviderConfig(integration.provider, dto);
    }

    const removedProjectIds = (integration.projectIds ?? [])
      .map((p) => p.toString())
      .filter((p) => !projectIds.includes(p));
    integration.projectIds = projectIds.map((p) => new Types.ObjectId(p));

    await this.saveIntegration(integration);
    await this.clearProjectDefaults(id, removedProjectIds);
    // Routes from Projects this Integration no longer belongs to are removed,
    // after the save so a failed save never drops Routes.
    const routeKeys = await this.routeStore.deleteByIntegrationAndProjects(
      id,
      removedProjectIds,
    );
    await this.cache.invalidateMany([
      this.cache.buildKey('integration', id),
      ...routeKeys,
    ]);
    return integration;
  }

  async toggleEnabled(id: string): Promise<IntegrationDocument> {
    const integration = await this.integrationModel.findById(id).exec();
    if (!integration) {
      throw new NotFoundException('Integration not found');
    }

    integration.enabled = !integration.enabled;
    await integration.save();
    await this.cache.invalidate(this.cache.buildKey('integration', id));
    return integration;
  }

  async delete(id: string): Promise<boolean> {
    const integration = await this.integrationModel.findById(id).exec();
    if (!integration) {
      return false;
    }

    const routeKeys = await this.routeStore.deleteByIntegration(id);
    await this.clearProjectDefaults(id);
    await this.integrationModel.findByIdAndDelete(id).exec();
    await this.cache.invalidateMany([
      this.cache.buildKey('integration', id),
      ...routeKeys,
    ]);
    return true;
  }
}

/** Names an Integration's credentials in a decrypt error. */
function integrationLabel(name?: string): string {
  return name ? `the credentials of Integration "${name}"` : 'the credentials of an Integration';
}
