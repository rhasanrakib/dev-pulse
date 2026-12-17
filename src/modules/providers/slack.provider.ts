import { Injectable } from '@nestjs/common';
import {
  IntegrationProviderConfig,
  NotificationPayload,
  NotificationProvider,
  ProviderSendResult,
} from './interfaces/notification-provider.interface';
import { AppConfigService } from '../config/app-config.service';
import { formatSlackPayload } from './formatters/slack.formatter';
import { sendJsonWebhook } from './utils/http-client.util';

@Injectable()
export class SlackProvider implements NotificationProvider {
  readonly providerName = 'slack' as const;

  constructor(private readonly config: AppConfigService) {}

  send(
    webhookUrl: string,
    payload: NotificationPayload,
    config: IntegrationProviderConfig = {},
  ): Promise<ProviderSendResult> {
    return sendJsonWebhook(
      webhookUrl,
      formatSlackPayload(payload, config),
      this.config.providerTimeoutMs,
    );
  }
}
