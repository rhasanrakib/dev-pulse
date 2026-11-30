import { BadRequestException } from '@nestjs/common';
import { validateWebhookUrl } from './webhook-url.validator';

describe('Webhook URL SSRF Validator', () => {
  const prodOpts = { allowCustomHosts: false, isProduction: true };
  const prodWithFlagOpts = { allowCustomHosts: true, isProduction: true };
  const testCustomOpts = { allowCustomHosts: true, isProduction: false };

  it('accepts valid HTTPS Discord and Slack webhook URLs', () => {
    expect(() =>
      validateWebhookUrl(
        'https://discord.com/api/webhooks/123456/token',
        'discord',
        prodOpts,
      ),
    ).not.toThrow();

    expect(() =>
      validateWebhookUrl(
        'https://discordapp.com/api/webhooks/123456/token',
        'discord',
        prodOpts,
      ),
    ).not.toThrow();

    expect(() =>
      validateWebhookUrl(
        'https://hooks.slack.com/services/T000/B000/XXXX',
        'slack',
        prodOpts,
      ),
    ).not.toThrow();
  });

  it('blocks SSRF targets, metadata IPs, non-HTTPS, and mismatched provider hosts', () => {
    const badUrls: Array<[string, 'discord' | 'slack']> = [
      ['http://discord.com/api/webhooks/123/abc', 'discord'],
      ['http://169.254.169.254/latest/meta-data', 'discord'],
      ['https://127.0.0.1:8080/webhook', 'slack'],
      ['https://evil.example.com/api/webhooks/123/abc', 'discord'],
      ['https://hooks.slack.com/services/T0/B0/XX', 'discord'],
      ['https://discord.com/api/webhooks/123/abc', 'slack'],
      ['https://discord.com/other/path', 'discord'],
      ['file:///etc/passwd', 'slack'],
    ];

    for (const [url, provider] of badUrls) {
      expect(() => validateWebhookUrl(url, provider, prodOpts)).toThrow(
        BadRequestException,
      );
    }
  });

  it('never permits custom hosts in production even if ALLOW_CUSTOM_WEBHOOK_HOSTS=true', () => {
    expect(() =>
      validateWebhookUrl('http://127.0.0.1:4000/hook', 'discord', prodWithFlagOpts),
    ).toThrow(BadRequestException);
  });

  it('allows localhost HTTP test webhooks when ALLOW_CUSTOM_WEBHOOK_HOSTS=true in non-production', () => {
    expect(
      validateWebhookUrl(
        'http://127.0.0.1:4000/discord-webhook',
        'discord',
        testCustomOpts,
      ),
    ).toBe('http://127.0.0.1:4000/discord-webhook');
  });
});
