export interface AccountEmail {
  subject: string;
  text: string;
  html: string;
}

export interface AccountMailState {
  /** The Email Integration that sends account mail, if one is picked. */
  integrationId: string | null;
  integrationName: string | null;
  /** APP_URL, which links in the emails are built from. */
  appUrl: string | null;
  /** Both are set, so invitations and resets can go by email. */
  ready: boolean;
}
