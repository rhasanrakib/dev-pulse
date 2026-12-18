export interface RepoComposePlan {
  /** The compose service that runs the image Dev Pulse builds. */
  app: string;
  /** Other services that use the same image (a worker, a migration job). */
  sharing: string[];
  /** Services left out of the run file: they build images of their own. */
  dropped: string[];
  /** For `docker compose build <app>`, or null when the app has no build: (Dev Pulse uses the Dockerfile setting). */
  buildFile: string | null;
  /** compose.yaml for the run servers: the app uses ${DEVPULSE_IMAGE}. */
  runFile: string;
}

export interface Svc {
  build?: unknown;
  image?: unknown;
  profiles?: unknown;
}
