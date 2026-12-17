/** Filters for the deployment history. */
export interface DeploymentListFilter {
  projectId?: string;
  serviceId?: string;
  status?: string;
  page: number;
}
