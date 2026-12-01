import { Injectable } from '@nestjs/common';
import {
  IntegrationProviderConfig,
  NotificationPayload,
  NotificationProvider,
  ProviderSendResult,
} from './interfaces/notification-provider.interface';
import { AppConfigService } from '../config/app-config.service';
import { formatDiscordPayload } from './formatters/discord.formatter';
import { sendJsonWebhook } from './utils/http-client.util';

@Injectable()
export class DiscordProvider implements NotificationProvider {
  readonly providerName = 'discord' as const;

  constructor(private readonly config: AppConfigService) {}

  send(
    webhookUrl: string,
    payload: NotificationPayload,
    config?: IntegrationProviderConfig,
  ): Promise<ProviderSendResult> {
    return sendJsonWebhook(
      webhookUrl,
      formatDiscordPayload(payload, config),
      this.config.providerTimeoutMs,
    );
  }
}
