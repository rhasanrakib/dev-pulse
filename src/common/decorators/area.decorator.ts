import { SetMetadata } from '@nestjs/common';
import type { AccessLevel, Area as AreaName } from '../methods/access';

export const AREA_KEY = 'devpulse:area';

export interface AreaRule {
  area: AreaName | null;
  /** The level needed whatever the method; otherwise GET needs view, the rest manage. */
  level?: AccessLevel;
}

/**
 * Puts a controller or route in an Area. `AdminAuthGuard` then needs the
 * User to have `view` for reads and `manage` for changes, or `level` when
 * given. `@Area(null)` opens a route to any signed-in User.
 */
export const Area = (area: AreaName | null, level?: AccessLevel) => SetMetadata(AREA_KEY, { area, level } satisfies AreaRule);
