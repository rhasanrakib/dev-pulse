/**
 * Every Provider an Integration can use. `discord` / `slack` are chat
 * webhooks fed by the Routing Matrix; `smtp` sends email and `sms_http` sends
 * SMS through an admin-configured HTTP gateway, both on direct request.
 */
export type IntegrationProvider = 'discord' | 'slack' | 'smtp' | 'sms_http';

/** What an Integration carries: chat Notifications, email or SMS Messages. */
export type IntegrationChannel = 'chat' | 'email' | 'sms';

/** Channels whose Integrations send Messages (not routed Notifications). */
export type MessageChannel = Exclude<IntegrationChannel, 'chat'>;
