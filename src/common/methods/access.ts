import type { AccessLevel, Access, Area, Role, Grantor } from '../interfaces/access.interface';
import { AREAS, LEVELS, ROLES, AREA_LABELS, LEVEL_LABELS, ROLE_PRESETS } from '../constants/access.constants';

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
