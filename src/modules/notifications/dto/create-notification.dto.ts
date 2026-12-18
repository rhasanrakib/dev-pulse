import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { IsFlatMetadata } from '../../../common/decorators/is-flat-metadata.decorator';
import type { FlatMetadata } from '../../../common/interfaces/is-flat-metadata.interface';
import { NOTIFICATION_TYPE_KEY_REGEX } from '../../../common/constants/notification-types.constants';
import type {
  NotificationPriority,
} from '../../providers/interfaces/notification-provider.interface';
import { NOTIFICATION_PRIORITIES } from '../../../common/constants/notifications.constants';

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
