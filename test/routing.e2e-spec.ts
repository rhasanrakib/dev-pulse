import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { createTestApp, loginAdmin, Agent } from './support/test-app';
import { RedisService } from '../src/modules/redis/redis.service';
import { ConfigCacheService } from '../src/modules/cache/config-cache.service';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { NotificationTypesService } from '../src/modules/notification-types/notification-types.service';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { RoutingService } from '../src/modules/routing/routing.service';
import {
  NotificationRoute,
  NotificationRouteDocument,
} from '../src/modules/routing/schemas/notification-route.schema';
import {
  NotificationType,
  NotificationTypeDocument,
} from '../src/modules/notification-types/schemas/notification-type.schema';
import { Project, ProjectDocument } from '../src/modules/projects/schemas/project.schema';
import {
  Integration,
  IntegrationDocument,
} from '../src/modules/integrations/schemas/integration.schema';

const PREFIX = 'E2E Routing ';
const SLUG = 'e2e-routing-alpha';
const OTHER_SLUG = 'e2e-routing-beta';

describe('Per-Project Routing Matrix & Cascade Deletions (E2E)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let csrf: string;
  let redis: RedisService;
  let cache: ConfigCacheService;
  let routing: RoutingService;
  let routeModel: Model<NotificationRouteDocument>;
  let typeModel: Model<NotificationTypeDocument>;
  let projectModel: Model<ProjectDocument>;
  let integrationModel: Model<IntegrationDocument>;

  let projectId: string;
  let otherProjectId: string;
  let apiKeyId: string;
  let deployType: string;
  let alertType: string;
  let foreignType: string;
  let discord: string;
  let slack: string;
  let disabledIntegration: string;
  let betaOnly: string;

  const routesKey = (p: string, t: string) => cache.buildKey('routes', p, t);
  const keyExists = async (key: string) =>
    (await redis.getClient().exists(key)) === 1;

  async function cleanup() {
    const projects = await projectModel.find({ slug: { $in: [SLUG, OTHER_SLUG] } });
    const ids = projects.map((p) => p._id);
    await routeModel.deleteMany({ projectId: { $in: ids } });
    await typeModel.deleteMany({ projectId: { $in: ids } });
    await projectModel.deleteMany({ _id: { $in: ids } });
    const integrations = await integrationModel.find({ name: { $regex: `^${PREFIX}` } });
    await routeModel.deleteMany({ integrationId: { $in: integrations.map((i) => i._id) } });
    await integrationModel.deleteMany({ name: { $regex: `^${PREFIX}` } });
  }

  async function toggle(
    typeId: string,
    integrationId: string,
    enabled: boolean,
    project = projectId,
  ) {
    return agent
      .post('/admin/routing/routes')
      .type('form')
      .send({
        projectId: project,
        notificationTypeId: typeId,
        integrationId,
        enabled: String(enabled),
        _csrf: csrf,
      });
  }

  async function cellState(typeId: string, integrationId: string) {
    const page = await agent.get(`/admin/routing?projectId=${projectId}`);
    const m = page.text.match(
      new RegExp(`data-cell="${typeId}:${integrationId}" data-route-enabled="(true|false)"`),
    );
    return m?.[1];
  }

  beforeAll(async () => {
    app = await createTestApp();
    ({ agent, csrf } = await loginAdmin(app));
    redis = app.get(RedisService);
    cache = app.get(ConfigCacheService);
    routing = app.get(RoutingService);
    routeModel = app.get(getModelToken(NotificationRoute.name));
    typeModel = app.get(getModelToken(NotificationType.name));
    projectModel = app.get(getModelToken(Project.name));
    integrationModel = app.get(getModelToken(Integration.name));

    await cleanup();

    const projects = app.get(ProjectsService);
    const types = app.get(NotificationTypesService);
    const integrations = app.get(IntegrationsService);

    const { project } = await projects.create({ name: `${PREFIX}Alpha`, slug: SLUG });
    projectId = project._id.toString();
    apiKeyId = project.apiKeyId!;
    const { project: other } = await projects.create({ name: `${PREFIX}Beta`, slug: OTHER_SLUG });
    otherProjectId = other._id.toString();

    deployType = (await types.create(projectId, { key: 'deploy.failed', name: 'Deploy failed' }))._id.toString();
    alertType = (await types.create(projectId, { key: 'alert.cpu', name: 'CPU alert' }))._id.toString();
    foreignType = (await types.create(otherProjectId, { key: 'other.type', name: 'Other' }))._id.toString();

    discord = (
      await integrations.create({
        name: `${PREFIX}Discord`,
        provider: 'discord',
        webhookUrl: 'https://discord.com/api/webhooks/1/routing-test',
        projectIds: [projectId],
      })
    )._id.toString();
    slack = (
      await integrations.create({
        name: `${PREFIX}Slack`,
        provider: 'slack',
        webhookUrl: 'https://hooks.slack.com/services/T1/B1/routing-test',
        // shared by both Projects
        projectIds: [projectId, otherProjectId],
      })
    )._id.toString();
    disabledIntegration = (
      await integrations.create({
        name: `${PREFIX}Muted`,
        provider: 'discord',
        webhookUrl: 'https://discord.com/api/webhooks/2/routing-muted',
        projectIds: [projectId],
      })
    )._id.toString();
    await integrations.toggleEnabled(disabledIntegration);
    betaOnly = (
      await integrations.create({
        name: `${PREFIX}BetaOnly`,
        provider: 'discord',
        webhookUrl: 'https://discord.com/api/webhooks/3/routing-beta',
        projectIds: [otherProjectId],
      })
    )._id.toString();
  });

  afterAll(async () => {
    redis.setFaultInjected(false);
    await cleanup();
    await app.close();
  });

  it('renders Types as rows and Integrations as columns, marking disabled Integrations', async () => {
    const res = await agent.get(`/admin/routing?projectId=${projectId}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('deploy.failed');
    expect(res.text).toContain('alert.cpu');
    expect(res.text).not.toContain('other.type');
    expect(res.text).toContain(`${PREFIX}Discord`);
    expect(res.text).toContain(`${PREFIX}Slack`);

    const mutedHeader = res.text.match(
      new RegExp(`data-integration-id="${disabledIntegration}">[\\s\\S]*?</th>`),
    )?.[0];
    expect(mutedHeader).toContain('Integration disabled');
    const activeHeader = res.text.match(
      new RegExp(`data-integration-id="${discord}">[\\s\\S]*?</th>`),
    )?.[0];
    expect(activeHeader).not.toContain('Integration disabled');

    // 2 types × 3 integrations, all off
    expect(res.text.match(/data-route-enabled="false"/g)?.length).toBeGreaterThanOrEqual(6);
    expect(res.text).not.toMatch(/onclick=/);
  });

  it('toggles each cell independently and persists to MongoDB', async () => {
    expect((await toggle(deployType, discord, true)).status).toBe(302);

    expect(await cellState(deployType, discord)).toBe('true');
    expect(await cellState(deployType, slack)).toBe('false');
    expect(await cellState(alertType, discord)).toBe('false');

    const route = await routeModel.findOne({
      projectId: new Types.ObjectId(projectId),
      notificationTypeId: new Types.ObjectId(deployType),
      integrationId: new Types.ObjectId(discord),
    });
    expect(route?.enabled).toBe(true);
    expect(route?.createdAt).toBeInstanceOf(Date);

    await toggle(alertType, slack, true);
    await toggle(deployType, discord, false);
    expect(await cellState(deployType, discord)).toBe('false');
    expect(await cellState(alertType, slack)).toBe('true');

    // unique (project, type, integration): toggling never duplicates
    await toggle(deployType, discord, true);
    expect(
      await routeModel.countDocuments({
        notificationTypeId: new Types.ObjectId(deployType),
        integrationId: new Types.ObjectId(discord),
      }),
    ).toBe(1);
  });

  it('rejects toggles without CSRF or with a Type from another Project', async () => {
    const noCsrf = await agent
      .post('/admin/routing/routes')
      .type('form')
      .send({ projectId, notificationTypeId: alertType, integrationId: discord, enabled: 'true' });
    expect(noCsrf.status).toBe(403);

    await toggle(foreignType, discord, true);
    const page = await agent.get(`/admin/routing?projectId=${projectId}`);
    expect(page.text).toContain('Notification Type not found for this Project');
    expect(
      await routeModel.countDocuments({ notificationTypeId: new Types.ObjectId(foreignType) }),
    ).toBe(0);
  });

  it("lists and routes only the Project's own Integrations", async () => {
    const alpha = await agent.get(`/admin/routing?projectId=${projectId}`);
    expect(alpha.text).not.toContain(`${PREFIX}BetaOnly`);

    const beta = await agent.get(`/admin/routing?projectId=${otherProjectId}`);
    expect(beta.text).toContain(`${PREFIX}BetaOnly`);
    expect(beta.text).toContain(`${PREFIX}Slack`); // shared
    expect(beta.text).not.toContain(`${PREFIX}Discord`);

    await toggle(deployType, betaOnly, true);
    const page = await agent.get(`/admin/routing?projectId=${projectId}`);
    expect(page.text).toContain('Integration is not assigned to this Project');
    expect(
      await routeModel.countDocuments({ integrationId: new Types.ObjectId(betaOnly) }),
    ).toBe(0);
  });

  it('unassigning a Project from an Integration deletes only that Project\'s Routes', async () => {
    expect((await toggle(foreignType, slack, true, otherProjectId)).status).toBe(302);
    expect(
      (await routing.resolveTargets(otherProjectId, foreignType)).map((i) => i.id),
    ).toEqual([slack]);
    await toggle(alertType, slack, true);

    // Edit form: Slack now belongs to Alpha only
    const res = await agent
      .post(`/admin/integrations/${slack}`)
      .type('form')
      .send({ name: `${PREFIX}Slack`, projectIds: [projectId], _csrf: csrf });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/admin/integrations');

    const doc = await integrationModel.findById(slack).lean();
    expect(doc!.projectIds.map(String)).toEqual([projectId]);
    expect(
      await routeModel.countDocuments({
        projectId: new Types.ObjectId(otherProjectId),
        integrationId: new Types.ObjectId(slack),
      }),
    ).toBe(0);
    expect(await keyExists(routesKey(otherProjectId, foreignType))).toBe(false);
    expect(await routing.resolveTargets(otherProjectId, foreignType)).toEqual([]);
    // Alpha's Route survives
    expect(await cellState(alertType, slack)).toBe('true');
    await toggle(alertType, slack, false);
  });

  it('rejects an Integration with no Projects selected', async () => {
    const res = await agent
      .post(`/admin/integrations/${slack}`)
      .type('form')
      .send({ name: `${PREFIX}Slack`, _csrf: csrf });
    expect(res.headers.location).toBe(`/admin/integrations/${slack}/edit`);
    const edit = await agent.get(`/admin/integrations/${slack}/edit`);
    expect(edit.text).toContain('Select at least one Project');
    const doc = await integrationModel.findById(slack).lean();
    expect(doc!.projectIds.map(String)).toEqual([projectId]);
  });

  it('assigns pre-existing Integrations to the Projects that route to them', async () => {
    const legacyId = new Types.ObjectId();
    await integrationModel.collection.insertOne({
      _id: legacyId,
      name: `${PREFIX}Legacy`,
      provider: 'slack',
      credentialsEncrypted: 'unused',
      config: {},
      enabled: true,
    });
    await routeModel.create({
      projectId: new Types.ObjectId(otherProjectId),
      notificationTypeId: new Types.ObjectId(foreignType),
      integrationId: legacyId,
      enabled: true,
    });

    expect(await app.get(IntegrationsService).assignLegacyIntegrations()).toBeGreaterThanOrEqual(1);
    const doc = await integrationModel.findById(legacyId).lean();
    expect(doc!.projectIds.map(String)).toEqual([otherProjectId]);
    // idempotent
    expect(await app.get(IntegrationsService).assignLegacyIntegrations()).toBe(0);
  });

  it('resolves eligible Integrations from the route cache and invalidates on toggle', async () => {
    // deploy.failed → discord (on); add a Route to the disabled Integration
    await toggle(deployType, disabledIntegration, true);
    await cache.invalidate(routesKey(projectId, deployType));

    const first = await routing.resolveTargets(projectId, deployType);
    expect(first.map((i) => i.id)).toEqual([discord]); // disabled Integration excluded

    const cached = JSON.parse(
      (await redis.getClient().get(routesKey(projectId, deployType)))!,
    );
    expect(cached.sort()).toEqual([discord, disabledIntegration].sort());

    // Cache hit: a Mongo change behind the cache's back is not observed
    await routeModel.updateMany(
      { notificationTypeId: new Types.ObjectId(deployType) },
      { $set: { enabled: false } },
    );
    expect((await routing.resolveTargets(projectId, deployType)).map((i) => i.id)).toEqual([discord]);
    await routeModel.updateMany(
      { notificationTypeId: new Types.ObjectId(deployType) },
      { $set: { enabled: true } },
    );

    // Admin toggle invalidates synchronously
    await toggle(deployType, slack, true);
    expect(await keyExists(routesKey(projectId, deployType))).toBe(false);
    const after = await routing.resolveTargets(projectId, deployType);
    expect(after.map((i) => i.id).sort()).toEqual([discord, slack].sort());

    // Disabling an Integration removes it from resolution immediately
    await agent
      .post(`/admin/integrations/${slack}/toggle`)
      .type('form')
      .send({ _csrf: csrf });
    expect((await routing.resolveTargets(projectId, deployType)).map((i) => i.id)).toEqual([discord]);
    await agent
      .post(`/admin/integrations/${slack}/toggle`)
      .type('form')
      .send({ _csrf: csrf });
  });

  it('surfaces a partial-failure warning when route cache invalidation fails', async () => {
    redis.setFaultInjected(true);
    await toggle(alertType, discord, true);
    redis.setFaultInjected(false);

    const page = await agent.get(`/admin/routing?projectId=${projectId}`);
    expect(page.text).toContain('Redis cache invalidation failed');
    expect(await cellState(alertType, discord)).toBe('true');
  });

  it('deleting a Notification Type cascades its Routes and route cache key', async () => {
    await routing.resolveTargets(projectId, alertType);
    expect(await keyExists(routesKey(projectId, alertType))).toBe(true);

    await agent
      .post(`/admin/projects/${projectId}/notification-types/${alertType}/delete`)
      .type('form')
      .send({ _csrf: csrf });

    expect(await typeModel.exists({ _id: alertType })).toBeNull();
    expect(
      await routeModel.countDocuments({ notificationTypeId: new Types.ObjectId(alertType) }),
    ).toBe(0);
    expect(await keyExists(routesKey(projectId, alertType))).toBe(false);
    expect(await keyExists(cache.buildKey('types', projectId))).toBe(false);
  });

  it('deleting an Integration cascades its Routes and every affected route cache key', async () => {
    await routing.resolveTargets(projectId, deployType);
    await app.get(IntegrationsService).findByIdCached(discord);
    expect(await keyExists(routesKey(projectId, deployType))).toBe(true);

    await agent
      .post(`/admin/integrations/${discord}/delete`)
      .type('form')
      .send({ _csrf: csrf });

    expect(await integrationModel.exists({ _id: discord })).toBeNull();
    expect(
      await routeModel.countDocuments({ integrationId: new Types.ObjectId(discord) }),
    ).toBe(0);
    expect(await keyExists(routesKey(projectId, deployType))).toBe(false);
    expect(await keyExists(cache.buildKey('integration', discord))).toBe(false);
    expect((await routing.resolveTargets(projectId, deployType)).map((i) => i.id)).toEqual([slack]);
  });

  it('deleting a Project cascades Types and Routes and clears all its cache keys', async () => {
    const projects = app.get(ProjectsService);
    await projects.findByIdCached(projectId);
    await projects.findCachedAuthByApiKeyId(apiKeyId);
    await app.get(NotificationTypesService).findCachedByProject(projectId);
    await routing.resolveTargets(projectId, deployType);

    const keys = [
      cache.buildKey('project', projectId),
      cache.buildKey('project-by-key-id', apiKeyId),
      cache.buildKey('types', projectId),
      routesKey(projectId, deployType),
    ];
    for (const k of keys) expect(await keyExists(k)).toBe(true);

    const res = await agent
      .post(`/admin/projects/${projectId}/delete`)
      .type('form')
      .send({ _csrf: csrf });
    expect(res.status).toBe(302);

    const pid = new Types.ObjectId(projectId);
    expect(await projectModel.exists({ _id: pid })).toBeNull();
    expect(await typeModel.countDocuments({ projectId: pid })).toBe(0);
    expect(await routeModel.countDocuments({ projectId: pid })).toBe(0);
    for (const k of keys) expect(await keyExists(k)).toBe(false);

    // Integrations are kept but no longer belong to the deleted Project
    const slackDoc = await integrationModel.findById(slack).lean();
    expect(slackDoc).not.toBeNull();
    expect(slackDoc!.projectIds.map(String)).not.toContain(projectId);
    expect(await keyExists(cache.buildKey('integration', slack))).toBe(false);

    // Other Projects are untouched
    expect(await typeModel.exists({ _id: foreignType })).not.toBeNull();
    const betaDoc = await integrationModel.findById(betaOnly).lean();
    expect(betaDoc!.projectIds.map(String)).toEqual([otherProjectId]);
  });
});
