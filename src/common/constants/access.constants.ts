import type { Access, AccessLevel, Area, PresetRole, Role } from '../interfaces/access.interface';

/**
 * Who may do what in the admin panel. Every admin page belongs to an Area,
 * and every User has an Access Level for each Area: `none` hides it, `view`
 * allows reading, `manage` allows changes too. A Role is only a preset that
 * fills in the levels; edited levels make the Role `custom`.
 */
export const AREAS = ['notify', 'deploy', 'servers', 'network', 'admin'] as const;

export const LEVELS = ['none', 'view', 'manage'] as const;

export const ROLES = ['owner', 'admin', 'deployer', 'viewer', 'custom'] as const;

export const AREA_LABELS: Record<Area, string> = {
  notify: 'Notify',
  deploy: 'Deploy',
  servers: 'Servers & Terminal',
  network: 'Nginx & DNS',
  admin: 'Users & Settings',
};

export const AREA_HINTS: Record<Area, string> = {
  notify: 'Projects, Integrations, Routing, Messages',
  deploy: 'Project deployments, Deployments',
  servers: 'Servers, SSH keys, Terminal',
  network: 'Nginx sites, certificates, DNS',
  admin: 'Users, Settings',
};

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  deployer: 'Deployer',
  viewer: 'Viewer',
  custom: 'Custom',
};

export const LEVEL_LABELS: Record<AccessLevel, string> = { none: 'None', view: 'View', manage: 'Manage' };

/** Every Area at one level. */
const all = (level: AccessLevel): Access =>
  Object.fromEntries(AREAS.map((a) => [a, level])) as Access;

export const ROLE_PRESETS: Record<PresetRole, Access> = {
  owner: all('manage'),
  admin: { ...all('manage'), admin: 'view' },
  deployer: { notify: 'view', deploy: 'manage', servers: 'view', network: 'view', admin: 'none' },
  viewer: { ...all('view'), admin: 'none' },
};
