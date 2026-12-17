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
  ) {}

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
    integration: { credentialsEncrypted: string } | string,
  ): string {
    const enc =
      typeof integration === 'string'
        ? integration
        : integration.credentialsEncrypted;
    return decryptSecret(enc, this.config.encryptionKey);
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

  async create(dto: {
    name: string;
    provider: IntegrationProvider;
    webhookUrl: string;
    projectIds: ProjectIdsInput;
  } & BotIdentityInput): Promise<IntegrationDocument> {
    const name = dto.name?.trim();
    if (!name) {
      throw new BadRequestException('Integration name is required');
    }

    if (dto.provider !== 'discord' && dto.provider !== 'slack') {
      throw new BadRequestException('Provider must be either discord or slack');
    }

    const projectIds = await this.resolveProjectIds(dto.projectIds);

    const validatedUrl = validateWebhookUrl(dto.webhookUrl, dto.provider, {
      allowCustomHosts: this.config.allowCustomWebhookHosts,
      isProduction: this.config.isProduction,
    });

    const credentialsEncrypted = encryptSecret(
      validatedUrl,
      this.config.encryptionKey,
    );

    const integrationConfig = this.buildProviderConfig(dto.provider, dto);

    const integration = new this.integrationModel({
      name,
      provider: dto.provider,
      credentialsEncrypted,
      config: integrationConfig,
      enabled: true,
      projectIds: projectIds.map((id) => new Types.ObjectId(id)),
    });

    return integration.save();
  }

  async update(
    id: string,
    dto: {
      name: string;
      webhookUrl?: string;
      projectIds: ProjectIdsInput;
    } & BotIdentityInput,
  ): Promise<IntegrationDocument> {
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

    // Blank webhookUrl retains existing encrypted credentials untouched
    if (dto.webhookUrl && dto.webhookUrl.trim()) {
      const validatedUrl = validateWebhookUrl(
        dto.webhookUrl,
        integration.provider,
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

    integration.config = this.buildProviderConfig(integration.provider, dto);

    const removedProjectIds = (integration.projectIds ?? [])
      .map((p) => p.toString())
      .filter((p) => !projectIds.includes(p));
    integration.projectIds = projectIds.map((p) => new Types.ObjectId(p));

    await integration.save();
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
    await this.integrationModel.findByIdAndDelete(id).exec();
    await this.cache.invalidateMany([
      this.cache.buildKey('integration', id),
      ...routeKeys,
    ]);
    return true;
  }
}
