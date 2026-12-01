import { Injectable } from '@nestjs/common';
import {
  NotificationProvider,
  ProviderName,
} from './interfaces/notification-provider.interface';
import { DiscordProvider } from './discord.provider';
import { SlackProvider } from './slack.provider';

export class UnsupportedProviderError extends Error {
  constructor(providerName: string) {
    super(`Unsupported provider "${providerName}"`);
    this.name = 'UnsupportedProviderError';
  }
}

/**
 * Resolves the Provider for an Integration's `provider` field. Providers know
 * nothing about Routes, Projects, or BullMQ — callers hand them a decrypted
 * webhook URL and a payload.
 */
@Injectable()
export class ProviderRegistry {
  private readonly providers: ReadonlyMap<ProviderName, NotificationProvider>;

  constructor(discord: DiscordProvider, slack: SlackProvider) {
    this.providers = new Map<ProviderName, NotificationProvider>([
      [discord.providerName, discord],
      [slack.providerName, slack],
    ]);
  }

  get(providerName: string): NotificationProvider {
    const provider = this.providers.get(providerName as ProviderName);
    if (!provider) {
      throw new UnsupportedProviderError(providerName);
    }
    return provider;
  }

  supportedProviders(): ProviderName[] {
    return [...this.providers.keys()];
  }
}
