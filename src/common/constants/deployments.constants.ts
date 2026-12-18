import type { DeploymentStatus } from '../../modules/deployments/interfaces/deployment.interface';

export const END_MARKER = '\u0000end';

export const DEPLOY_QUEUE_NAME = 'devrelay-deployments';

export const DEPLOY_JOB_NAME = 'deploy';

export const BUILD_STEPS = [
  { key: 'clone', label: 'Clone' },
  { key: 'build', label: 'Build image' },
  { key: 'transfer', label: 'Copy image' },
  { key: 'deploy', label: 'Start containers' },
  { key: 'cleanup', label: 'Clean up' },
];

export const REUSE_STEPS = BUILD_STEPS.filter((s) => !['clone', 'build'].includes(s.key));

export const STOP_STEPS = [{ key: 'stop', label: 'Stop containers' }];

/**
 * Prints `DEVPULSE_COMPOSE <path>` and then the repo's compose file. $1 is the
 * checkout, $2 the path set on the Service (blank: Docker's own file names).
 * Only a regular file inside the checkout, at most 64 KB, is read.
 */
export const READ_COMPOSE_SCRIPT = [
  'cd -- "$1" || exit 2',
  'f=$2',
  'if [ -z "$f" ]; then',
  '  for c in compose.yaml compose.yml docker-compose.yaml docker-compose.yml; do',
  '    if [ -f "$c" ]; then f=$c; break; fi',
  '  done',
  '  if [ -z "$f" ]; then echo "No compose.yaml or docker-compose.yml at the root of the repo; set the path in the Compose tab" >&2; exit 3; fi',
  'fi',
  'if [ -L "$f" ]; then echo "$f is a symlink; Dev Pulse reads only regular files" >&2; exit 4; fi',
  'if [ ! -f "$f" ]; then echo "$f is not in the repo" >&2; exit 3; fi',
  'real=$(realpath -- "$f") && root=$(realpath -- .) || exit 5',
  'case $real in "$root"/*) ;; *) echo "$f points outside the repo" >&2; exit 4;; esac',
  'size=$(wc -c < "$f")',
  'if [ "$size" -gt 65536 ]; then echo "$f is larger than 64 KB" >&2; exit 4; fi',
  'printf \'DEVPULSE_COMPOSE %s\\n\' "$f"',
  'cat -- "$f"',
].join('\n');

export const DEPLOYMENT_STATUSES = ['queued', 'building', 'transferring', 'deploying', 'succeeded', 'failed', 'cancelled'] as const;

/** Statuses of a deployment that has not finished. */
export const ACTIVE_DEPLOYMENT_STATUSES: DeploymentStatus[] = ['queued', 'building', 'transferring', 'deploying'];

export const DEPLOYMENT_TRIGGERS = ['manual', 'webhook', 'redeploy', 'rollback', 'stop'] as const;


/** Redis key a cancel request sets; the worker polls it while running. */
export const cancelKey = (deploymentId: string) => `devrelay:deploy-cancel:${deploymentId}`;
