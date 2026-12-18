/**
 * Authenticator app codes (TOTP, RFC 6238): HMAC-SHA1, 6 digits, a new code
 * every 30 seconds. Works with Google Authenticator, 1Password, Authy, etc.
 */
export const TOTP_PERIOD = 30;

export const TOTP_DIGITS = 6;
