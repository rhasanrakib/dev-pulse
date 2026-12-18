/**
 * The Project page's tabs. `overview`, `notifications` and `project` (its
 * Settings) are the Project itself; the rest are its app, grouped under Deploy.
 */
export const PROJECT_TABS = [
  ['overview', 'Overview'],
  ['notifications', 'Notifications'],
  ['app', 'App'],
  ['deployments', 'Deployments'],
  ['logs', 'Logs'],
  ['env', 'Env files'],
  ['repos', 'Repos'],
  ['compose', 'Compose'],
  ['webhook', 'Webhook'],
  ['settings', 'Deploy settings'],
  ['project', 'Settings'],
] as const;

/** The tabs that make up the Deploy group, in order; `app` opens it. */
export const DEPLOY_TABS = ['app', 'deployments', 'logs', 'env', 'repos', 'compose', 'webhook', 'settings'] as const;

export const COMPOSE_SOURCES = ['repo', 'panel'] as const;
