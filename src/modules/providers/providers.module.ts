import { Module } from '@nestjs/common';
import { DiscordProvider } from './discord.provider';
import { SlackProvider } from './slack.provider';
import { SmtpProvider } from './smtp.provider';
import { SmsHttpProvider } from './sms-http.provider';
import { ProviderRegistry } from './provider-registry.service';

@Module({
  providers: [DiscordProvider, SlackProvider, SmtpProvider, SmsHttpProvider, ProviderRegistry],
  exports: [ProviderRegistry, SmtpProvider, SmsHttpProvider],
})
export class ProvidersModule {}
