import { ForbiddenException } from '@nestjs/common';
import { AREA_LABELS } from '../../common/constants/access.constants';
import type { AccessLevel, Area } from '../../common/interfaces/access.interface';

/** The signed-in User lacks the Access Level a page needs. */
export class AdminForbiddenException extends ForbiddenException {
  constructor(
    readonly area: Area,
    readonly needed: AccessLevel,
    readonly has: AccessLevel,
  ) {
    super(
      has === 'view' && needed === 'manage'
        ? `You can view ${AREA_LABELS[area]} but not change it. Ask an Owner for more access.`
        : `You don't have access to ${AREA_LABELS[area]}. Ask an Owner for access.`,
    );
  }
}
