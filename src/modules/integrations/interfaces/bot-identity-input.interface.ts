/**
 * Bot identity fields as submitted by the Integration form. Discord uses
 * `username` / `avatarUrl`; Slack uses the `slack*` fields. Only the
 * Integration's own Provider's fields are kept.
 */
export interface BotIdentityInput {
  username?: string;
  avatarUrl?: string;
  slackUsername?: string;
  slackIconUrl?: string;
  slackIconEmoji?: string;
}
