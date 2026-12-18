import type { Area as AreaName, AccessLevel } from './access.interface';

export interface AreaRule {
  area: AreaName | null;
  /** The level needed whatever the method; otherwise GET needs view, the rest manage. */
  level?: AccessLevel;
}
