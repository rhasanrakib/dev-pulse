/** What was queued, and whether it joined a deployment already waiting. */
export interface QueuedDeployment {
  id: string;
  merged: boolean;
}
