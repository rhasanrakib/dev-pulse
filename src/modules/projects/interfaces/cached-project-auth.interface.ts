export interface CachedProjectAuth {
  id: string;
  name: string;
  slug: string;
  apiKeyId: string | null;
  apiKeyHash: string | null;
  enabled: boolean;
  allowedIps: string[];
  discordUsername: string;
  discordAvatarUrl: string;
}
