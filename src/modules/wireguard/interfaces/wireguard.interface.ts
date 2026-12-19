import type { WgHubPlan } from '../../../common/interfaces/wireguard.interface';

export type WgOperationStatus = 'running' | 'succeeded' | 'failed';

/** A change on a Server's WireGuard, kept in Redis for a day with its output. */
export interface WgOperation {
  id: string;
  serverId: string;
  serverName: string;
  title: string;
  status: WgOperationStatus;
  startedAt: string;
  finishedAt: string | null;
  by: string;
  /** Where the operation page links back to. */
  back: string;
}

/** Writes to an operation's output. Key-shaped text is hidden unless listed in `allow`. */
export type WgOpLog = (text: string, allow?: string[]) => void;

/** A preview the user saw, kept in Redis until they confirm it (safety rule 6). */
export interface WgHubPlanRecord {
  id: string;
  /** Turn on the hub, or join the network as a Server peer. */
  kind: 'hub' | 'peer';
  serverId: string;
  networkId: string;
  plan: WgHubPlan;
  /** Hash of what the preview showed; the change is refused if the server no longer matches it. */
  hash: string;
  by: string;
  createdAt: string;
}

export interface WgActor {
  id: string | null;
  name: string;
}
