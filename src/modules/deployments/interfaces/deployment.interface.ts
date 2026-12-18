import type { DEPLOYMENT_STATUSES, DEPLOYMENT_TRIGGERS } from '../../../common/constants/deployments.constants';

export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];

export type DeploymentTrigger = (typeof DEPLOYMENT_TRIGGERS)[number];

export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';
