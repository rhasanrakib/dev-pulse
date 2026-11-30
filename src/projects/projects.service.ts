import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Project, ProjectDocument } from './schemas/project.schema';
import { AppConfigService } from '../config/app-config.service';
import { ConfigCacheService } from '../cache/config-cache.service';
import {
  generateApiKey,
  hashApiKeySecret,
  GeneratedApiKey,
} from './utils/api-key.util';
import { parseAllowedIps, isValidIpOrCidr } from './utils/ip-matcher';

export interface CachedProjectAuth {
  id: string;
  name: string;
  slug: string;
  apiKeyId: string | null;
  apiKeyHash: string | null;
  enabled: boolean;
  allowedIps: string[];
}

@Injectable()
export class ProjectsService {
  constructor(
    @InjectModel(Project.name)
    private readonly projectModel: Model<ProjectDocument>,
    private readonly config: AppConfigService,
    private readonly cache: ConfigCacheService,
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

  async findByIdCached(id: string): Promise<CachedProjectAuth | null> {
    const cacheKey = this.cache.buildKey('project', id);
    return this.cache.getOrSet(
      cacheKey,
      async () => {
        const project = await this.findById(id);
        if (!project) return null as any;
        return {
          id: project._id.toString(),
          name: project.name,
          slug: project.slug,
          apiKeyId: project.apiKeyId,
          apiKeyHash: project.apiKeyHash,
          enabled: project.enabled,
          allowedIps: project.allowedIps || [],
        };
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
        return {
          id: project._id.toString(),
          name: project.name,
          slug: project.slug,
          apiKeyId: project.apiKeyId,
          apiKeyHash: project.apiKeyHash,
          enabled: project.enabled,
          allowedIps: project.allowedIps || [],
        };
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

  async revokeApiKey(id: string): Promise<ProjectDocument> {
    const project = await this.projectModel.findById(id);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const oldKeyId = project.apiKeyId;
    project.apiKeyId = null;
    project.apiKeyHash = null;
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
    await project.save();

    const keysToInvalidate = [
      this.cache.buildKey('project', id),
      this.cache.buildKey('project-by-key-id', generated.keyId),
    ];
    await this.cache.invalidateMany(keysToInvalidate);

    return { project, rawApiKey: generated.apiKey };
  }

  async delete(id: string): Promise<boolean> {
    const project = await this.projectModel.findById(id);
    if (!project) {
      return false;
    }

    const oldKeyId = project.apiKeyId;
    await this.projectModel.findByIdAndDelete(id).exec();

    const keysToInvalidate = [this.cache.buildKey('project', id)];
    if (oldKeyId) {
      keysToInvalidate.push(this.cache.buildKey('project-by-key-id', oldKeyId));
    }
    await this.cache.invalidateMany(keysToInvalidate);

    return true;
  }
}
