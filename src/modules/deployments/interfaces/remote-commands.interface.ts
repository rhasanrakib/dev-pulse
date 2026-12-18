/** One container from `docker compose ps --format json`. */
export interface ComposeContainer {
  Name?: string;
  Service?: string;
  State?: string;
  Health?: string;
  ExitCode?: number;
  Status?: string;
}
