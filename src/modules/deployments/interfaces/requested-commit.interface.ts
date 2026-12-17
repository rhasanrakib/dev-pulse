/** The commit a push asked to deploy; filled in again after cloning. */
export interface RequestedCommit {
  sha: string | null;
  message: string | null;
  author: string | null;
}
