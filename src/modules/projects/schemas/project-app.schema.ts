import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes, Types } from 'mongoose';
import { COMPOSE_SOURCES } from '../../../common/constants/projects.constants';
import type { ComposeSource } from '../interfaces/project-app.interface';

/** A git repo cloned over SSH with a deploy key. */
@Schema({ _id: false })
export class AppRepo {
  @Prop({ required: true, trim: true })
  url!: string;

  @Prop({ required: true, trim: true })
  branch!: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'SshKey', required: true })
  sshKeyId!: Types.ObjectId;
}
const AppRepoSchema = SchemaFactory.createForClass(AppRepo);

/** An additional repo, cloned into `path` inside the main repo's checkout. */
@Schema()
export class ExtraRepo extends AppRepo {
  _id!: Types.ObjectId;

  @Prop({ required: true, trim: true })
  path!: string;
}
const ExtraRepoSchema = SchemaFactory.createForClass(ExtraRepo);

@Schema({ _id: false })
export class AppBuild {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Server', required: true })
  serverId!: Types.ObjectId;

  /** Dockerfile path, relative to the checkout root. */
  @Prop({ default: 'Dockerfile', trim: true })
  dockerfile!: string;

  /** Build context, relative to the checkout root. */
  @Prop({ default: '.', trim: true })
  context!: string;
}
const AppBuildSchema = SchemaFactory.createForClass(AppBuild);

/**
 * An env file. Runtime files are written next to compose.yaml on each run
 * Server (as `name`); build files are written into the checkout at
 * `buildPath` before `docker build` (e.g. Next.js `.env.production`).
 */
@Schema()
export class EnvFile {
  _id!: Types.ObjectId;

  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({ required: true })
  contentEncrypted!: string;

  /** Variable names only, for display. Never values. */
  @Prop({ type: [String], default: [] })
  keys!: string[];

  @Prop({ default: true })
  runtime!: boolean;

  @Prop({ type: String, default: null })
  buildPath!: string | null;

  @Prop({ type: Date, default: () => new Date() })
  updatedAt!: Date;
}
const EnvFileSchema = SchemaFactory.createForClass(EnvFile);

@Schema({ _id: false })
export class AppWebhook {
  @Prop({ default: false })
  enabled!: boolean;

  /** Public id in the hook URL; the secret signs requests. */
  @Prop({ type: String, default: null })
  id!: string | null;

  @Prop({ type: String, default: null })
  secretEncrypted!: string | null;

  /** Deploy only when a pushed commit touches one of these globs (Nx). */
  @Prop({ type: [String], default: [] })
  watchPaths!: string[];
}
const AppWebhookSchema = SchemaFactory.createForClass(AppWebhook);

/**
 * The deployable app of a Project: built from its repo on a build Server and
 * run with Docker Compose on one or more run Servers. A Project has at most
 * one; a monorepo with several apps is one Project per app.
 */
@Schema({ _id: false })
export class ProjectApp {
  /**
   * Together with `slug`, names the image (`devpulse/<namespace>-<slug>`),
   * the compose project (`devpulse-<namespace>-<slug>`) and the folder on run
   * servers (`<root>/<namespace>/<slug>`). Never changes, so containers that
   * already run keep being found. New apps use the Project slug and `app`.
   */
  @Prop({ required: true, trim: true, lowercase: true })
  namespace!: string;

  @Prop({ required: true, trim: true, lowercase: true })
  slug!: string;

  /** The id of the Service this app was migrated from, so old /services links redirect. */
  @Prop({ type: SchemaTypes.ObjectId, default: null })
  legacyServiceId!: Types.ObjectId | null;

  @Prop({ type: AppRepoSchema, required: true })
  repo!: AppRepo;

  @Prop({ type: [ExtraRepoSchema], default: [] })
  extraRepos!: ExtraRepo[];

  @Prop({ type: AppBuildSchema, required: true })
  build!: AppBuild;

  @Prop({ type: [SchemaTypes.ObjectId], ref: 'Server', default: [] })
  runServerIds!: Types.ObjectId[];

  /**
   * Where the compose file comes from: `repo` reads it from the checkout on
   * each build; `panel` uses `compose` below.
   */
  @Prop({ type: String, enum: COMPOSE_SOURCES, default: 'panel' })
  composeSource!: ComposeSource;

  /** Repo mode: the compose file's path in the repo; blank finds compose.yaml or docker-compose.yml at the root. */
  @Prop({ type: String, default: '' })
  composePath!: string;

  /** Repo mode: the compose service that runs the built image; blank means the one with build:. */
  @Prop({ type: String, default: '' })
  composeService!: string;

  /** The compose file written in Dev Pulse (panel mode). */
  @Prop({ required: true })
  compose!: string;

  @Prop({ type: [EnvFileSchema], default: [] })
  envFiles!: EnvFile[];

  /**
   * When an env file was last saved or deleted. Compared with the running
   * deployment's start to say "deploy to apply"; covers deletions, which
   * leave no file behind to carry a timestamp.
   */
  @Prop({ type: Date, default: null })
  envChangedAt!: Date | null;

  @Prop({ type: AppWebhookSchema, default: () => ({}) })
  webhook!: AppWebhook;

  @Prop({ type: [String], default: [] })
  domains!: string[];

  /** Host port the app listens on (127.0.0.1), for nginx templates. */
  @Prop({ type: Number, default: null })
  appPort!: number | null;

  @Prop({ default: 60 })
  healthTimeoutSec!: number;

  @Prop({ default: 3 })
  keepImages!: number;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Deployment', default: null })
  currentDeploymentId!: Types.ObjectId | null;

  @Prop({ type: String, default: null })
  currentImageTag!: string | null;

  @Prop({ type: Date, default: () => new Date() })
  createdAt!: Date;
}
export const ProjectAppSchema = SchemaFactory.createForClass(ProjectApp);
