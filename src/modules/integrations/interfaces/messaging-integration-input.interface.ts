/**
 * Email / SMS Integration fields as submitted by the admin form (all
 * strings). Blank secrets on edit keep the stored ones.
 */
export interface MessagingIntegrationInput {
  key?: string;
  smtpHost?: string;
  smtpPort?: string;
  smtpSecurity?: string;
  smtpUsername?: string;
  smtpPassword?: string;
  smtpFromEmail?: string;
  smtpFromName?: string;
  smtpReplyTo?: string;
  smsUrl?: string;
  smsMethod?: string;
  smsBodyType?: string;
  /** `name=template` per line. */
  smsParams?: string;
  /** `Header-Name: template` per line. */
  smsHeaders?: string;
  smsSenderId?: string;
  smsSuccessContains?: string;
  /** `NAME=value` per line. */
  smsSecrets?: string;
}
