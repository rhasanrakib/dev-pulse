import {
  IntegrationProviderConfig,
  NotificationPayload,
  NotificationPriority,
} from '../interfaces/notification-provider.interface';
import { truncate } from '../../../common/methods/text.util';
import type { DiscordEmbedField, DiscordWebhookBody } from '../interfaces/discord-webhook-body.interface';
import { DISCORD_LIMITS, DISCORD_PRIORITY_COLORS } from '../../../common/constants/providers.constants';

const MIN_USEFUL_FIELD_VALUE = 16;

/**
 * Builds a Discord webhook body with one embed. Metadata becomes inline
 * fields until the 25-field or 6,000-character embed budget is exhausted;
 * anything left over is summarised in a final "omitted" field.
 * Mentions are disabled so a Notification can never ping @everyone.
 */
export function formatDiscordPayload(
  payload: NotificationPayload,
  config: IntegrationProviderConfig = {},
  now: Date = new Date(),
): DiscordWebhookBody {
  const priority: NotificationPriority = payload.priority ?? 'normal';

  const title = truncate(payload.title || 'Notification', DISCORD_LIMITS.title);
  const description = truncate(payload.message ?? '', DISCORD_LIMITS.description);

  const fields: DiscordEmbedField[] = [
    field('Project', payload.projectName || 'DevRelay'),
    field('Type', payload.notificationType || 'general'),
    field('Priority', priority.toUpperCase()),
  ];

  const omissionReserve = 64;
  let used =
    title.length +
    description.length +
    fields.reduce((n, f) => n + f.name.length + f.value.length, 0);

  const entries = Object.entries(payload.metadata ?? {});
  let omitted = 0;

  for (const [key, raw] of entries) {
    const name = truncate(key || 'key', DISCORD_LIMITS.fieldName);
    const remaining =
      DISCORD_LIMITS.embedTotal - omissionReserve - used - name.length;
    const fieldsLeft = DISCORD_LIMITS.fields - 1 - fields.length;

    if (fieldsLeft <= 0 || remaining < MIN_USEFUL_FIELD_VALUE) {
      omitted++;
      continue;
    }

    const value = truncate(
      String(raw ?? 'null') || '-',
      Math.min(DISCORD_LIMITS.fieldValue, remaining),
    );
    fields.push({ name, value, inline: true });
    used += name.length + value.length;
  }

  if (omitted > 0) {
    fields.push(
      field(
        'Metadata',
        `${omitted} more field${omitted === 1 ? '' : 's'} omitted (Discord embed limit)`,
        false,
      ),
    );
  }

  const body: DiscordWebhookBody = {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title,
        description,
        color: DISCORD_PRIORITY_COLORS[priority] ?? DISCORD_PRIORITY_COLORS.normal,
        fields,
        timestamp: now.toISOString(),
      },
    ],
  };

  if (config.username) {
    body.username = truncate(String(config.username), DISCORD_LIMITS.username);
  }
  if (config.avatarUrl) {
    body.avatar_url = String(config.avatarUrl);
  }

  return body;
}

function field(name: string, value: string, inline = true): DiscordEmbedField {
  return {
    name: truncate(name, DISCORD_LIMITS.fieldName),
    value: truncate(value || '-', DISCORD_LIMITS.fieldValue),
    inline,
  };
}
