export type NginxOperationStatus = 'running' | 'succeeded' | 'failed';

/** A certbot run, kept in Redis for a day with its output. */
export interface NginxOperation {
  id: string;
  serverId: string;
  serverName: string;
  title: string;
  status: NginxOperationStatus;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  by: string;
}
