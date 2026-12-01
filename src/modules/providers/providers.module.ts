import { Module } from '@nestjs/common';
import { DiscordProvider } from './discord.provider';
import { SlackProvider } from './slack.provider';
import { ProviderRegistry } from './provider-registry.service';

@Module({
  providers: [DiscordProvider, SlackProvider, ProviderRegistry],
  exports: [ProviderRegistry],
})
export class ProvidersModule {}
