import { BadRequestException } from '@nestjs/common';

export type IntegrationProviderType = 'discord' | 'slack';

export interface WebhookValidationOptions {
  allowCustomHosts: boolean;
  isProduction: boolean;
}

const PROVIDER_HOST_RULES: Record<
  IntegrationProviderType,
  { hosts: string[]; pathPrefix: string }
> = {
  discord: {
    hosts: ['discord.com', 'discordapp.com'],
    pathPrefix: '/api/webhooks/',
  },
  slack: {
    hosts: ['hooks.slack.com'],
    pathPrefix: '/services/',
  },
};

/**
 * Enforces SSRF protections on integration webhook URLs.
 * Rejects non-HTTPS or non-allowlisted hosts by default, and never allows
 * custom hosts when NODE_ENV=production.
 */
export function validateWebhookUrl(
  rawUrl: string,
  provider: IntegrationProviderType,
  opts: WebhookValidationOptions,
): string {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new BadRequestException('Webhook URL is required');
  }

  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException('Malformed webhook URL');
  }

  const allowCustom = opts.allowCustomHosts && !opts.isProduction;

  if (!allowCustom) {
    if (parsed.protocol !== 'https:') {
      throw new BadRequestException(
        'Webhook URL must use HTTPS unless custom webhook hosts are explicitly enabled in non-production',
      );
    }

    const rule = PROVIDER_HOST_RULES[provider];
    if (!rule) {
      throw new BadRequestException(`Unsupported provider: ${provider}`);
    }

    const hostname = parsed.hostname.toLowerCase();
    if (!rule.hosts.includes(hostname)) {
      throw new BadRequestException(
        `SSRF guard blocked host "${hostname}" for provider "${provider}". Allowed hosts: ${rule.hosts.join(', ')}`,
      );
    }

    if (!parsed.pathname.startsWith(rule.pathPrefix)) {
      throw new BadRequestException(
        `Invalid webhook path for ${provider}. Expected path starting with "${rule.pathPrefix}"`,
      );
    }
  } else {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BadRequestException(
        'Webhook URL must use HTTP or HTTPS protocol',
      );
    }
  }

  return trimmed;
}
