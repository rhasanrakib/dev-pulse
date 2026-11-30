import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Integration,
  IntegrationDocument,
  IntegrationProvider,
} from './schemas/integration.schema';
import { AppConfigService } from '../config/app-config.service';
import { ConfigCacheService } from '../cache/config-cache.service';
import { decryptSecret, encryptSecret } from './utils/crypto.util';
import { validateWebhookUrl } from './utils/webhook-url.validator';

export interface CachedIntegration {
  id: string;
  name: string;
  provider: IntegrationProvider;
  credentialsEncrypted: string;
  config: Record<string, any>;
  enabled: boolean;
}

@Injectable()
export class IntegrationsService {
  constructor(
    @InjectModel(Integration.name)
    private readonly integrationModel: Model<IntegrationDocument>,
    private readonly config: AppConfigService,
    private readonly cache: ConfigCacheService,
  ) {}

  async findAll(): Promise<IntegrationDocument[]> {
    return this.integrationModel.find().sort({ createdAt: -1 }).exec();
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
        if (!doc) return null;
        return {
          id: doc._id.toString(),
          name: doc.name,
          provider: doc.provider,
          credentialsEncrypted: doc.credentialsEncrypted,
          config: doc.config || {},
          enabled: doc.enabled,
        };
      },
      { ttlSeconds: this.cache.sensitiveTtl, cacheNull: false },
    );
  }

  async findCachedById(id: string): Promise<CachedIntegration | null> {
    return this.findByIdCached(id);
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

  private buildProviderConfig(
    provider: IntegrationProvider,
    rawConfig?: { username?: string; avatarUrl?: string },
  ): Record<string, any> {
    if (provider !== 'discord') {
      return {};
    }
    const result: Record<string, any> = {};
    if (rawConfig?.username?.trim()) {
      result.username = rawConfig.username.trim();
    }
    if (rawConfig?.avatarUrl?.trim()) {
      const avatar = rawConfig.avatarUrl.trim();
      try {
        const parsed = new URL(avatar);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error('Invalid scheme');
        }
        result.avatarUrl = avatar;
      } catch {
        throw new BadRequestException('Invalid Discord avatar URL');
      }
    }
    return result;
  }

  async create(dto: {
    name: string;
    provider: IntegrationProvider;
    webhookUrl: string;
    username?: string;
    avatarUrl?: string;
  }): Promise<IntegrationDocument> {
    const name = dto.name?.trim();
    if (!name) {
      throw new BadRequestException('Integration name is required');
    }

    if (dto.provider !== 'discord' && dto.provider !== 'slack') {
      throw new BadRequestException('Provider must be either discord or slack');
    }

    const validatedUrl = validateWebhookUrl(dto.webhookUrl, dto.provider, {
      allowCustomHosts: this.config.allowCustomWebhookHosts,
      isProduction: this.config.isProduction,
    });

    const credentialsEncrypted = encryptSecret(
      validatedUrl,
      this.config.encryptionKey,
    );

    const integrationConfig = this.buildProviderConfig(dto.provider, {
      username: dto.username,
      avatarUrl: dto.avatarUrl,
    });

    const integration = new this.integrationModel({
      name,
      provider: dto.provider,
      credentialsEncrypted,
      config: integrationConfig,
      enabled: true,
    });

    return integration.save();
  }

  async update(
    id: string,
    dto: {
      name: string;
      webhookUrl?: string;
      username?: string;
      avatarUrl?: string;
    },
  ): Promise<IntegrationDocument> {
    const integration = await this.integrationModel.findById(id).exec();
    if (!integration) {
      throw new NotFoundException('Integration not found');
    }

    const name = dto.name?.trim();
    if (!name) {
      throw new BadRequestException('Integration name is required');
    }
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

    integration.config = this.buildProviderConfig(integration.provider, {
      username: dto.username,
      avatarUrl: dto.avatarUrl,
    });

    await integration.save();
    await this.cache.invalidate(this.cache.buildKey('integration', id));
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

    await this.integrationModel.findByIdAndDelete(id).exec();
    await this.cache.invalidate(this.cache.buildKey('integration', id));
    return true;
  }
}
