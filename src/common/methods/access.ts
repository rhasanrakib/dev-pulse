/**
 * Who may do what in the admin panel. Every admin page belongs to an Area,
 * and every User has an Access Level for each Area: `none` hides it, `view`
 * allows reading, `manage` allows changes too. A Role is only a preset that
 * fills in the levels; edited levels make the Role `custom`.
 */

export const AREAS = ['notify', 'deploy', 'servers', 'network', 'admin'] as const;
export type Area = (typeof AREAS)[number];

export const LEVELS = ['none', 'view', 'manage'] as const;
export type AccessLevel = (typeof LEVELS)[number];

export type Access = Record<Area, AccessLevel>;

export const ROLES = ['owner', 'admin', 'deployer', 'viewer', 'custom'] as const;
export type Role = (typeof ROLES)[number];
export type PresetRole = Exclude<Role, 'custom'>;

export const AREA_LABELS: Record<Area, string> = {
  notify: 'Notify',
  deploy: 'Deploy',
  servers: 'Servers & Terminal',
  network: 'Nginx & DNS',
  admin: 'Users & Settings',
};

export const AREA_HINTS: Record<Area, string> = {
  notify: 'Projects, Integrations, Routing, Messages',
  deploy: 'Services, Deployments',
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

const all = (level: AccessLevel): Access =>
  Object.fromEntries(AREAS.map((a) => [a, level])) as Access;

export const ROLE_PRESETS: Record<PresetRole, Access> = {
  owner: all('manage'),
  admin: { ...all('manage'), admin: 'view' },
  deployer: { notify: 'view', deploy: 'manage', servers: 'view', network: 'view', admin: 'none' },
  viewer: { ...all('view'), admin: 'none' },
};

export const isArea = (v: unknown): v is Area => typeof v === 'string' && (AREAS as readonly string[]).includes(v);
export const isLevel = (v: unknown): v is AccessLevel =>
  typeof v === 'string' && (LEVELS as readonly string[]).includes(v);
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

const rank = (level: AccessLevel): number => LEVELS.indexOf(level);

/** Reads stored or submitted levels; anything missing or unknown is `none`. */
export function normalizeAccess(input: unknown): Access {
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return Object.fromEntries(AREAS.map((a) => [a, isLevel(src[a]) ? src[a] : 'none'])) as Access;
}

/** The preset whose levels match exactly, else `custom`. Owner stays owner only when asked for. */
export function roleFor(access: Access, requested?: Role): Role {
  if (requested && requested !== 'custom' && sameAccess(ROLE_PRESETS[requested], access)) return requested;
  for (const r of ['admin', 'deployer', 'viewer'] as const) if (sameAccess(ROLE_PRESETS[r], access)) return r;
  return 'custom';
}

export function sameAccess(a: Access, b: Access): boolean {
  return AREAS.every((area) => a[area] === b[area]);
}

export function allows(access: Access | null | undefined, area: Area, level: AccessLevel): boolean {
  if (!access) return false;
  return rank(access[area] ?? 'none') >= rank(level);
}

/** Reading needs `view`; anything that changes something needs `manage`. */
export function levelForRequest(method: string, override?: AccessLevel): AccessLevel {
  if (override) return override;
  const m = method.toUpperCase();
  return m === 'GET' || m === 'HEAD' ? 'view' : 'manage';
}

export interface Grantor {
  role: Role;
  access: Access;
}

/**
 * Why `actor` may not give `role`/`access` to someone, or null if they may.
 * Owners may grant anything. Others may not grant Owner, and may not give
 * any Area a level above their own, so nobody can raise their own rights.
 */
export function grantViolation(actor: Grantor, role: Role, access: Access): string | null {
  if (actor.role === 'owner') return null;
  if (role === 'owner') return 'Only an Owner can make someone an Owner';
  const over = AREAS.filter((a) => rank(access[a]) > rank(actor.access[a]));
  if (over.length) {
    return `You can't give more access than you have yourself (${over.map((a) => AREA_LABELS[a]).join(', ')})`;
  }
  return null;
}

/** Short summary for a list: "Manage: Deploy · View: Notify, Servers & Terminal", or "Everything". */
export function accessSummary(access: Access): string {
  if (AREAS.every((a) => access[a] === 'manage')) return 'Everything';
  const parts = (['manage', 'view'] as const)
    .map((level) => {
      const areas = AREAS.filter((a) => access[a] === level);
      return areas.length ? `${LEVEL_LABELS[level]}: ${areas.map((a) => AREA_LABELS[a]).join(', ')}` : '';
    })
    .filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No access';
}
