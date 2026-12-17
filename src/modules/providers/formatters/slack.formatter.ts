import {
  IntegrationProviderConfig,
  NotificationPayload,
  NotificationPriority,
} from '../interfaces/notification-provider.interface';
import { truncate } from '../../../common/methods/text.util';
import type { SlackWebhookBody } from '../interfaces/slack-webhook-body.interface';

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

/**
 * Escapes the three characters Slack treats as control sequences in mrkdwn,
 * so Notification content cannot inject `<!channel>` pings or links.
 */
export function escapeSlackMrkdwn(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Splits already-escaped mrkdwn into chunks of at most `limit` characters,
 * preferring newline then space boundaries, and never splitting inside an
 * `&amp;` / `&lt;` / `&gt;` entity.
 */
export function chunkSlackText(
  text: string,
  limit: number = SLACK_LIMITS.sectionText,
): string[] {
  const chunks: string[] = [];
  let rest = text;

  while (rest.length > limit) {
    const minCut = Math.floor(limit / 2);
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < minCut) {
      const space = rest.lastIndexOf(' ', limit);
      cut = space >= minCut ? space : limit;
    }

    const amp = rest.lastIndexOf('&', cut - 1);
    if (amp !== -1 && cut - amp < 5 && rest.indexOf(';', amp) >= cut) {
      cut = amp;
    }

    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^[\n ]/, '');
  }

  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

/**
 * Builds a Slack incoming-webhook body using Block Kit: a header, a summary
 * section (Project / Type / Priority), the message split across as many
 * ≤3,000-char section blocks as needed, and metadata as section fields.
 */
export function formatSlackPayload(
  payload: NotificationPayload,
  config: IntegrationProviderConfig = {},
): SlackWebhookBody {
  const priority: NotificationPriority = payload.priority ?? 'normal';
  const title = payload.title || 'Notification';
  const message = (payload.message ?? '').slice(0, MAX_MESSAGE_CHARS);

  const blocks: Array<Record<string, unknown>> = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: truncate(title, SLACK_LIMITS.headerText),
        emoji: true,
      },
    },
    {
      type: 'section',
      fields: [
        mrkdwn(`*Project:*\n${escapeSlackMrkdwn(payload.projectName || 'DevRelay')}`),
        mrkdwn(`*Type:*\n${escapeSlackMrkdwn(payload.notificationType || 'general')}`),
        mrkdwn(`*Priority:*\n${SLACK_PRIORITY_BADGES[priority]}`),
      ],
    },
  ];

  for (const chunk of chunkSlackText(escapeSlackMrkdwn(message))) {
    blocks.push({ type: 'section', text: mrkdwn(chunk) });
  }

  const entries = Object.entries(payload.metadata ?? {});
  for (let i = 0; i < entries.length; i += SLACK_LIMITS.fieldsPerSection) {
    blocks.push({
      type: 'section',
      fields: entries
        .slice(i, i + SLACK_LIMITS.fieldsPerSection)
        .map(([key, value]) =>
          mrkdwn(
            truncate(
              `*${escapeSlackMrkdwn(key)}:*\n${escapeSlackMrkdwn(String(value ?? 'null'))}`,
              SLACK_LIMITS.sectionFieldText,
            ),
          ),
        ),
    });
  }

  const body: SlackWebhookBody = {
    text: truncate(
      `[${priority.toUpperCase()}] ${escapeSlackMrkdwn(title)}`,
      SLACK_LIMITS.fallbackText,
    ),
    blocks,
  };

  if (config.username) {
    body.username = truncate(String(config.username), SLACK_LIMITS.username);
  }
  // Slack accepts one icon; the admin form enforces at most one
  if (config.iconUrl) {
    body.icon_url = String(config.iconUrl);
  } else if (config.iconEmoji) {
    body.icon_emoji = String(config.iconEmoji);
  }

  return body;
}

function mrkdwn(text: string) {
  return { type: 'mrkdwn', text };
}
