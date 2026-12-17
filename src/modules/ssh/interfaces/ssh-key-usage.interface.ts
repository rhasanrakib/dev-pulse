/** What still uses an SSH key, so it cannot be deleted yet. */
export interface SshKeyUsage {
  servers: { id: string; name: string }[];
  services: { id: string; name: string }[];
}
