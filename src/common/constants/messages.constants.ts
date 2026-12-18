export const MESSAGE_BACKOFF_BASE_MS = 30_000;

/** Custom backoff type name registered on the message worker. */
export const MESSAGE_BACKOFF_TYPE = 'devrelay-message';

export const MESSAGE_QUEUE_NAME = 'devrelay-messages';

export const MESSAGE_JOB_NAME = 'send-message';

/** Email and SMS get more tries than chat: mail servers defer for minutes. */
export const MESSAGE_ATTEMPTS = 5;

export const MAX_EMAIL_RECIPIENTS = 50;

export const MAX_SMS_RECIPIENTS = 100;

export const MAX_SMS_LENGTH = 1600;

export const MAX_SUBJECT_LENGTH = 998;

export const MAX_EMAIL_BODY_LENGTH = 1_000_000;

export const MESSAGE_PAGE_SIZE = 50;
