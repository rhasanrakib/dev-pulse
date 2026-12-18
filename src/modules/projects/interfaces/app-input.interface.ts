/** Raw admin form values; ProjectAppsService validates them. */
export interface RepoInput {
  url: string;
  branch: string;
  sshKeyId: string;
}

export interface NewAppInput {
  repo: RepoInput;
  buildServerId: string;
  dockerfile: string;
  context: string;
  runServerIds: string[];
  appPort: string;
  containerPort: string;
  domains: string;
  /** `repo` or `panel`; anything else means `panel`. */
  composeSource?: string;
  composePath?: string;
  composeService?: string;
}

/** The Compose tab's form. */
export interface ComposeInput {
  source: string;
  path: string;
  service: string;
  /** The file written in Dev Pulse; checked only in panel mode. */
  text: string;
}

export interface AppSettingsInput {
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
