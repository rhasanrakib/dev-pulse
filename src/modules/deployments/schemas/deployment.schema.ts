import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';

export type DeploymentDocument = Deployment & Document;

export const DEPLOYMENT_STATUSES = ['queued', 'building', 'transferring', 'deploying', 'succeeded', 'failed', 'cancelled'] as const;
export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];
/** Statuses of a deployment that has not finished. */
export const ACTIVE_DEPLOYMENT_STATUSES: DeploymentStatus[] = ['queued', 'building', 'transferring', 'deploying'];

export const DEPLOYMENT_TRIGGERS = ['manual', 'webhook', 'redeploy', 'rollback', 'stop'] as const;
export type DeploymentTrigger = (typeof DEPLOYMENT_TRIGGERS)[number];

export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';

@Schema({ _id: false })
export class DeploymentStep {
  @Prop({ required: true })
  key!: string;

  @Prop({ required: true })
  label!: string;

  @Prop({ type: String, default: 'pending' })
  status!: StepStatus;

  @Prop({ type: Date, default: null })
  startedAt!: Date | null;

  @Prop({ type: Date, default: null })
  endedAt!: Date | null;
}
const DeploymentStepSchema = SchemaFactory.createForClass(DeploymentStep);

/** One run Server the deployment goes to. */
@Schema({ _id: false })
export class DeploymentTarget {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Server', required: true })
  serverId!: Types.ObjectId;

  @Prop({ required: true })
  serverName!: string;

  @Prop({ type: String, default: 'pending' })
  status!: StepStatus;

  @Prop({ type: String, default: null })
  error!: string | null;
}
const DeploymentTargetSchema = SchemaFactory.createForClass(DeploymentTarget);

@Schema({ _id: false })
export class DeploymentCommit {
  @Prop({ type: String, default: null })
  sha!: string | null;

  @Prop({ type: String, default: null })
  message!: string | null;

  @Prop({ type: String, default: null })
  author!: string | null;
}
const DeploymentCommitSchema = SchemaFactory.createForClass(DeploymentCommit);

/**
 * One run of the pipeline for a Service: clone, build, move the image, and
 * start it with Docker Compose. Deployments run one at a time, globally.
 * The log is masked (no env values or keys) and capped in size.
 */
@Schema({ collection: 'deployments', timestamps: true })
export class Deployment {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Service', required: true })
  serviceId!: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Project', required: true, index: true })
  projectId!: Types.ObjectId;

  @Prop({ type: String, enum: DEPLOYMENT_TRIGGERS, required: true })
  trigger!: DeploymentTrigger;

  /** Admin user name, or `webhook`. */
  @Prop({ required: true })
  triggeredBy!: string;

  @Prop({ required: true })
  branch!: string;

  /** Requested commit (webhook) before the build; the built commit after. */
  @Prop({ type: DeploymentCommitSchema, default: () => ({}) })
  commit!: DeploymentCommit;

  /** Image to build, or the existing image a redeploy/rollback runs. */
  @Prop({ type: String, default: null })
  imageTag!: string | null;

  /**
   * The compose.yaml this deployment runs, when it comes from the repo: made
   * from the repo's file at build time, and copied to the redeploys and
   * rollbacks of the same image. Null when the Service's own file is used.
   */
  @Prop({ type: String, default: null })
  composeFile!: string | null;

  /** Redeploy/rollback/stop: skip clone and build. */
  @Prop({ default: false })
  skipBuild!: boolean;

  @Prop({ type: String, enum: DEPLOYMENT_STATUSES, default: 'queued', index: true })
  status!: DeploymentStatus;

  @Prop({ type: [DeploymentStepSchema], default: [] })
  steps!: DeploymentStep[];

  @Prop({ type: [DeploymentTargetSchema], default: [] })
  targets!: DeploymentTarget[];

  @Prop({ type: String, default: null })
  error!: string | null;

  @Prop({ type: String, default: '' })
  log!: string;

  @Prop({ default: false })
  logTruncated!: boolean;

  @Prop({ type: Date, default: () => new Date() })
  queuedAt!: Date;

  @Prop({ type: Date, default: null })
  startedAt!: Date | null;

  @Prop({ type: Date, default: null })
  finishedAt!: Date | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const DeploymentSchema = SchemaFactory.createForClass(Deployment);
DeploymentSchema.index({ serviceId: 1, createdAt: -1 });
DeploymentSchema.index({ status: 1, queuedAt: 1 });
DeploymentSchema.index({ createdAt: -1 });
