import type { CappedLog } from '../capped-log';

export interface OpenLog {
  capped: CappedLog;
  pending: string[];
  timer: NodeJS.Timeout;
}
