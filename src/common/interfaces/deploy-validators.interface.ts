import type { NGINX_DIRS } from '../constants/deploy-validators.constants';

export type NginxDir = (typeof NGINX_DIRS)[number];
