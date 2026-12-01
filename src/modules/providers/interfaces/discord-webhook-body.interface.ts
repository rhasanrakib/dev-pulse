export interface DiscordEmbedField {
  name: string;
  value: string;
  inline: boolean;
}

export interface DiscordWebhookBody {
  username?: string;
  avatar_url?: string;
  allowed_mentions: { parse: string[] };
  embeds: Array<{
    title: string;
    description: string;
    color: number;
    fields: DiscordEmbedField[];
    timestamp: string;
  }>;
}
