import type { Deployment } from '../schemas/deployment.schema';
import type { Types } from 'mongoose';
import type { ProjectAppView } from '../../projects/interfaces/project-app-view.interface';
import type { DecryptedEnvFile } from '../../projects/interfaces/decrypted-env-file.interface';
import type { LogMasker } from '../../../common/methods/log-masker';
import type { ServersService } from '../../servers/servers.service';

export interface RunContext {
  id: string;
  deployment: Deployment & { _id: Types.ObjectId };
  /** The Project's app; `app.namespace` and `app.slug` name the image, compose project and folder. */
  app: ProjectAppView;
  projectName: string;
  buildServer: ServerDoc | null;
  targets: ServerDoc[];
  envFiles: DecryptedEnvFile[];
  masker: LogMasker;
  signal: AbortSignal;
  imageTag: string | null;
  workspace: string | null;
  /** The compose.yaml made from the repo's file (repo mode), or null. */
  composeFile: string | null;
}

export type ServerDoc = NonNullable<Awaited<ReturnType<ServersService['findById']>>>;
