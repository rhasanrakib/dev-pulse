/**
 * Turning a repo's own compose file into the two files a deployment needs:
 * one to build the app's image on the build server, and one to run it on
 * the run servers (which have the image but not the repo).
 *
 * Files are parsed with the failsafe schema so every scalar stays exactly as
 * written (`0444`, `on`, `3000:3000`), and only the keys Dev Pulse changes
 * are touched; comments and layout survive.
 */

/** File names Docker Compose looks for, in its own order. */
export const COMPOSE_FILE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'] as const;

export const MAX_REPO_COMPOSE_BYTES = 64 * 1024;

/** The build-only copy, written next to the repo's compose file. */
export const BUILD_COMPOSE_NAME = '.devpulse-compose.build.yaml';
