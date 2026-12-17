import {
  HttpException,
  Injectable,
  Logger,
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
      let type = types.find((t) => t.key === dto.type);
      if (!type) {
        const resolved = await this.types.findOrCreateByKey(
          project.id,
          dto.type,
        );
        // A fresh type has zero Routes: registering never enables delivery
        if (resolved.created) {
          return {
            status: 'accepted',
            queued: 0,
            typeRegistered: true,
            message: `Notification Type "${dto.type}" was auto-registered; enable a Route to deliver it`,
          };
        }
        type = resolved.type;
      }
      if (!type.enabled) return NO_ROUTES;

      const targets = await this.routing.resolveTargets(project.id, type.id);
      if (targets.length === 0) return NO_ROUTES;

      const queued = await this.queue.enqueue(
        targets.map((i) => i.id),
        {
          projectId: project.id,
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
