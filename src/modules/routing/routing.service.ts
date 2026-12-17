import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isValidObjectId } from 'mongoose';
import { RouteStore } from './route-store.service';
import { ConfigCacheService } from '../cache/config-cache.service';
import { IntegrationsService, isAssignedToProject } from '../integrations/integrations.service';
import { isChatProvider } from '../../common/methods/integration-channel';
import { NotificationTypesService } from '../notification-types/notification-types.service';
import { ProjectsService } from '../projects/projects.service';
import type { CachedIntegration } from '../integrations/interfaces/cached-integration.interface';
import type { RoutingMatrix } from './interfaces/routing-matrix.interface';

@Injectable()
export class RoutingService {
  constructor(
    private readonly routeStore: RouteStore,
    private readonly cache: ConfigCacheService,
    private readonly projects: ProjectsService,
    private readonly notificationTypes: NotificationTypesService,
    private readonly integrations: IntegrationsService,
  ) {}

  async getMatrix(projectId: string): Promise<RoutingMatrix> {
    const [types, integrations, routes] = await Promise.all([
      this.notificationTypes.findByProject(projectId),
      this.integrations.findByProject(projectId),
      this.routeStore.findByProject(projectId),
    ]);

    return {
      types: types
        .map((t) => ({
          id: t._id.toString(),
          key: t.key,
          name: t.name,
          enabled: t.enabled,
        }))
        .sort((a, b) => a.key.localeCompare(b.key)),
      // Email / SMS Integrations take recipients per request, so they never have Routes.
      integrations: integrations
        .filter((i) => isChatProvider(i.provider))
        .map((i) => ({
          id: i._id.toString(),
          name: i.name,
          provider: i.provider,
          enabled: i.enabled,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      enabledCells: new Set(
        routes
          .filter((r) => r.enabled)
          .map((r) => `${r.notificationTypeId}:${r.integrationId}`),
      ),
    };
  }

  /**
   * Turns one Route on or off. Writes MongoDB, then synchronously invalidates
   * the (Project, Type) route cache key — throws ConfigCacheInvalidationError
   * if that fails so the admin sees a partial-failure warning.
   */
  async setRoute(
    projectId: string,
    notificationTypeId: string,
    integrationId: string,
    enabled: boolean,
  ): Promise<void> {
    for (const id of [projectId, notificationTypeId, integrationId]) {
      if (!isValidObjectId(id)) {
        throw new BadRequestException('Invalid route reference');
      }
    }

    const [project, type, integration] = await Promise.all([
      this.projects.findById(projectId),
      this.notificationTypes.findById(notificationTypeId),
      this.integrations.findById(integrationId),
    ]);
    if (!project) throw new NotFoundException('Project not found');
    if (!type || type.projectId.toString() !== projectId) {
      throw new NotFoundException('Notification Type not found for this Project');
    }
    if (!integration) throw new NotFoundException('Integration not found');
    if (!isChatProvider(integration.provider)) {
      throw new BadRequestException('Email and SMS Integrations have no Routes');
    }
    if (!integration.projectIds?.some((p) => p.toString() === projectId)) {
      throw new BadRequestException(
        'Integration is not assigned to this Project',
      );
    }

    const key = await this.routeStore.setEnabled(
      projectId,
      notificationTypeId,
      integrationId,
      enabled,
    );
    await this.cache.invalidate(key);
  }

  /**
   * Integrations eligible to receive a Notification of this Type: an enabled
   * Route exists, the Integration is enabled and still assigned to the
   * Project. Two cache round trips
   * (route ids, then MGET of Integrations) and at most two MongoDB queries on
   * a cold cache — never one query per Integration.
   */
  async resolveTargets(
    projectId: string,
    notificationTypeId: string,
  ): Promise<CachedIntegration[]> {
    const ids = await this.routeStore.findEnabledIntegrationIds(
      projectId,
      notificationTypeId,
    );
    const integrations = await this.integrations.findManyCached(ids);
    return integrations.filter(
      (i) =>
        i.enabled &&
        isChatProvider(i.provider) &&
        isAssignedToProject(i, projectId),
    );
  }

  countEnabledRoutes(): Promise<number> {
    return this.routeStore.countEnabled();
  }

  countEnabledRoutesByProject(): Promise<Map<string, number>> {
    return this.routeStore.countEnabledByProject();
  }
}
