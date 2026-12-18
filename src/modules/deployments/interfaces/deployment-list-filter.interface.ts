/** Filters for the deployment history. */
export interface DeploymentListFilter {
  projectId?: string;
  status?: string;
  page: number;
}
