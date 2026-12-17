export interface SlackWebhookBody {
  text: string;
  blocks: Array<Record<string, unknown>>;
  /** Sender overrides: honoured by legacy webhooks and apps with chat:write.customize */
  username?: string;
  icon_url?: string;
  icon_emoji?: string;
}
