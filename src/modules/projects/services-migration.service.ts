import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection, mongo } from 'mongoose';
import { ProjectsService } from './projects.service';

/**
 * One-time move of the old `services` collection into `projects.app` (a
 * Project now has at most one app). Runs on startup and is safe to repeat:
 *
 * - A Project's first Service becomes its app.
 * - Each further Service becomes a new Project named after it, with its own
 *   API key and no Notification Types or Routes.
 * - The app keeps the old naming key (`namespace` = old Project slug, `slug`
 *   = Service slug), so images, compose projects and server folders match the
 *   containers that already run.
 * - Deployments and nginx sites are repointed at the new Project.
 *
 * Each Service is marked `migratedTo` once done; when all are, the collection
 * is renamed to `services_premerge_<time>` as a backup (never deleted).
 */
/** A raw document from the old `services` collection. */
type MongoDoc = Record<string, any>;
type ObjectId = mongo.ObjectId;

@Injectable()
export class ServicesMigration implements OnApplicationBootstrap {
  private readonly logger = new Logger(ServicesMigration.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly projects: ProjectsService,
  ) {}

  async onApplicationBootstrap() {
    await this.run().catch((err) => this.logger.error(`Moving Services into Projects failed: ${(err as Error).message}`));
  }

  async run(): Promise<number> {
    const db = this.connection.db;
    if (!db) return 0;
    if ((await db.listCollections({ name: 'services' }, { nameOnly: true }).toArray()).length === 0) return 0;
    const services = db.collection('services');
    const pending = await services.find({ migratedTo: { $exists: false } }).sort({ createdAt: 1, _id: 1 }).toArray();
    for (const s of pending) {
      const target = await this.migrateOne(s);
      await db.collection('deployments').updateMany({ serviceId: s._id }, { $set: { projectId: target }, $unset: { serviceId: '' } });
      await db.collection('nginx_sites').updateMany({ serviceId: s._id }, { $set: { projectId: target }, $unset: { serviceId: '' } });
      // Last, so a crash before this point simply redoes the steps above
      await services.updateOne({ _id: s._id }, { $set: { migratedTo: target } });
      this.logger.log(`Service "${s.name}" (${s._id}) is now the app of Project ${target}`);
    }
    if ((await services.countDocuments({ migratedTo: { $exists: false } })) === 0) {
      const backup = `services_premerge_${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
      await services.rename(backup);
      this.logger.log(`Moved ${pending.length} Service(s) into Projects; the old collection is kept as ${backup}`);
    }
    return pending.length;
  }

  /** Puts one Service into a Project's app; returns that Project's id. */
  private async migrateOne(s: MongoDoc): Promise<ObjectId> {
    const projects = this.connection.db!.collection('projects');
    // Already done (a crash after setting the app, before marking the Service)
    const done = await projects.findOne({ 'app.legacyServiceId': s._id }, { projection: { _id: 1 } });
    if (done) return done._id;

    const owner = s.projectId ? await projects.findOne({ _id: s.projectId }) : null;
    const app = this.appOf(s, owner?.slug ?? null);

    if (owner && !owner.app) {
      const r = await projects.updateOne({ _id: owner._id, app: null }, { $set: { app: { ...app, namespace: owner.slug } } });
      if (r.modifiedCount === 1) return owner._id;
    }

    // Another app already took the Project (or the Project was deleted): a Project of its own
    const base = owner ? `${owner.slug}-${s.slug}` : String(s.slug);
    const slug = await this.freeSlug(base);
    const { project } = await this.projects.create({
      name: String(s.name),
      slug,
      description: owner ? `Deployed app, split from Project "${owner.name}" when Services were merged into Projects.` : '',
      allowedIps: owner?.allowedIps ?? [],
    });
    await projects.updateOne({ _id: project._id }, { $set: { app: { ...app, namespace: owner?.slug ?? slug } } });
    return project._id as unknown as ObjectId;
  }

  private appOf(s: MongoDoc, namespace: string | null) {
    return {
      namespace,
      slug: s.slug,
      legacyServiceId: s._id,
      repo: s.repo,
      extraRepos: s.extraRepos ?? [],
      build: s.build,
      runServerIds: s.runServerIds ?? [],
      composeSource: s.composeSource ?? 'panel',
      composePath: s.composePath ?? '',
      composeService: s.composeService ?? '',
      compose: s.compose ?? '',
      envFiles: s.envFiles ?? [],
      webhook: s.webhook ?? { enabled: false, id: null, secretEncrypted: null, watchPaths: [] },
      domains: s.domains ?? [],
      appPort: s.appPort ?? null,
      healthTimeoutSec: s.healthTimeoutSec ?? 60,
      keepImages: s.keepImages ?? 3,
      currentDeploymentId: s.currentDeploymentId ?? null,
      currentImageTag: s.currentImageTag ?? null,
      createdAt: s.createdAt ?? new Date(),
    };
  }

  private async freeSlug(base: string): Promise<string> {
    const clean = base.slice(0, 60).replace(/-+$/, '');
    for (let i = 1; i < 100; i++) {
      const slug = i === 1 ? clean : `${clean}-${i}`;
      if (!(await this.projects.findBySlug(slug))) return slug;
    }
    throw new Error(`No free Project slug for ${base}`);
  }
}
