/** What a GitHub or GitLab push webhook asked for. */
export interface PushEvent {
  provider: 'github' | 'gitlab';
  branch: string;
  sha: string | null;
  message: string | null;
  author: string | null;
  /** True when the push deleted the branch. */
  deleted: boolean;
  /** Changed paths, or null when the payload doesn't list them all. */
  files: string[] | null;
}

export type HookProvider = 'github' | 'gitlab' | null;
