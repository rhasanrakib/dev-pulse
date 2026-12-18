import type { AREAS, LEVELS, ROLES } from '../constants/access.constants';

export type Area = (typeof AREAS)[number];

export type AccessLevel = (typeof LEVELS)[number];

export type Access = Record<Area, AccessLevel>;

export type Role = (typeof ROLES)[number];

export type PresetRole = Exclude<Role, 'custom'>;

export interface Grantor {
  role: Role;
  access: Access;
}
