export interface SlackWebhookBody {
  text: string;
  blocks: Array<Record<string, unknown>>;
}
