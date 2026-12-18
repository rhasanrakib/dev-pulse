/** A sign-in whose password was right, waiting for the authenticator step. */
export interface PendingSignIn {
  id: string;
  v: number;
  at: number;
  tries: number;
  /** For the per-account rate limit. */
  account: string;
  step: 'verify' | 'setup';
  /** The new secret while setting up, encrypted. */
  secretEncrypted?: string;
}
