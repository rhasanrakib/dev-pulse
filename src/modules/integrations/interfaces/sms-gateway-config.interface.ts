export type SmsHttpMethod = 'GET' | 'POST';
export type SmsBodyType = 'json' | 'form';

/**
 * Non-secret SMS gateway settings, stored in `Integration.config`. Templates
 * may use `{to}`, `{to_digits}`, `{message}`, `{senderId}` and
 * `{secret.NAME}` for each configured secret.
 */
export interface SmsGatewayConfig {
  url: string;
  method: SmsHttpMethod;
  /** POST body encoding; GET sends `params` in the query string. */
  bodyType: SmsBodyType;
  params: Record<string, string>;
  headers: Record<string, string>;
  senderId: string;
  /** If set, a 2xx response body must contain this text to count as sent. */
  successContains: string;
  /** Names of the encrypted secrets (values live in the credentials). */
  secretNames: string[];
}

/** Encrypted in `Integration.credentialsEncrypted`. Names are upper snake case. */
export interface SmsGatewayCredentials {
  secrets: Record<string, string>;
}
