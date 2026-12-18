import type { NotificationPriority } from '../../modules/providers/interfaces/notification-provider.interface';

export const DISCORD_PRIORITY_COLORS: Record<NotificationPriority, number> = {
  critical: 0xed4245,
  high: 0xe67e22,
  normal: 0x3498db,
  low: 0x95a5a6,
};

// https://discord.com/developers/docs/resources/message#embed-object-embed-limits
export const DISCORD_LIMITS = {
  title: 256,
  description: 4096,
  fields: 25,
  fieldName: 256,
  fieldValue: 1024,
  embedTotal: 6000,
  username: 80,
} as const;

export const SLACK_PRIORITY_BADGES: Record<NotificationPriority, string> = {
  critical: ':rotating_light: *CRITICAL*',
  high: ':warning: *HIGH*',
  normal: ':large_blue_circle: NORMAL',
  low: ':white_circle: LOW',
};

// https://api.slack.com/reference/block-kit/blocks
export const SLACK_LIMITS = {
  headerText: 150,
  sectionText: 3000,
  sectionFieldText: 2000,
  fieldsPerSection: 10,
  fallbackText: 300,
  username: 80,
} as const;

/** The API caps `message` at 4,000 chars; the formatter enforces it too. */
export const MAX_MESSAGE_CHARS = 4000;

export const MAX_RETRY_AFTER_SECONDS = 60;
