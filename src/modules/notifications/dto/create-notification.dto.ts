import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  FlatMetadata,
  IsFlatMetadata,
} from '../../../common/decorators/is-flat-metadata.decorator';
import { NOTIFICATION_TYPE_KEY_REGEX } from '../../notification-types/schemas/notification-type.schema';
import type {
  NotificationPriority,
} from '../../providers/interfaces/notification-provider.interface';

export const NOTIFICATION_PRIORITIES: NotificationPriority[] = [
  'low',
  'normal',
  'high',
  'critical',
];

export class CreateNotificationDto {
  @IsString()
  @Matches(NOTIFICATION_TYPE_KEY_REGEX, {
    message: 'type must match ^[a-z0-9][a-z0-9._-]{0,63}$',
  })
  type!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  message!: string;

  @IsOptional()
  @IsIn(NOTIFICATION_PRIORITIES)
  priority: NotificationPriority = 'normal';

  @IsOptional()
  @IsFlatMetadata()
  metadata?: FlatMetadata;
}
