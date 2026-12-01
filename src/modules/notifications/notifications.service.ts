import {
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { NotificationTypesService } from '../notification-types/notification-types.service';
import { RoutingService } from '../routing/routing.service';
import { DeliveryQueue } from '../queue/delivery-queue.service';

import { CreateNotificationDto } from './dto/create-notification.dto';
import type { CachedProjectAuth } from '../projects/interfaces/cached-project-auth.interface';
import type { AcceptedNotification } from './interfaces/accepted-notification.interface';

const NO_ROUTES: AcceptedNotification = {
  status: 'accepted',
  queued: 0,
  message: 'No enabled delivery routes',
};

/** Non-blank Discord bot fields of the Project, or undefined if none. */
function projectDiscordBot(
  project: CachedProjectAuth,
): { username?: string; avatarUrl?: string } | undefined {
  const bot: { username?: string; avatarUrl?: string } = {};
  if (project.discordUsername) bot.username = project.discordUsername;
  if (project.discordAvatarUrl) bot.avatarUrl = project.discordAvatarUrl;
  return Object.keys(bot).length > 0 ? bot : undefined;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly types: NotificationTypesService,
    private readonly routing: RoutingService,
    private readonly queue: DeliveryQueue,
  ) {}

  /**
   * Resolves the fan-out plan (frozen at accept time) and enqueues one
   * Delivery per eligible Integration. Any infrastructure failure becomes a
   * 503 — the Notification is never reported as accepted unless queued.
   */
  async accept(
    project: CachedProjectAuth,
    dto: CreateNotificationDto,
  ): Promise<AcceptedNotification> {
    try {
      const types = await this.types.findCachedByProject(project.id);
      const type = types.find((t) => t.key === dto.type);
      if (!type) {
        throw new NotFoundException(
          `Notification Type "${dto.type}" is not registered for this Project`,
        );
      }
      if (!type.enabled) return NO_ROUTES;

      const targets = await this.routing.resolveTargets(project.id, type.id);
      if (targets.length === 0) return NO_ROUTES;

      const queued = await this.queue.enqueue(
        targets.map((i) => i.id),
        {
          projectId: project.id,
          discordBot: projectDiscordBot(project),
          notification: {
            title: dto.title,
            message: dto.message,
            priority: dto.priority ?? 'normal',
            metadata: dto.metadata,
            projectName: project.name,
            notificationType: type.key,
          },
        },
      );
      return { status: 'accepted', queued };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      this.logger.error(
        `Failed to accept Notification for project ${project.id}: ${(err as Error).message}`,
      );
      throw new ServiceUnavailableException(
        'Notification queue is temporarily unavailable',
      );
    }
  }
}
