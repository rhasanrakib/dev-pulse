/** What the Env files tab and the Project Overview need to say "deploy to apply". */
export interface EnvApplyState {
  /** Names of env files saved after the running deployment started. */
  pending: string[];
  /** True when any env file was saved or deleted after the running deployment started. */
  changed: boolean;
}

interface EnvFileStamp {
  name: string;
  updatedAt?: Date | string | null;
}

interface RunningDeployment {
  startedAt?: Date | string | null;
  createdAt?: Date | string | null;
}

const time = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() : NaN);

/**
 * Compares env file changes with the start of the running deployment: the
 * runner reads env values when a run starts, so a save after that start is not
 * in the containers yet. With nothing running there is nothing to be stale.
 * `envChangedAt` also covers deletions, which leave no file to stamp.
 */
export function envApplyState(
  envFiles: EnvFileStamp[],
  envChangedAt: Date | string | null | undefined,
  running: RunningDeployment | null | undefined,
): EnvApplyState {
  if (!running) return { pending: [], changed: false };
  const started = time(running.startedAt ?? running.createdAt);
  if (Number.isNaN(started)) return { pending: [], changed: false };
  const pending = envFiles.filter((f) => time(f.updatedAt) > started).map((f) => f.name);
  return { pending, changed: pending.length > 0 || time(envChangedAt) > started };
}
