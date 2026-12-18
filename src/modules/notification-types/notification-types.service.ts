import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { NotificationType, NotificationTypeDocument } from './schemas/notification-type.schema';
import { NOTIFICATION_TYPE_KEY_REGEX } from '../../common/constants/notification-types.constants';
import {
  ConfigCacheInvalidationError,
  ConfigCacheService,
} from '../cache/config-cache.service';
import { RouteStore } from '../routing/route-store.service';
import { AppConfigService } from '../config/app-config.service';
import { humanizeTypeKey } from '../../common/methods/notification-type-key';
import type { CachedNotificationType } from './interfaces/cached-notification-type.interface';

const MONGO_DUPLICATE_KEY = 11000;

function toCached(t: NotificationTypeDocument): CachedNotificationType {
  return {
    id: t._id.toString(),
    projectId: t.projectId.toString(),
    key: t.key,
    name: t.name,
    description: t.description,
    enabled: t.enabled,
    autoRegistered: t.autoRegistered ?? false,
  };
}

@Injectable()
export class NotificationTypesService {
  private readonly logger = new Logger(NotificationTypesService.name);

  constructor(
    @InjectModel(NotificationType.name)
    private readonly notificationTypeModel: Model<NotificationTypeDocument>,
    private readonly cache: ConfigCacheService,
    private readonly routeStore: RouteStore,
    private readonly config: AppConfigService,
  ) {}

  async count(): Promise<number> {
    return this.notificationTypeModel.countDocuments().exec();
  }

  /** Notification Type count per Project id. */
  async countByProject(): Promise<Map<string, number>> {
    const rows = await this.notificationTypeModel
      .aggregate<{ _id: Types.ObjectId; count: number }>([
        { $group: { _id: '$projectId', count: { $sum: 1 } } },
      ])
      .exec();
    return new Map(rows.map((r) => [r._id.toString(), r.count]));
  }

  async findByProject(projectId: string): Promise<NotificationTypeDocument[]> {
    return this.notificationTypeModel
      .find({ projectId: new Types.ObjectId(projectId) })
      .sort({ createdAt: -1 })
      .exec();
  }

  async findCachedByProject(
    projectId: string,
  ): Promise<CachedNotificationType[]> {
    const cacheKey = this.cache.buildKey('types', projectId);

    return this.cache.getOrSet(
      cacheKey,
      async () => {
        const types = await this.findByProject(projectId);
        return types.map(toCached);
      },
      { ttlSeconds: this.cache.standardTtl, cacheNull: false },
    );
  }

  async findById(id: string): Promise<NotificationTypeDocument | null> {
    return this.notificationTypeModel.findById(id).exec();
  }

  async findByKey(
    projectId: string,
    key: string,
  ): Promise<NotificationTypeDocument | null> {
    return this.notificationTypeModel
      .findOne({
        projectId: new Types.ObjectId(projectId),
        key: key.trim(),
      })
      .exec();
  }

  /**
   * Returns the Project's Notification Type for `key`, auto-registering it
   * (enabled, zero Routes) when it does not exist yet. Reads MongoDB, not the
   * cache, so a stale cache entry never causes a duplicate. The per-Project
   * cap is a soft limit: concurrent first sends of different new keys can
   * overshoot it slightly.
   */
  async findOrCreateByKey(
    projectId: string,
    key: string,
  ): Promise<{ type: CachedNotificationType; created: boolean }> {
    const existing = await this.findByKey(projectId, key);
    if (existing) return { type: toCached(existing), created: false };

    const projectObjectId = new Types.ObjectId(projectId);
    const max = this.config.maxNotificationTypesPerProject;
    const count = await this.notificationTypeModel
      .countDocuments({ projectId: projectObjectId })
      .exec();
    if (count >= max) {
      throw new UnprocessableEntityException(
        `Notification Type "${key}" is not registered and this Project already has the maximum of ${max} Notification Types; register or delete types in the admin UI`,
      );
    }

    let created: NotificationTypeDocument;
    try {
      created = await this.notificationTypeModel.create({
        projectId: projectObjectId,
        key,
        name: humanizeTypeKey(key),
        description: '',
        enabled: true,
        autoRegistered: true,
      });
    } catch (err: any) {
      if (err?.code !== MONGO_DUPLICATE_KEY) throw err;
      // A concurrent Notification registered the same key first
      const winner = await this.findByKey(projectId, key);
      if (!winner) throw err;
      return { type: toCached(winner), created: false };
    }

    try {
      await this.cache.invalidate(this.cache.buildKey('types', projectId));
    } catch (err) {
      if (!(err instanceof ConfigCacheInvalidationError)) throw err;
      // Harmless: a stale cache miss falls back to findByKey above
      this.logger.warn(
        `Auto-registered Notification Type "${key}" for project ${projectId}, but cache invalidation failed: ${err.message}`,
      );
    }

    return { type: toCached(created), created: true };
  }

  async create(
    projectId: string,
    data: {
      key: string;
      name: string;
      description?: string;
    },
  ): Promise<NotificationTypeDocument> {
    const key = data.key?.trim();
    if (!key || !NOTIFICATION_TYPE_KEY_REGEX.test(key)) {
      throw new BadRequestException(
        'Notification type key must match pattern: ^[a-z0-9][a-z0-9._-]{0,63}$',
      );
    }

    const name = data.name?.trim();
    if (!name) {
      throw new BadRequestException('Notification type name is required');
    }

    const projectObjectId = new Types.ObjectId(projectId);

    const existing = await this.notificationTypeModel.findOne({
      projectId: projectObjectId,
      key,
    });

    if (existing) {
      throw new ConflictException(
        `Notification type with key "${key}" already exists for this project`,
      );
    }

    const notificationType = new this.notificationTypeModel({
      projectId: projectObjectId,
      key,
      name,
      description: data.description?.trim() || '',
      enabled: true,
    });

    await notificationType.save();

    await this.cache.invalidate(this.cache.buildKey('types', projectId));
    return notificationType;
  }

  async update(
    id: string,
    data: {
      name?: string;
      description?: string;
    },
  ): Promise<NotificationTypeDocument> {
    const typeDoc = await this.notificationTypeModel.findById(id);
    if (!typeDoc) {
      throw new NotFoundException('Notification type not found');
    }

    if (data.name !== undefined) {
      const trimmed = data.name.trim();
      if (!trimmed) {
        throw new BadRequestException(
          'Notification type name cannot be empty',
        );
      }
      typeDoc.name = trimmed;
    }

    if (data.description !== undefined) {
      typeDoc.description = data.description.trim();
    }

    await typeDoc.save();

    await this.cache.invalidate(
      this.cache.buildKey('types', typeDoc.projectId.toString()),
    );
    return typeDoc;
  }

  async toggleEnabled(id: string): Promise<NotificationTypeDocument> {
    const typeDoc = await this.notificationTypeModel.findById(id);
    if (!typeDoc) {
      throw new NotFoundException('Notification type not found');
    }

    typeDoc.enabled = !typeDoc.enabled;
    await typeDoc.save();

    await this.cache.invalidate(
      this.cache.buildKey('types', typeDoc.projectId.toString()),
    );
    return typeDoc;
  }

  async delete(id: string): Promise<boolean> {
    const typeDoc = await this.notificationTypeModel.findById(id);
    if (!typeDoc) {
      return false;
    }

    const projectId = typeDoc.projectId.toString();
    const routeKeys = await this.routeStore.deleteByNotificationType(
      projectId,
      id,
    );
    await this.notificationTypeModel.findByIdAndDelete(id).exec();

    await this.cache.invalidateMany([
      this.cache.buildKey('types', projectId),
      ...routeKeys,
    ]);
    return true;
  }
}
