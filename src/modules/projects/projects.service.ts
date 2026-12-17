import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Project, ProjectDocument } from './schemas/project.schema';
import { AppConfigService } from '../config/app-config.service';
import { ConfigCacheService } from '../cache/config-cache.service';
import {
  NotificationType,
  NotificationTypeDocument,
} from '../notification-types/schemas/notification-type.schema';
import {
  Integration,
  IntegrationDocument,
} from '../integrations/schemas/integration.schema';
import {
  generateApiKey,
  hashApiKeySecret,
  GeneratedApiKey,
} from '../../common/methods/api-key.util';
import { parseAllowedIps, isValidIpOrCidr } from '../../common/methods/ip-matcher';
import { RouteStore } from '../routing/route-store.service';
import { Message, MessageDocument } from '../messages/schemas/message.schema';
import type { CachedProjectAuth } from './interfaces/cached-project-auth.interface';
import { decryptSecret, encryptSecret } from '../../common/methods/crypto.util';

function toCachedProjectAuth(project: ProjectDocument): CachedProjectAuth {
  return {
    id: project._id.toString(),
    name: project.name,
    slug: project.slug,
    apiKeyId: project.apiKeyId,
    apiKeyHash: project.apiKeyHash,
    enabled: project.enabled,
    allowedIps: project.allowedIps || [],
  };
}

@Injectable()
export class ProjectsService {
  constructor(
    @InjectModel(Project.name)
    private readonly projectModel: Model<ProjectDocument>,
    @InjectModel(NotificationType.name)
    private readonly notificationTypeModel: Model<NotificationTypeDocument>,
    @InjectModel(Integration.name)
    private readonly integrationModel: Model<IntegrationDocument>,
    @InjectModel(Message.name)
    private readonly messageModel: Model<MessageDocument>,
    private readonly config: AppConfigService,
    private readonly cache: ConfigCacheService,
    private readonly routeStore: RouteStore,
  ) {}

  slugify(text: string): string {
    return text
      .toString()
      .toLowerCase()
      .trim()
      .replace(/[\s_]+/g, '-')
      .replace(/[^\w-]+/g, '')
      .replace(/--+/g, '-')
      .replace(/^-+/, '')
      .replace(/-+$/, '');
  }

  async findAll(search?: string): Promise<ProjectDocument[]> {
    const filter: any = {};
    if (search && search.trim()) {
      const escaped = search
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { slug: { $regex: escaped, $options: 'i' } },
        { description: { $regex: escaped, $options: 'i' } },
      ];
    }
    return this.projectModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  async findById(id: string): Promise<ProjectDocument | null> {
    return this.projectModel.findById(id).exec();
  }

  /** Email and SMS Integrations assigned to the Project, by key. */
  async findMessagingIntegrations(
    projectId: string,
  ): Promise<{ email: IntegrationDocument[]; sms: IntegrationDocument[] }> {
    const docs = await this.integrationModel
      .find({ projectIds: new Types.ObjectId(projectId), provider: { $in: ['smtp', 'sms_http'] } })
      .sort({ key: 1 })
      .exec();
    return {
      email: docs.filter((d) => d.provider === 'smtp'),
      sms: docs.filter((d) => d.provider === 'sms_http'),
    };
  }

  /**
   * Sets the Integrations used when an email / SMS request names none. An
   * empty value clears it. Each must be assigned to the Project and of the
   * right channel.
   */
  async setMessagingDefaults(
    projectId: string,
    input: { email?: string; sms?: string },
  ): Promise<ProjectDocument> {
    const project = await this.projectModel.findById(projectId).exec();
    if (!project) throw new NotFoundException('Project not found');
    const assigned = await this.findMessagingIntegrations(projectId);

    const pick = (value: string | undefined, list: IntegrationDocument[], label: string) => {
      const id = (value ?? '').trim();
      if (!id) return null;
      const match = list.find((d) => d._id.toString() === id);
      if (!match) throw new BadRequestException(`Choose one of this Project's ${label} Integrations`);
      return match._id as Types.ObjectId;
    };
    project.defaultEmailIntegrationId = pick(input.email, assigned.email, 'Email');
    project.defaultSmsIntegrationId = pick(input.sms, assigned.sms, 'SMS');
    await project.save();
    return project;
  }

  async findByIdCached(id: string): Promise<CachedProjectAuth | null> {
    const cacheKey = this.cache.buildKey('project', id);
    return this.cache.getOrSet(
      cacheKey,
      async () => {
        const project = await this.findById(id);
        if (!project) return null as any;
        return toCachedProjectAuth(project);
      },
      { ttlSeconds: this.cache.standardTtl, cacheNull: false },
    );
  }

  async findBySlug(slug: string): Promise<ProjectDocument | null> {
    return this.projectModel.findOne({ slug }).exec();
  }

  async findByApiKeyId(apiKeyId: string): Promise<ProjectDocument | null> {
    return this.projectModel.findOne({ apiKeyId }).exec();
  }

  async findCachedAuthByApiKeyId(
    apiKeyId: string,
  ): Promise<CachedProjectAuth | null> {
    const cacheKey = this.cache.buildKey('project-by-key-id', apiKeyId);

    return this.cache.getOrSet(
      cacheKey,
      async () => {
        const project = await this.findByApiKeyId(apiKeyId);
        if (!project) return null as any;
        return toCachedProjectAuth(project);
      },
      { ttlSeconds: this.cache.sensitiveTtl, cacheNull: false },
    );
  }

  private validateAllowedIps(ips: string[]): void {
    for (const ip of ips) {
      if (!isValidIpOrCidr(ip)) {
        throw new BadRequestException(
          `Invalid IP address or CIDR range: "${ip}"`,
        );
      }
    }
  }

  async create(data: {
    name: string;
    slug?: string;
    description?: string;
    allowedIps?: string | string[];
  }): Promise<{ project: ProjectDocument; rawApiKey: string }> {
    const name = data.name?.trim();
    if (!name) {
      throw new BadRequestException('Project name is required');
    }

    const slug = data.slug?.trim()
      ? data.slug.trim().toLowerCase()
      : this.slugify(name);
    if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      throw new BadRequestException(
        'Slug must be kebab-case (lowercase letters, numbers, and hyphens only)',
      );
    }

    const existing = await this.projectModel.findOne({ slug });
    if (existing) {
      throw new ConflictException(`Project with slug "${slug}" already exists`);
    }

    const allowedIps = parseAllowedIps(data.allowedIps || []);
    this.validateAllowedIps(allowedIps);

    const generated: GeneratedApiKey = generateApiKey();
    const apiKeyHash = hashApiKeySecret(
      generated.secret,
      this.config.apiKeyPepper,
    );

    const project = new this.projectModel({
      name,
      slug,
      description: data.description?.trim() || '',
      apiKeyId: generated.keyId,
      apiKeyHash,
      apiKeyEncrypted: this.encryptKey(generated.apiKey),
      enabled: true,
      allowedIps,
    });

    await project.save();

    return { project, rawApiKey: generated.apiKey };
  }

  async update(
    id: string,
    data: {
      name?: string;
      description?: string;
      allowedIps?: string | string[];
    },
  ): Promise<ProjectDocument> {
    const project = await this.projectModel.findById(id);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    if (data.name !== undefined) {
      const trimmed = data.name.trim();
      if (!trimmed) {
        throw new BadRequestException('Project name cannot be empty');
      }
      project.name = trimmed;
    }

    if (data.description !== undefined) {
      project.description = data.description.trim();
    }

    if (data.allowedIps !== undefined) {
      const allowedIps = parseAllowedIps(data.allowedIps);
      this.validateAllowedIps(allowedIps);
      project.allowedIps = allowedIps;
    }

    await project.save();

    const keysToInvalidate = [this.cache.buildKey('project', id)];
    if (project.apiKeyId) {
      keysToInvalidate.push(
        this.cache.buildKey('project-by-key-id', project.apiKeyId),
      );
    }
    await this.cache.invalidateMany(keysToInvalidate);

    return project;
  }

  async toggleEnabled(id: string): Promise<ProjectDocument> {
    const project = await this.projectModel.findById(id);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    project.enabled = !project.enabled;
    await project.save();

    const keysToInvalidate = [this.cache.buildKey('project', id)];
    if (project.apiKeyId) {
      keysToInvalidate.push(
        this.cache.buildKey('project-by-key-id', project.apiKeyId),
      );
    }
    await this.cache.invalidateMany(keysToInvalidate);

    return project;
  }

  async rotateApiKey(
    id: string,
  ): Promise<{ project: ProjectDocument; rawApiKey: string }> {
    const project = await this.projectModel.findById(id);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const oldKeyId = project.apiKeyId;
    const generated = generateApiKey();
    const apiKeyHash = hashApiKeySecret(
      generated.secret,
      this.config.apiKeyPepper,
    );

    project.apiKeyId = generated.keyId;
    project.apiKeyHash = apiKeyHash;
    project.apiKeyEncrypted = this.encryptKey(generated.apiKey);
    await project.save();

    const keysToInvalidate = [this.cache.buildKey('project', id)];
    if (oldKeyId) {
      keysToInvalidate.push(this.cache.buildKey('project-by-key-id', oldKeyId));
    }
    keysToInvalidate.push(
      this.cache.buildKey('project-by-key-id', generated.keyId),
    );

    await this.cache.invalidateMany(keysToInvalidate);

    return { project, rawApiKey: generated.apiKey };
  }

  private encryptKey(apiKey: string): string {
    return encryptSecret(apiKey, this.config.encryptionKey);
  }

  /**
   * The Project's full API key, for the admin to copy. Null when the key is
   * revoked, or was made before keys were kept (rotate it once to fix that).
   */
  async revealApiKey(id: string): Promise<{ apiKey: string | null; reason?: 'revoked' | 'not-kept' }> {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Project not found');
    const project = await this.projectModel.findById(id).select('+apiKeyEncrypted apiKeyId').lean().exec();
    if (!project) throw new NotFoundException('Project not found');
    if (!project.apiKeyId) return { apiKey: null, reason: 'revoked' };
    if (!project.apiKeyEncrypted) return { apiKey: null, reason: 'not-kept' };
    const apiKey = decryptSecret(project.apiKeyEncrypted, this.config.encryptionKey);
    // A stale copy (should not happen) must never be handed out as the current key
    if (!apiKey.startsWith(`dr_live_${project.apiKeyId}.`)) return { apiKey: null, reason: 'not-kept' };
    return { apiKey };
  }

  /** Whether the full key can be shown again (it was made after keys were kept). */
  async apiKeyKept(id: string): Promise<boolean> {
    const project = await this.projectModel.findById(id).select('+apiKeyEncrypted').lean().exec();
    return !!project?.apiKeyEncrypted;
  }

  async revokeApiKey(id: string): Promise<ProjectDocument> {
    const project = await this.projectModel.findById(id);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const oldKeyId = project.apiKeyId;
    project.apiKeyId = null;
    project.apiKeyHash = null;
    project.apiKeyEncrypted = null;
    await project.save();

    const keysToInvalidate = [this.cache.buildKey('project', id)];
    if (oldKeyId) {
      keysToInvalidate.push(this.cache.buildKey('project-by-key-id', oldKeyId));
    }
    await this.cache.invalidateMany(keysToInvalidate);

    return project;
  }

  async regenerateApiKey(
    id: string,
  ): Promise<{ project: ProjectDocument; rawApiKey: string }> {
    const project = await this.projectModel.findById(id);
    if (!project) {
      throw new NotFoundException('Project not found');
    }
    if (project.apiKeyId) {
      throw new BadRequestException(
        'Project already has an active API key; use Rotate instead',
      );
    }

    const generated = generateApiKey();
    const apiKeyHash = hashApiKeySecret(
      generated.secret,
      this.config.apiKeyPepper,
    );

    project.apiKeyId = generated.keyId;
    project.apiKeyHash = apiKeyHash;
    project.apiKeyEncrypted = this.encryptKey(generated.apiKey);
    await project.save();

    const keysToInvalidate = [
      this.cache.buildKey('project', id),
      this.cache.buildKey('project-by-key-id', generated.keyId),
    ];
    await this.cache.invalidateMany(keysToInvalidate);

    return { project, rawApiKey: generated.apiKey };
  }

  /** The Project's Services with their latest Deployment, for its page. */
  async findServicesSummary(projectId: string) {
    const oid = new Types.ObjectId(projectId);
    const db = this.projectModel.db;
    const services = await db
      .collection('services')
      .find({ projectId: oid }, { projection: { name: 1, slug: 1, repo: 1, domains: 1, runServerIds: 1 } })
      .sort({ name: 1 })
      .toArray();
    const latest = await db
      .collection('deployments')
      .aggregate([
        { $match: { serviceId: { $in: services.map((s) => s._id) } } },
        { $sort: { createdAt: -1 } },
        { $group: { _id: '$serviceId', id: { $first: '$_id' }, status: { $first: '$status' }, createdAt: { $first: '$createdAt' } } },
      ])
      .toArray();
    const byService = new Map(latest.map((l) => [l._id.toString(), l]));
    return services.map((s) => ({ ...s, latest: byService.get(s._id.toString()) ?? null }));
  }

  async delete(id: string): Promise<boolean> {
    const project = await this.projectModel.findById(id);
    if (!project) {
      return false;
    }
    // Services run on real servers; deleting them is a deliberate, separate step
    const serviceCount = await this.projectModel.db
      .collection('services')
      .countDocuments({ projectId: project._id });
    if (serviceCount > 0) {
      throw new ConflictException(
        `Delete its ${serviceCount} ${serviceCount === 1 ? 'Service' : 'Services'} first (stop them if they are running).`,
      );
    }

    const oldKeyId = project.apiKeyId;
    const projectObjectId = new Types.ObjectId(id);
    const typeIds = (
      await this.notificationTypeModel
        .find({ projectId: projectObjectId }, { _id: 1 })
        .lean()
        .exec()
    ).map((t) => t._id.toString());
    const integrationIds = (
      await this.integrationModel
        .find({ projectIds: projectObjectId }, { _id: 1 })
        .lean()
        .exec()
    ).map((i) => i._id.toString());

    // Children first, so a mid-way failure never leaves orphans behind a
    // deleted Project; the admin can simply retry the delete.
    await this.routeStore.deleteByProject(id);
    await this.notificationTypeModel
      .deleteMany({ projectId: projectObjectId })
      .exec();
    // The Message log holds recipients and bodies: it goes with the Project.
    await this.messageModel.deleteMany({ projectId: projectObjectId }).exec();
    // Integrations are shared, so they are unassigned rather than deleted.
    await this.integrationModel
      .updateMany(
        { projectIds: projectObjectId },
        { $pull: { projectIds: projectObjectId } },
      )
      .exec();
    await this.projectModel.findByIdAndDelete(id).exec();

    const keysToInvalidate = [
      this.cache.buildKey('project', id),
      this.cache.buildKey('types', id),
      ...typeIds.map((typeId) => this.routeStore.cacheKey(id, typeId)),
      ...integrationIds.map((integrationId) =>
        this.cache.buildKey('integration', integrationId),
      ),
    ];
    if (oldKeyId) {
      keysToInvalidate.push(this.cache.buildKey('project-by-key-id', oldKeyId));
    }
    await this.cache.invalidateMany(keysToInvalidate);

    return true;
  }

  async countAll(): Promise<{ total: number; enabled: number }> {
    const [total, enabled] = await Promise.all([
      this.projectModel.countDocuments().exec(),
      this.projectModel.countDocuments({ enabled: true }).exec(),
    ]);
    return { total, enabled };
  }
}
