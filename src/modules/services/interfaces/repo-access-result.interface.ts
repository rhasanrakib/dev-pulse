/** Whether the build server could reach one repo and branch. */
export interface RepoAccessResult {
  label: string;
  url: string;
  branch: string;
  ok: boolean;
  detail: string;
}
