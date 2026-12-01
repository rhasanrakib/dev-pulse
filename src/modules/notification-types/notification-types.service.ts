import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  NotificationType,
  NotificationTypeDocument,
  NOTIFICATION_TYPE_KEY_REGEX,
} from './schemas/notification-type.schema';
import { ConfigCacheService } from '../cache/config-cache.service';
import { RouteStore } from '../routing/route-store.service';
import type { CachedNotificationType } from './interfaces/cached-notification-type.interface';

@Injectable()
export class NotificationTypesService {
  constructor(
    @InjectModel(NotificationType.name)
    private readonly notificationTypeModel: Model<NotificationTypeDocument>,
    private readonly cache: ConfigCacheService,
    private readonly routeStore: RouteStore,
  ) {}

  async count(): Promise<number> {
    return this.notificationTypeModel.countDocuments().exec();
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
        return types.map((t) => ({
          id: t._id.toString(),
          projectId: t.projectId.toString(),
          key: t.key,
          name: t.name,
          description: t.description,
          enabled: t.enabled,
        }));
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
