export interface QueueCounts {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
}

export type QueueStatus =
  | { available: true; counts: QueueCounts }
  | { available: false; counts: null };
