import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';

export type ServiceDocument = Service & Document;

export const COMPOSE_SOURCES = ['repo', 'panel'] as const;
export type ComposeSource = (typeof COMPOSE_SOURCES)[number];

/** A git repo cloned over SSH with a deploy key. */
@Schema({ _id: false })
export class ServiceRepo {
  @Prop({ required: true, trim: true })
  url!: string;

  @Prop({ required: true, trim: true })
  branch!: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'SshKey', required: true })
  sshKeyId!: Types.ObjectId;
}
const ServiceRepoSchema = SchemaFactory.createForClass(ServiceRepo);

/** An additional repo, cloned into `path` inside the main repo's checkout. */
@Schema()
export class ExtraRepo extends ServiceRepo {
  _id!: Types.ObjectId;

  @Prop({ required: true, trim: true })
  path!: string;
}
const ExtraRepoSchema = SchemaFactory.createForClass(ExtraRepo);

@Schema({ _id: false })
export class ServiceBuild {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Server', required: true })
  serverId!: Types.ObjectId;

  /** Dockerfile path, relative to the checkout root. */
  @Prop({ default: 'Dockerfile', trim: true })
  dockerfile!: string;

  /** Build context, relative to the checkout root. */
  @Prop({ default: '.', trim: true })
  context!: string;
}
const ServiceBuildSchema = SchemaFactory.createForClass(ServiceBuild);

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
export class ServiceWebhook {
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
const ServiceWebhookSchema = SchemaFactory.createForClass(ServiceWebhook);

/**
 * A deployable app in a Project: built from its repo's Dockerfile on a build
 * Server and run with Docker Compose on one or more run Servers.
 */
@Schema({ collection: 'services', timestamps: true })
export class Service {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Project', required: true, index: true })
  projectId!: Types.ObjectId;

  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({ required: true, trim: true, lowercase: true })
  slug!: string;

  @Prop({ type: ServiceRepoSchema, required: true })
  repo!: ServiceRepo;

  @Prop({ type: [ExtraRepoSchema], default: [] })
  extraRepos!: ExtraRepo[];

  @Prop({ type: ServiceBuildSchema, required: true })
  build!: ServiceBuild;

  @Prop({ type: [SchemaTypes.ObjectId], ref: 'Server', default: [], index: true })
  runServerIds!: Types.ObjectId[];

  /**
   * Where the compose file comes from: `repo` reads it from the checkout on
   * each build; `panel` uses `compose` below. Missing on older Services,
   * which means `panel`.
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

  @Prop({ type: ServiceWebhookSchema, default: () => ({}) })
  webhook!: ServiceWebhook;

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

  createdAt!: Date;
  updatedAt!: Date;
}

export const ServiceSchema = SchemaFactory.createForClass(Service);
ServiceSchema.index({ projectId: 1, slug: 1 }, { unique: true });
ServiceSchema.index({ 'webhook.id': 1 }, { unique: true, partialFilterExpression: { 'webhook.id': { $type: 'string' } } });
ServiceSchema.index({ 'repo.sshKeyId': 1 });
ServiceSchema.index({ 'build.serverId': 1 });
