import type { AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createTestApp, startWebhookServer, waitFor } from './support/test-app';
import {
  DevRelayClient,
  DevRelayModule,
} from '../examples/nestjs-client/devrelay.client';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { NotificationTypesService } from '../src/modules/notification-types/notification-types.service';
import { RoutingService } from '../src/modules/routing/routing.service';
import { Project, ProjectDocument } from '../src/modules/projects/schemas/project.schema';
import {
  Integration,
  IntegrationDocument,
} from '../src/modules/integrations/schemas/integration.schema';

const SLUG = 'e2e-client-example';
const PREFIX = 'E2E Client ';

/** Proves the README's NestJS client example works against a live DevRelay. */
describe('README NestJS client example (E2E)', () => {
  let app: NestExpressApplication;
  let webhook: Awaited<ReturnType<typeof startWebhookServer>>;
  let baseUrl: string;
  let apiKey: string;
  let projectId: string;
  let projectModel: Model<ProjectDocument>;
  let integrationModel: Model<IntegrationDocument>;

  async function clientWith(key: string) {
    const mod = await Test.createTestingModule({
      imports: [DevRelayModule.forRoot({ baseUrl, apiKey: key })],
    }).compile();
    return mod.get(DevRelayClient);
  }

  async function cleanup() {
    for (const p of await projectModel.find({ slug: SLUG })) {
      await app.get(ProjectsService).delete(p._id.toString());
    }
    for (const i of await integrationModel.find({ name: { $regex: `^${PREFIX}` } })) {
      await app.get(IntegrationsService).delete(i._id.toString());
    }
  }

  beforeAll(async () => {
    webhook = await startWebhookServer();
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    projectModel = app.get(getModelToken(Project.name));
    integrationModel = app.get(getModelToken(Integration.name));
    await cleanup();

    const created = await app
      .get(ProjectsService)
      .create({ name: `${PREFIX}Payments`, slug: SLUG });
    apiKey = created.rawApiKey;
    projectId = created.project._id.toString();
  }, 30000);

  afterAll(async () => {
    await cleanup();
    await app.close();
    await webhook.close();
  }, 30000);

  it('registers a type, sends unrouted (queued 0), then delivers once routed', async () => {
    const client = await clientWith(apiKey);

    expect(await client.registerType('payment.failed', 'Payment failed')).toBe(true);
    expect(await client.registerType('payment.failed', 'Payment failed')).toBe(true); // idempotent

    const unrouted = await client.notify({
      type: 'payment.failed',
      title: 'Card declined',
      message: 'Order 1234 could not be charged',
    });
    expect(unrouted).toEqual({
      status: 'accepted',
      queued: 0,
      message: 'No enabled delivery routes',
    });

    // Admin wires the type to a Discord Integration
    const integration = await app.get(IntegrationsService).create({
      name: `${PREFIX}Payments Discord`,
      provider: 'discord',
      webhookUrl: `${webhook.baseUrl}/payments`,
      projectIds: [projectId],
    });
    const type = (await app.get(NotificationTypesService).findByProject(projectId))[0];
    await app
      .get(RoutingService)
      .setRoute(projectId, type._id.toString(), integration._id.toString(), true);

    const routed = await client.notify({
      type: 'payment.failed',
      title: 'Card declined',
      message: 'Order 1234 could not be charged',
      priority: 'high',
      metadata: { orderId: 1234, retryable: false },
    });
    expect(routed).toEqual({ status: 'accepted', queued: 1 });
    await waitFor(() => webhook.receivedAt('/payments').length === 1);
    expect(webhook.receivedAt('/payments')[0].body.embeds[0].title).toBe('Card declined');
  }, 30000);

  it('returns null instead of throwing on rejection or an unreachable server', async () => {
    const badKey = await clientWith('dr_live_doesnotexist.nope');
    expect(
      await badKey.notify({ type: 'payment.failed', title: 't', message: 'm' }),
    ).toBeNull();

    const good = await clientWith(apiKey);
    // Unknown keys are auto-registered now; an invalid key is still rejected (400)
    expect(await good.notify({ type: 'Not A Valid Key!', title: 't', message: 'm' })).toBeNull();

    const mod = await Test.createTestingModule({
      imports: [
        DevRelayModule.forRoot({ baseUrl: 'http://127.0.0.1:1', apiKey, timeoutMs: 500 }),
      ],
    }).compile();
    expect(
      await mod.get(DevRelayClient).notify({ type: 'payment.failed', title: 't', message: 'm' }),
    ).toBeNull();
  });

  it('reports email and SMS rejections with the reason instead of throwing', async () => {
    const client = await clientWith(apiKey);
    // This Project has no Email or SMS Integration, so there is no default
    const email = await client.sendEmail({
      to: ['a@example.com'],
      subject: 'Hi',
      text: 'x',
      attachments: [{ filename: 'a.txt', contentType: 'text/plain', content: Buffer.from('hello') }],
    });
    expect(email).toMatchObject({ ok: false, status: 422, error: expect.stringMatching(/No default Email Integration/) });

    const sms = await client.sendSms({ to: ['not-a-number'], message: 'x' });
    expect(sms).toMatchObject({ ok: false, status: 400 });

    expect(await client.getMessage('6650aaaaaaaaaaaaaaaaaaaa')).toBeNull();
  });
});
