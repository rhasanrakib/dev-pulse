/** Raw admin form values; ServicesService validates them. */
export interface RepoInput {
  url: string;
  branch: string;
  sshKeyId: string;
}

export interface NewServiceInput {
  projectId: string;
  name: string;
  slug: string;
  repo: RepoInput;
  buildServerId: string;
  dockerfile: string;
  context: string;
  runServerIds: string[];
  appPort: string;
  containerPort: string;
  domains: string;
}

export interface ServiceSettingsInput {
  name: string;
  buildServerId: string;
  dockerfile: string;
  context: string;
  runServerIds: string[];
  domains: string;
  appPort: string;
  healthTimeoutSec: string;
  keepImages: string;
}

export interface EnvFileInput {
  fileId?: string;
  name: string;
  /** Blank on update keeps the stored content. */
  content?: string;
  runtime: boolean;
  buildPath: string;
}

export interface WebhookInput {
  enabled: boolean;
  watchPaths: string;
}
