import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ProjectApiKeyGuard } from '../projects/guards/project-api-key.guard';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { NotificationsService } from './notifications.service';
import { RedisAvailableGuard } from './redis-available.guard';

@Controller('api/v1/notifications')
@UseGuards(RedisAvailableGuard, ProjectApiKeyGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  send(@Req() req: Request, @Body() dto: CreateNotificationDto) {
    return this.notifications.accept((req as any).project, dto);
  }
}
