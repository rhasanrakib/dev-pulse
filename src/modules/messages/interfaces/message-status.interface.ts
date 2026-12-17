/** `queued` also covers "waiting for a retry" (then `error` holds the last failure). */
export type MessageStatus = 'queued' | 'sending' | 'sent' | 'failed';

/** Who asked for the Message: a Project's API key, or an admin in Compose. */
export type MessageSource = 'api' | 'admin';
