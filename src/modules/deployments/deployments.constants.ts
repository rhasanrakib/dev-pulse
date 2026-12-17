export const DEPLOY_QUEUE_NAME = 'devrelay-deployments';
export const DEPLOY_JOB_NAME = 'deploy';
/** Redis key a cancel request sets; the worker polls it while running. */
export const cancelKey = (deploymentId: string) => `devrelay:deploy-cancel:${deploymentId}`;
