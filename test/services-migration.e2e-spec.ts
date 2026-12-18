import { NestExpressApplication } from '@nestjs/platform-express';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types, type Connection, type Model } from 'mongoose';
import { createTestApp, loginAdmin } from './support/test-app';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { ServicesMigration } from '../src/modules/projects/services-migration.service';
import { Project, type ProjectDocument } from '../src/modules/projects/schemas/project.schema';

/**
 * The one-time move of the old `services` collection into `projects.app`.
 * Other Services in the database (if any) are migrated too; the test only
 * looks at its own.
 */
const SLUG = 'e2e-mig';
const PREFIX = 'e2e-mig-';
const LONG = 60000;

describe('Moving Services into Projects (e2e)', () => {
  let app: NestExpressApplication;
  let connection: Connection;
  let projects: Model<ProjectDocument>;
  const ids = { api: new Types.ObjectId(), web: new Types.ObjectId(), orphan: new Types.ObjectId() };
  const deployIds = { api: new Types.ObjectId(), web: new Types.ObjectId() };
  const sitePath = `/etc/nginx/sites-available/${PREFIX}web.test`;

  const service = (id: Types.ObjectId, projectId: Types.ObjectId, slug: string, extra: Record<string, unknown> = {}) => ({
    _id: id,
    projectId,
    name: `${PREFIX}${slug}`,
    slug,
    repo: { url: 'git@github.com:jatri/school.git', branch: 'main', sshKeyId: new Types.ObjectId() },
    extraRepos: [],
    build: { serverId: new Types.ObjectId(), dockerfile: `apps/${slug}/Dockerfile`, context: '.' },
    runServerIds: [new Types.ObjectId()],
    composeSource: 'repo',
    composePath: '',
    composeService: slug,
    compose: 'services: {}',
    envFiles: [],
    webhook: { enabled: true, id: new Types.ObjectId().toString().padEnd(32, '0'), secretEncrypted: 'x', watchPaths: [`apps/${slug}/**`] },
    domains: [`${slug}.school.test`],
    appPort: 3001,
    healthTimeoutSec: 90,
    keepImages: 5,
    currentDeploymentId: null,
    currentImageTag: `devpulse/${SLUG}-${slug}:abc1234-000001`,
    createdAt: new Date(Date.now() - (slug === 'api' ? 2 : 1) * 60_000),
    ...extra,
  });

  const cleanup = async () => {
    const mine = await projects.find({ slug: { $regex: `^${SLUG}` } }).lean();
    await connection.collection('deployments').deleteMany({ _id: { $in: Object.values(deployIds) } });
    await connection.collection('nginx_sites').deleteMany({ path: sitePath });
    await projects.updateMany({ _id: { $in: mine.map((p) => p._id) } }, { $set: { app: null } });
    for (const p of mine) await app.get(ProjectsService).delete(p._id.toString());
    // Backups made by this test hold only its own Services
    const db = connection.db!;
    for (const c of await db.listCollections({ name: { $regex: '^services' } }, { nameOnly: true }).toArray()) {
      const coll = db.collection(c.name);
      const own = await coll.countDocuments({ name: { $regex: `^${PREFIX}` } });
      if (own > 0 && own === (await coll.countDocuments())) await coll.drop();
      else if (own > 0) await coll.deleteMany({ name: { $regex: `^${PREFIX}` } });
    }
  };

  beforeAll(async () => {
    app = await createTestApp();
    await loginAdmin(app);
    connection = app.get(getConnectionToken());
    projects = app.get(getModelToken(Project.name));
    await cleanup();
  }, LONG);

  afterAll(async () => {
    await cleanup();
    await app.close();
  }, LONG);

  it("puts a Project's first Service in it, gives the others their own Project, and keeps names and history", async () => {
    const { project } = await app.get(ProjectsService).create({ name: `${PREFIX}School`, slug: SLUG, allowedIps: ['10.0.0.0/8'] });
    const db = connection.db!;
    await db.collection('services').insertMany([
      service(ids.api, project._id as Types.ObjectId, 'api'),
      service(ids.web, project._id as Types.ObjectId, 'web'),
      service(ids.orphan, new Types.ObjectId(), `${SLUG}-orphan`),
    ] as any[]);
    await db.collection('deployments').insertMany([
      { _id: deployIds.api, serviceId: ids.api, projectId: project._id, status: 'succeeded', trigger: 'manual', createdAt: new Date() },
      { _id: deployIds.web, serviceId: ids.web, projectId: project._id, status: 'succeeded', trigger: 'manual', createdAt: new Date() },
    ]);
    await db.collection('nginx_sites').insertOne({ serverId: new Types.ObjectId(), path: sitePath, serviceId: ids.web });

    expect(await app.get(ServicesMigration).run()).toBeGreaterThanOrEqual(3);

    // The first Service is now the Project's app, under its old names
    const school = (await projects.findById(project._id).lean())!;
    expect(school.app).toMatchObject({
      namespace: SLUG, slug: 'api', composeService: 'api', healthTimeoutSec: 90, keepImages: 5,
      currentImageTag: `devpulse/${SLUG}-api:abc1234-000001`, domains: ['api.school.test'],
    });
    expect(String(school.app!.legacyServiceId)).toBe(String(ids.api));
    expect(school.allowedIps).toEqual(['10.0.0.0/8']);

    // The second one is a Project of its own, still named devpulse-<old project>-web on the servers
    const web = (await projects.findOne({ 'app.legacyServiceId': ids.web }).lean())!;
    expect(web).toMatchObject({ name: `${PREFIX}web`, slug: `${SLUG}-web`, allowedIps: ['10.0.0.0/8'], enabled: true });
    expect(web.app).toMatchObject({ namespace: SLUG, slug: 'web', webhook: { enabled: true, watchPaths: ['apps/web/**'] } });
    expect(web.apiKeyId).toBeTruthy();

    // A Service whose Project was deleted gets a Project too
    const orphan = (await projects.findOne({ 'app.legacyServiceId': ids.orphan }).lean())!;
    expect(orphan.slug).toBe(`${SLUG}-orphan`);
    expect(orphan.app).toMatchObject({ namespace: `${SLUG}-orphan`, slug: `${SLUG}-orphan` });

    // History follows the app
    const d = await db.collection('deployments').find({ _id: { $in: [deployIds.api, deployIds.web] } }).toArray();
    expect(String(d.find((x) => String(x._id) === String(deployIds.api))!.projectId)).toBe(String(project._id));
    expect(String(d.find((x) => String(x._id) === String(deployIds.web))!.projectId)).toBe(String(web._id));
    expect(d.every((x) => !('serviceId' in x))).toBe(true);
    const site = (await db.collection('nginx_sites').findOne({ path: sitePath }))!;
    expect(String(site.projectId)).toBe(String(web._id));
    expect('serviceId' in site).toBe(false);

    // The old collection is kept as a backup, not deleted
    expect(await db.listCollections({ name: 'services' }).toArray()).toHaveLength(0);
    const backups = await db.listCollections({ name: { $regex: '^services_premerge_' } }, { nameOnly: true }).toArray();
    expect(backups.length).toBeGreaterThan(0);

    // Running again changes nothing
    expect(await app.get(ServicesMigration).run()).toBe(0);
    expect(await projects.countDocuments({ 'app.legacyServiceId': { $in: Object.values(ids) } })).toBe(3);
  }, LONG);
});
