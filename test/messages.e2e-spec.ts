import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { SMTPServer } from 'smtp-server';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  createTestApp,
  extractCsrf,
  loginAdmin,
  startWebhookServer,
  waitFor,
  type Agent,
} from './support/test-app';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import {
  Integration,
  IntegrationDocument,
} from '../src/modules/integrations/schemas/integration.schema';
import { Message, MessageDocument } from '../src/modules/messages/schemas/message.schema';
import { MessageQueue } from '../src/modules/messages/message-queue.service';

/**
 * Email and SMS through Dev Pulse: the API, Integration choice, delivery
 * over real SMTP and HTTP, the Message log, and the admin Compose page.
 */
const SLUG = 'e2e-messages';
const OTHER_SLUG = 'e2e-messages-other';
const PREFIX = 'E2E Messages ';
const KEY = 'e2e-msg';
const LONG = 30000;

interface Received {
  from: string;
  to: string[];
  raw: string;
}

/** A local SMTP server that records each envelope and raw message. */
async function startSmtpServer(auth?: { user: string; pass: string }) {
  const received: Received[] = [];
  const server = new SMTPServer({
    logger: false,
    secure: false,
    disabledCommands: auth ? ['STARTTLS'] : ['STARTTLS', 'AUTH'],
    authOptional: !auth,
    allowInsecureAuth: true,
    onAuth(a, _session, cb) {
      if (auth && a.username === auth.user && a.password === auth.pass) cb(null, { user: a.username });
      else cb(new Error('Invalid username or password'));
    },
    onData(stream, session, cb) {
      let raw = '';
      stream.on('data', (c: Buffer) => (raw += c.toString('utf8')));
      stream.on('end', () => {
        received.push({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
          to: session.envelope.rcptTo.map((r) => r.address),
          raw,
        });
        cb();
      });
    },
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.server.address() as AddressInfo;
  return {
    port,
    received,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

describe('Email & SMS Messages (E2E)', () => {
  let app: NestExpressApplication;
  let projects: ProjectsService;
  let integrations: IntegrationsService;
  let messageModel: Model<MessageDocument>;
  let integrationModel: Model<IntegrationDocument>;
  let smtpA: Awaited<ReturnType<typeof startSmtpServer>>;
  let smtpB: Awaited<ReturnType<typeof startSmtpServer>>;
  let gateway: Awaited<ReturnType<typeof startWebhookServer>>;
  const gatewayHeaders: Record<string, string | undefined>[] = [];
  let projectId: string;
  let apiKey: string;
  let otherApiKey: string;
  let smtpAId: string;
  let smtpBId: string;
  let smsId: string;
  let admin: { agent: Agent; csrf: string };
  const savedEnv = { ...process.env };

  const api = () => request(app.getHttpServer());
  /** The SMS gateway Integration's form fields, pointed at a gateway path. */
  const smsInput = (path: string) => ({
    name: `${PREFIX}SMS`,
    key: `${KEY}-sms`,
    smsUrl: `${gateway.baseUrl}/${path}/send`,
    smsMethod: 'POST',
    smsBodyType: 'json',
    smsParams: 'msisdn={to_digits}\ntext={message}\nsid={senderId}',
    smsHeaders: 'Authorization: Bearer {secret.API_TOKEN}',
    smsSenderId: 'SCHOOL',
    smsSuccessContains: 'SUCCESS',
    projectIds: [projectId],
  });
  const email = (body: object, key = apiKey) =>
    api().post('/api/v1/emails').set('Authorization', `Bearer ${key}`).send(body);
  const sms = (body: object, key = apiKey) =>
    api().post('/api/v1/sms').set('Authorization', `Bearer ${key}`).send(body);
  const finalStatus = (id: string, timeoutMs = 15000) =>
    waitFor(
      async () => {
        const m = await messageModel.findById(id).lean();
        return m && (m.status === 'sent' || m.status === 'failed') ? m : null;
      },
      { timeoutMs, intervalMs: 100 },
    );

  async function cleanup() {
    for (const slug of [SLUG, OTHER_SLUG, `${SLUG}-throwaway`]) {
      const p = await projects.findBySlug(slug);
      if (p) await projects.delete(p._id.toString());
    }
    const stale = await integrationModel.find({ name: { $regex: `^${PREFIX}` } });
    for (const i of stale) await integrations.delete(i._id.toString());
  }

  beforeAll(async () => {
    smtpA = await startSmtpServer({ user: 'school-a', pass: 's3cret-A' });
    smtpB = await startSmtpServer();
    gateway = await startWebhookServer({
      ok: (req, res) => {
        gatewayHeaders.push({ authorization: req.headers.authorization });
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"SUCCESS"}');
      },
      flaky: (_req, res) => res.writeHead(500).end(),
      bad: (_req, res) => res.writeHead(400).end('{"error":"invalid number"}'),
      quiet: (_req, res) => res.writeHead(200).end('{"status":"FAILED"}'),
    });

    app = await createTestApp({
      ALLOW_CUSTOM_WEBHOOK_HOSTS: 'true',
      EMAIL_MAX_BODY_BYTES: '65536',
      EMAIL_MAX_ATTACHMENT_BYTES: '32768',
      SMTP_TIMEOUT_MS: '5000',
    });
    projects = app.get(ProjectsService);
    integrations = app.get(IntegrationsService);
    messageModel = app.get(getModelToken(Message.name));
    integrationModel = app.get(getModelToken(Integration.name));
    await cleanup();

    const created = await projects.create({ name: `${PREFIX}School`, slug: SLUG });
    projectId = created.project._id.toString();
    apiKey = created.rawApiKey;
    const other = await projects.create({ name: `${PREFIX}Other`, slug: OTHER_SLUG });
    otherApiKey = other.rawApiKey;

    const smtp = (name: string, key: string, port: number, extra: object = {}) =>
      integrations.create({
        name: PREFIX + name,
        provider: 'smtp',
        key,
        smtpHost: '127.0.0.1',
        smtpPort: String(port),
        smtpSecurity: 'none',
        smtpFromEmail: `${key}@school.test`,
        smtpFromName: name,
        projectIds: [projectId],
        ...extra,
      });
    smtpAId = (await smtp('School A', `${KEY}-a`, smtpA.port, { smtpUsername: 'school-a', smtpPassword: 's3cret-A' }))._id.toString();
    smtpBId = (await smtp('School B', `${KEY}-b`, smtpB.port))._id.toString();

    smsId = (
      await integrations.create({ provider: 'sms_http', ...smsInput('ok'), smsSecrets: 'API_TOKEN=tok-123' })
    )._id.toString();

    admin = await loginAdmin(app);
  }, LONG);

  afterAll(async () => {
    await cleanup();
    await app.close();
    await Promise.all([smtpA.close(), smtpB.close(), gateway.close()]);
    process.env = savedEnv;
  });

  describe('email', () => {
    it('422s when the Project has no default and the request names none', async () => {
      const res = await email({ to: ['a@example.com'], subject: 'Hi', text: 'x' });
      expect(res.status).toBe(422);
      expect(res.body.message).toMatch(/No default Email Integration/);
    });

    it('sends through the named Integration with to, cc, bcc and attachments', async () => {
      const res = await email({
        integration: `${KEY}-a`,
        to: ['ana@example.com'],
        cc: ['cc@example.com'],
        bcc: ['hidden@example.com'],
        subject: 'Invoice 1102',
        text: 'Hello Ana',
        html: '<p>Hello <b>Ana</b></p>',
        attachments: [
          { filename: 'notes.txt', contentType: 'text/plain', content: b64('attached notes') },
          { filename: '../../etc/report.csv', contentType: 'text/csv', content: b64('a,b\n1,2') },
        ],
      });
      expect(res.status).toBe(202);
      expect(res.body).toEqual({ status: 'accepted', messageId: expect.any(String), integration: `${KEY}-a` });

      const m = await finalStatus(res.body.messageId);
      expect(m!.status).toBe('sent');
      expect(m!.sentAt).toBeTruthy();

      const got = smtpA.received.find((r) => r.raw.includes('Invoice 1102'))!;
      expect(got).toBeDefined();
      expect(got.from).toBe(`${KEY}-a@school.test`);
      expect(got.to.sort()).toEqual(['ana@example.com', 'cc@example.com', 'hidden@example.com']);
      expect(got.raw).toMatch(/^To: ana@example\.com/m);
      expect(got.raw).toMatch(/^Cc: cc@example\.com/m);
      expect(got.raw).not.toMatch(/^Bcc:/m);
      expect(got.raw).toContain(b64('attached notes'));
      expect(got.raw).toContain('notes.txt');
      expect(got.raw).not.toContain('../');

      // The log keeps metadata only; attachment bytes are never stored
      expect(m!.attachments.map((a) => a.filename)).toEqual(['notes.txt', 'report.csv']);
      expect(m!.attachments[0].size).toBe(Buffer.byteLength('attached notes'));
      expect(JSON.stringify(m)).not.toContain(b64('attached notes'));
    }, LONG);

    it('uses the Project default when no Integration is named', async () => {
      await projects.setMessagingDefaults(projectId, { email: smtpBId });
      const res = await email({ to: ['b@example.com'], subject: 'Via default', text: 'x' });
      expect(res.status).toBe(202);
      expect(res.body.integration).toBe(`${KEY}-b`);
      expect((await finalStatus(res.body.messageId))!.status).toBe('sent');
      expect(smtpB.received.some((r) => r.raw.includes('Via default'))).toBe(true);
      expect(smtpA.received.some((r) => r.raw.includes('Via default'))).toBe(false);
    }, LONG);

    it('rejects an unknown key, a wrong channel and an unassigned Integration', async () => {
      const unknown = await email({ integration: 'no-such-key', to: ['a@example.com'], subject: 's', text: 'x' });
      expect(unknown.status).toBe(404);

      const wrong = await email({ integration: `${KEY}-sms`, to: ['a@example.com'], subject: 's', text: 'x' });
      expect(wrong.status).toBe(422);

      const foreign = await email({ integration: `${KEY}-a`, to: ['a@example.com'], subject: 's', text: 'x' }, otherApiKey);
      expect(foreign.status).toBe(422);
    });

    it('validates addresses, subject and body', async () => {
      expect((await email({ to: ['not-an-email'], subject: 's', text: 'x' })).status).toBe(400);
      expect((await email({ to: ['a@example.com'], subject: 'two\nlines', text: 'x' })).status).toBe(400);
      expect((await email({ to: ['a@example.com'], subject: 's' })).status).toBe(400);
    });

    it('refuses executable attachments and oversized bodies', async () => {
      const exe = await email({
        to: ['a@example.com'], subject: 's', text: 'x',
        attachments: [{ filename: 'setup.exe', contentType: 'application/octet-stream', content: b64('MZ') }],
      });
      expect(exe.status).toBe(400);
      expect(JSON.stringify(exe.body)).toMatch(/setup\.exe/);

      const big = await email({
        to: ['a@example.com'], subject: 's', text: 'x',
        attachments: [{ filename: 'big.bin', contentType: 'application/octet-stream', content: 'A'.repeat(70000) }],
      });
      expect(big.status).toBe(413);
    });

    it('401s without a valid Project key', async () => {
      const none = await api().post('/api/v1/emails').send({ to: ['a@example.com'], subject: 's', text: 'x' });
      expect(none.status).toBe(401);
      const bad = await email({ to: ['a@example.com'], subject: 's', text: 'x' }, 'dr_live_nope');
      expect(bad.status).toBe(401);
    });
  });

  describe('SMS', () => {
    beforeAll(async () => {
      await projects.setMessagingDefaults(projectId, { email: smtpBId, sms: smsId });
    });

    it('creates one Message per number and renders the gateway request', async () => {
      gateway.reset();
      gatewayHeaders.length = 0;
      const res = await sms({ to: ['+8801711000001', '+8801711000002'], message: 'Your OTP is 4821' });
      expect(res.status).toBe(202);
      expect(res.body.messages).toHaveLength(2);
      expect(res.body.messages.map((m: any) => m.to)).toEqual(['+8801711000001', '+8801711000002']);

      for (const { messageId } of res.body.messages) {
        expect((await finalStatus(messageId))!.status).toBe('sent');
      }
      const bodies = gateway.receivedAt('/ok/send').map((r) => r.body);
      expect(bodies).toEqual(
        expect.arrayContaining([
          { msisdn: '8801711000001', text: 'Your OTP is 4821', sid: 'SCHOOL' },
          { msisdn: '8801711000002', text: 'Your OTP is 4821', sid: 'SCHOOL' },
        ]),
      );
      expect(gatewayHeaders.every((h) => h.authorization === 'Bearer tok-123')).toBe(true);
    }, LONG);

    it('rejects numbers that are not E.164', async () => {
      const res = await sms({ to: ['01711000000'], message: 'x' });
      expect(res.status).toBe(400);
    });

    it('fails permanently on a 4xx and when the success text is missing', async () => {
      for (const path of ['bad', 'quiet']) {
        await integrations.update(smsId, smsInput(path));
        const res = await sms({ to: ['+8801711000003'], message: `case ${path}` });
        expect(res.status).toBe(202);
        const m = await finalStatus(res.body.messages[0].messageId);
        expect(m!.status).toBe('failed');
        expect(m!.attempts).toBe(1);
      }
    }, LONG);

    it('keeps a 5xx queued for another attempt', async () => {
      await integrations.update(smsId, smsInput('flaky'));
      const res = await sms({ to: ['+8801711000004'], message: 'retry me' });
      const id = res.body.messages[0].messageId;
      const m = await waitFor(
        async () => {
          const doc = await messageModel.findById(id).lean();
          return doc && doc.attempts >= 1 && doc.status === 'queued' ? doc : null;
        },
        { timeoutMs: 15000, intervalMs: 100 },
      );
      expect(m!.error).toMatch(/Attempt 1 failed, retrying/);
      await app.get(MessageQueue).queue.remove(id);
    }, LONG);
  });

  describe('status and log', () => {
    it('returns status only, and only to the owning Project', async () => {
      const sent = await email({ integration: `${KEY}-a`, to: ['ana@example.com'], subject: 'Status check', text: 'secret body' });
      await finalStatus(sent.body.messageId);

      const mine = await api().get(`/api/v1/messages/${sent.body.messageId}`).set('Authorization', `Bearer ${apiKey}`);
      expect(mine.status).toBe(200);
      expect(mine.body).toMatchObject({ id: sent.body.messageId, channel: 'email', status: 'sent' });
      expect(JSON.stringify(mine.body)).not.toMatch(/ana@example\.com|secret body|Status check/);

      const theirs = await api().get(`/api/v1/messages/${sent.body.messageId}`).set('Authorization', `Bearer ${otherApiKey}`);
      expect(theirs.status).toBe(404);
    }, LONG);

    it('expires log entries through a TTL index', async () => {
      const indexes = await messageModel.collection.indexes();
      expect(indexes.find((i) => i.key.expiresAt === 1)).toMatchObject({ expireAfterSeconds: 0 });

      const m = await messageModel.findOne({ projectId }).lean();
      const days = (m!.expiresAt.getTime() - m!.createdAt.getTime()) / 86_400_000;
      expect(Math.round(days)).toBe(Number(process.env.MESSAGE_LOG_RETENTION_DAYS || 30));
    });
  });

  describe('admin', () => {
    it('lists Messages and shows HTML bodies escaped', async () => {
      const res = await email({
        integration: `${KEY}-a`, to: ['x@example.com'], subject: 'Escaping',
        html: '<p>hi</p><script>alert(1)</script>',
      });
      const list = await admin.agent.get(`/admin/messages?projectId=${projectId}`);
      expect(list.status).toBe(200);
      expect(list.text).toContain('Escaping');

      const show = await admin.agent.get(`/admin/messages/${res.body.messageId}`);
      expect(show.status).toBe(200);
      expect(show.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(show.text).not.toContain('<script>alert(1)');
    });

    it('sends an email with an uploaded file from Compose', async () => {
      const page = await admin.agent.get(`/admin/messages/new?channel=email&projectId=${projectId}`);
      expect(page.status).toBe(200);
      const csrf = extractCsrf(page.text);

      const res = await admin.agent
        .post('/admin/messages/email')
        .field('_csrf', csrf)
        .field('projectId', projectId)
        .field('integrationId', smtpAId)
        .field('to', 'compose@example.com, two@example.com')
        .field('subject', 'From Compose')
        .field('text', 'Sent by an admin')
        .attach('attachments', Buffer.from('compose file'), { filename: 'compose.txt', contentType: 'text/plain' });
      expect(res.status).toBe(302);
      const id = res.headers.location.split('/').pop()!;

      const m = await finalStatus(id);
      expect(m!.status).toBe('sent');
      expect(m!.source).toBe('admin');
      expect(m!.to).toEqual(['compose@example.com', 'two@example.com']);
      const got = smtpA.received.find((r) => r.raw.includes('From Compose'))!;
      expect(got.raw).toContain(b64('compose file'));
    }, LONG);

    it('rejects a Compose upload without a CSRF token', async () => {
      const res = await admin.agent
        .post('/admin/messages/email')
        .field('projectId', projectId)
        .field('integrationId', smtpAId)
        .field('to', 'a@example.com')
        .field('subject', 'No CSRF')
        .attach('attachments', Buffer.from('x'), { filename: 'x.txt', contentType: 'text/plain' });
      expect(res.status).toBe(403);
    });

    it('tests an SMTP Integration from its page', async () => {
      const page = await admin.agent.get(`/admin/integrations/${smtpAId}`);
      const res = await admin.agent
        .post(`/admin/integrations/${smtpAId}/test`)
        .type('form')
        .send({ _csrf: extractCsrf(page.text), recipient: 'probe@example.com' });
      expect(res.status).toBe(302);
      const after = await admin.agent.get(res.headers.location);
      expect(after.text).toContain('Test passed');
      expect(smtpA.received.some((r) => r.to.includes('probe@example.com'))).toBe(true);
    }, LONG);

    it('leaves Email and SMS Integrations out of the Routing Matrix', async () => {
      const page = await admin.agent.get(`/admin/routing?projectId=${projectId}`);
      expect(page.status).toBe(200);
      expect(page.text).not.toContain(`${PREFIX}School A`);
      expect(page.text).not.toContain(`${PREFIX}SMS`);
    });

    it('shows the Email & SMS panel on the Project page', async () => {
      const page = await admin.agent.get(`/admin/projects/${projectId}`);
      expect(page.text).toContain('id="messaging"');
      expect(page.text).toContain('/api/v1/emails');
      expect(page.text).toContain(`${KEY}-b`);
    });

    it('has no inline scripts or event handlers on the new pages', async () => {
      for (const url of ['/admin/messages', `/admin/messages/new?channel=email&projectId=${projectId}`, `/admin/messages/new?channel=sms&projectId=${projectId}`]) {
        const page = await admin.agent.get(url);
        expect(page.status).toBe(200);
        expect(page.text).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
        expect(page.text).not.toMatch(/\son[a-z]+=/i);
        expect(page.text).not.toMatch(/\sstyle=/i);
      }
    });
  });

  it('deleting a Project deletes its Messages', async () => {
    const throwaway = await projects.create({ name: `${PREFIX}Throwaway`, slug: `${SLUG}-throwaway` });
    const id = throwaway.project._id.toString();
    await integrations.update(smsId, { ...smsInput('ok'), projectIds: [projectId, id] });
    await projects.setMessagingDefaults(id, { sms: smsId });
    const sent = await sms({ to: ['+8801711000009'], message: 'bye' }, throwaway.rawApiKey);
    expect(sent.status).toBe(202);
    await finalStatus(sent.body.messages[0].messageId);
    expect(await messageModel.countDocuments({ projectId: id })).toBe(1);

    await projects.delete(id);
    expect(await messageModel.countDocuments({ projectId: id })).toBe(0);
  }, LONG);
});
