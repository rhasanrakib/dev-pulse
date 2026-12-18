/** What still uses an SSH key, so it cannot be deleted yet. */
export interface SshKeyUsage {
  servers: { id: string; name: string }[];
  /** Projects whose app clones with the key. */
  projects: { id: string; name: string }[];
}
