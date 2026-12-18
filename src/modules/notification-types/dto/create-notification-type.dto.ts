import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { NOTIFICATION_TYPE_KEY_REGEX } from '../../../common/constants/notification-types.constants';

export class CreateNotificationTypeDto {
  @IsString()
  @IsNotEmpty()
  @Matches(NOTIFICATION_TYPE_KEY_REGEX, {
    message:
      'key must match ^[a-z0-9][a-z0-9._-]{0,63}$ (lowercase alphanumeric, dots, underscores, hyphens)',
  })
  key!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}
