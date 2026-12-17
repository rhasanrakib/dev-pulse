/** Server fields from the admin form, before validation. */
export interface ServerInput {
  name: string;
  host: string;
  port: string | number;
  username: string;
  sshKeyId: string;
  useSudo: boolean;
  roles: string[];
  deployRoot: string;
}
