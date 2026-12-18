import { SetMetadata } from '@nestjs/common';
import type { AccessLevel, Area as AreaName } from '../interfaces/access.interface';
import { AREA_KEY } from '../constants/area.constants';
import type { AreaRule } from '../interfaces/area.interface';

/**
 * Puts a controller or route in an Area. `AdminAuthGuard` then needs the
 * User to have `view` for reads and `manage` for changes, or `level` when
 * given. `@Area(null)` opens a route to any signed-in User.
 */
export const Area = (area: AreaName | null, level?: AccessLevel) => SetMetadata(AREA_KEY, { area, level } satisfies AreaRule);
