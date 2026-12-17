/** `tls`: implicit TLS (port 465). `starttls`: upgrade required. `none`: plain. */
export type SmtpSecurity = 'tls' | 'starttls' | 'none';

/** Non-secret SMTP settings, stored in `Integration.config`. */
export interface SmtpConfig {
  host: string;
  port: number;
  security: SmtpSecurity;
  /** Blank means the server needs no authentication. */
  username: string;
  fromEmail: string;
  fromName: string;
  /** Default Reply-To when a request sets none. */
  replyTo: string;
}

/** Encrypted in `Integration.credentialsEncrypted`. */
export interface SmtpCredentials {
  password: string;
}
