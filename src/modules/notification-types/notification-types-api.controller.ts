import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ProjectApiKeyGuard } from '../projects/guards/project-api-key.guard';
import { NotificationTypesService } from './notification-types.service';
import { CreateNotificationTypeDto } from './dto/create-notification-type.dto';

@Controller('api/v1/notification-types')
@UseGuards(ProjectApiKeyGuard)
export class NotificationTypesApiController {
  constructor(
    private readonly notificationTypesService: NotificationTypesService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async registerNotificationType(
    @Req() req: Request,
    @Body() dto: CreateNotificationTypeDto,
  ) {
    const project = (req as any).project;

    const created = await this.notificationTypesService.create(project.id, {
      key: dto.key,
      name: dto.name,
      description: dto.description,
    });

    return {
      id: created._id.toString(),
      projectId: created.projectId.toString(),
      key: created.key,
      name: created.name,
      description: created.description,
      enabled: created.enabled,
      autoRegistered: created.autoRegistered ?? false,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
    };
  }

  @Get()
  async listNotificationTypes(@Req() req: Request) {
    const project = (req as any).project;
    const types = await this.notificationTypesService.findByProject(project.id);

    return types.map((t) => ({
      id: t._id.toString(),
      projectId: t.projectId.toString(),
      key: t.key,
      name: t.name,
      description: t.description,
      enabled: t.enabled,
      autoRegistered: t.autoRegistered ?? false,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    }));
  }
}
