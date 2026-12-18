/** The Project page's tabs. `overview` is the Project itself; the rest are its app. */
export const PROJECT_TABS = [
  ['overview', 'Overview'],
  ['app', 'App'],
  ['deployments', 'Deployments'],
  ['logs', 'Logs'],
  ['env', 'Env files'],
  ['repos', 'Repos'],
  ['compose', 'Compose'],
  ['webhook', 'Webhook'],
  ['settings', 'Deploy settings'],
] as const;

export const COMPOSE_SOURCES = ['repo', 'panel'] as const;
