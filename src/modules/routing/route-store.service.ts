import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  NotificationRoute,
  NotificationRouteDocument,
} from './schemas/notification-route.schema';
import { ConfigCacheService } from '../cache/config-cache.service';
import type { RouteCell } from './interfaces/route-cell.interface';

/**
 * Persistence for Notification Routes. Kept dependency-free (Mongo + cache
 * key formatting only) so Projects, Notification Types and Integrations can
 * cascade-delete Routes without depending on the routing feature module.
 *
 * Callers own cache invalidation; every mutator returns the route cache keys
 * it affected.
 */
@Injectable()
export class RouteStore {
  constructor(
    @InjectModel(NotificationRoute.name)
    private readonly routeModel: Model<NotificationRouteDocument>,
    private readonly cache: ConfigCacheService,
  ) {}

  /** `devrelay:config:v1:routes:<projectId>:<notificationTypeId>` */
  cacheKey(projectId: string, notificationTypeId: string): string {
    return this.cache.buildKey('routes', projectId, notificationTypeId);
  }

  async findByProject(projectId: string): Promise<RouteCell[]> {
    const routes = await this.routeModel
      .find({ projectId: new Types.ObjectId(projectId) })
      .lean()
      .exec();
    return routes.map((r) => ({
      notificationTypeId: r.notificationTypeId.toString(),
      integrationId: r.integrationId.toString(),
      enabled: r.enabled,
    }));
  }

  /** Integration ids with an enabled Route, cached per (Project, Type). */
  async findEnabledIntegrationIds(
    projectId: string,
    notificationTypeId: string,
  ): Promise<string[]> {
    return this.cache.getOrSet(
      this.cacheKey(projectId, notificationTypeId),
      async () => {
        const routes = await this.routeModel
          .find(
            {
              projectId: new Types.ObjectId(projectId),
              notificationTypeId: new Types.ObjectId(notificationTypeId),
              enabled: true,
            },
            { integrationId: 1 },
          )
          .lean()
          .exec();
        return routes.map((r) => r.integrationId.toString());
      },
      { ttlSeconds: this.cache.standardTtl },
    );
  }

  async setEnabled(
    projectId: string,
    notificationTypeId: string,
    integrationId: string,
    enabled: boolean,
  ): Promise<string> {
    await this.routeModel
      .updateOne(
        {
          projectId: new Types.ObjectId(projectId),
          notificationTypeId: new Types.ObjectId(notificationTypeId),
          integrationId: new Types.ObjectId(integrationId),
        },
        { $set: { enabled } },
        { upsert: true },
      )
      .exec();
    return this.cacheKey(projectId, notificationTypeId);
  }

  async deleteByProject(projectId: string): Promise<void> {
    await this.routeModel
      .deleteMany({ projectId: new Types.ObjectId(projectId) })
      .exec();
  }

  async deleteByNotificationType(
    projectId: string,
    notificationTypeId: string,
  ): Promise<string[]> {
    await this.routeModel
      .deleteMany({ notificationTypeId: new Types.ObjectId(notificationTypeId) })
      .exec();
    return [this.cacheKey(projectId, notificationTypeId)];
  }

  async deleteByIntegration(integrationId: string): Promise<string[]> {
    const filter = { integrationId: new Types.ObjectId(integrationId) };
    const affected = await this.routeModel
      .find(filter, { projectId: 1, notificationTypeId: 1 })
      .lean()
      .exec();
    await this.routeModel.deleteMany(filter).exec();

    const keys = affected.map((r) =>
      this.cacheKey(r.projectId.toString(), r.notificationTypeId.toString()),
    );
    return [...new Set(keys)];
  }

  /**
   * Deletes the Routes from the given Projects to one Integration, used when
   * the Integration is unassigned from those Projects.
   */
  async deleteByIntegrationAndProjects(
    integrationId: string,
    projectIds: string[],
  ): Promise<string[]> {
    if (projectIds.length === 0) return [];
    const filter = {
      integrationId: new Types.ObjectId(integrationId),
      projectId: { $in: projectIds.map((id) => new Types.ObjectId(id)) },
    };
    const affected = await this.routeModel
      .find(filter, { projectId: 1, notificationTypeId: 1 })
      .lean()
      .exec();
    await this.routeModel.deleteMany(filter).exec();

    const keys = affected.map((r) =>
      this.cacheKey(r.projectId.toString(), r.notificationTypeId.toString()),
    );
    return [...new Set(keys)];
  }

  /** Distinct Projects that have any Route (on or off) to the Integration. */
  async findProjectIdsByIntegration(integrationId: string): Promise<string[]> {
    const ids = await this.routeModel
      .distinct('projectId', {
        integrationId: new Types.ObjectId(integrationId),
      })
      .exec();
    return ids.map((id) => id.toString());
  }

  async countEnabled(): Promise<number> {
    return this.routeModel.countDocuments({ enabled: true }).exec();
  }

  /** Enabled Route count per Project id. */
  async countEnabledByProject(): Promise<Map<string, number>> {
    const rows = await this.routeModel
      .aggregate<{ _id: Types.ObjectId; count: number }>([
        { $match: { enabled: true } },
        { $group: { _id: '$projectId', count: { $sum: 1 } } },
      ])
      .exec();
    return new Map(rows.map((r) => [r._id.toString(), r.count]));
  }
}
