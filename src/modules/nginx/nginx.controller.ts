import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { AppConfigService } from '../config/app-config.service';
import { ServersService } from '../servers/servers.service';
import { ServicesService } from '../services/services.service';
import { NginxService } from './nginx.service';
import { NginxOpsService, OP_END } from './nginx-ops.service';
import { findTemplate, NGINX_TEMPLATES, renderNginxTemplate, templateValuesError } from './nginx-templates';
import { certbot, certificateHealth } from '../../common/methods/certbot';
import { splitList } from '../../common/methods/deploy-validators';
import { openEventStream } from '../../common/methods/event-stream';
import { checked, errorText, pageLocals, redirectWithSession, session, setFlash, str } from '../../common/methods/admin-page';
import type { NginxChangeResult } from './interfaces/nginx-site.interface';
import type { NginxTemplateKey, NginxTemplateValues } from './interfaces/nginx-template.interface';
import { Area } from '../../common/decorators/area.decorator';

const BLOCK_MS = 2000;

/** The result of the last change, shown once on the next page. */
interface ResultNote {
  ok: boolean;
  title: string;
  output: string;
  restored?: boolean;
  reloaded?: boolean;
}

function setResult(req: Request, title: string, r: NginxChangeResult) {
  const note: ResultNote = { ok: r.ok, title, output: r.output, restored: r.restored, reloaded: r.reloaded };
  session(req).nginxResult = note;
}

function takeResult(req: Request): ResultNote | null {
  const s = session(req);
  const r = s?.nginxResult ?? null;
  if (s?.nginxResult) delete s.nginxResult;
  return r;
}

function adminName(req: Request): string {
  return (session(req)?.adminUser?.name || session(req)?.adminUser?.email || 'admin');
}

function templateValues(body: any): NginxTemplateValues {
  return {
    domains: str(body.domains),
    port: str(body.port),
    root: str(body.root),
    target: str(body.target),
    maxBodySize: str(body.maxBodySize) || '10m',
  };
}

@Controller('admin/nginx')
@Area('network')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class NginxController {
  constructor(
    private readonly nginx: NginxService,
    private readonly ops: NginxOpsService,
    private readonly servers: ServersService,
    private readonly services: ServicesService,
    private readonly config: AppConfigService,
  ) {}

  @Get()
  async list(@Req() req: Request, @Res() res: Response, @Query('serverId') serverIdRaw?: string) {
    const allServers = await this.servers.findAll();
    const serverId = allServers.some((s) => s._id.toString() === serverIdRaw) ? serverIdRaw! : '';
    const [sites, certs, services] = await Promise.all([
      this.nginx.findSites({ serverId }),
      this.nginx.findCertificates({ serverId }),
      this.services.findAll(),
    ]);
    const shown = serverId ? allServers.filter((s) => s._id.toString() === serverId) : allServers;
    const now = new Date();
    const groups = shown.map((server) => {
      const id = server._id.toString();
      const serverCerts = certs
        .filter((c) => c.serverId.toString() === id)
        .map((c) => ({ ...c, health: certificateHealth(c.expiresAt, now) }));
      const certFor = (domains: string[]) => serverCerts.find((c) => domains.some((d) => c.domains.includes(d))) ?? null;
      return {
        server,
        sites: sites.filter((s) => s.serverId.toString() === id).map((s) => ({ ...s, cert: certFor(s.serverNames) })),
        certs: serverCerts,
      };
    });
    const servicesById = Object.fromEntries(services.map((s) => [s._id.toString(), s]));
    return res.render('admin/nginx/index', {
      ...pageLocals(req, 'Nginx', 'nginx'),
      allServers,
      serverId,
      groups,
      servicesById,
      result: takeResult(req),
      certbotEmail: this.config.certbotEmail ?? '',
    });
  }

  @Post('scan')
  async scan(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const serverId = str(body.serverId);
    try {
      const results = serverId ? [await this.nginx.scan(serverId)] : await this.nginx.scanAll();
      const failed = results.filter((r) => !r.ok);
      if (results.length === 0) setFlash(req, { warning: 'No connected server to scan. Add a server and confirm its host key first.' });
      else if (failed.length === 0) {
        const sites = results.reduce((n, r) => n + r.sites, 0);
        const certs = results.reduce((n, r) => n + r.certificates, 0);
        setFlash(req, { success: `Scanned ${results.length === 1 ? results[0].server : `${results.length} servers`}: ${sites} ${sites === 1 ? 'file' : 'files'}, ${certs} ${certs === 1 ? 'certificate' : 'certificates'}.` });
      } else {
        setFlash(req, { warning: failed.map((r) => `${r.server}: ${r.error}`).join(' · ') });
      }
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The scan failed.') });
    }
    return redirectWithSession(req, res, serverId ? `/admin/nginx?serverId=${encodeURIComponent(serverId)}` : '/admin/nginx');
  }

  // ---- New site ----

  private async renderNew(req: Request, res: Response, form: Record<string, any>, extra: Record<string, unknown> = {}) {
    const servers = await this.servers.findConnected();
    const server = servers.find((s) => s._id.toString() === form.serverId) ?? null;
    const dirs = this.nginx.newSiteDirs(server?.nginxScan?.dirs);
    return res.status(200).render('admin/nginx/new', {
      ...pageLocals(req, 'New nginx site', 'nginx'),
      servers,
      server,
      dirs,
      templates: NGINX_TEMPLATES,
      form: { ...form, dir: dirs.includes(form.dir) ? form.dir : dirs[0] ?? '/etc/nginx/sites-available' },
      preview: null,
      result: null,
      formError: null,
      ...extra,
    });
  }

  @Get('new')
  async newForm(@Req() req: Request, @Res() res: Response, @Query() query: Record<string, string>) {
    const service = query.serviceId ? await this.services.findById(query.serviceId) : null;
    const serverId = str(query.serverId) || (service?.runServerIds[0]?.toString() ?? '');
    const domains = service?.domains.join(' ') ?? '';
    return this.renderNew(req, res, {
      serverId,
      serviceId: service?._id.toString() ?? '',
      template: findTemplate(str(query.template)) ? query.template : 'proxy',
      fileName: service?.domains[0] ?? '',
      enable: true,
      domains,
      port: service?.appPort ? String(service.appPort) : '',
      root: '/var/www/html',
      target: '',
      maxBodySize: '10m',
    });
  }

  @Post('new')
  async create(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const template = findTemplate(str(body.template)) ?? NGINX_TEMPLATES[0];
    const values = templateValues(body);
    const form = {
      serverId: str(body.serverId),
      serviceId: str(body.serviceId),
      template: template.key,
      dir: str(body.dir),
      fileName: str(body.fileName).trim() || splitList(values.domains ?? '')[0] || '',
      enable: checked(body.enable),
      ...values,
    };
    // Changing the template or a value after a preview renders the template again
    const action = str(body.action);
    const edited = str(body.content);
    if (action === 'preview' || !edited.trim()) {
      const error = templateValuesError(template, values);
      if (error) return this.renderNew(req, res, form, { formError: error });
      const preview = renderNginxTemplate(template.key as NginxTemplateKey, values);
      if (action === 'preview') return this.renderNew(req, res, form, { preview });
      body.content = preview;
    }
    try {
      if (!form.serverId) throw new Error('Choose a server');
      const result = await this.nginx.create({
        serverId: form.serverId,
        dir: form.dir,
        fileName: form.fileName,
        content: str(body.content),
        enable: form.enable,
      });
      if (!result.ok) {
        return this.renderNew(req, res, form, {
          preview: str(body.content),
          result: { ok: false, title: 'nginx -t failed: the file was not kept', output: result.output, restored: true },
        });
      }
      const site = (await this.nginx.findSites({ serverId: form.serverId })).find((s) => s.path === result.path);
      setResult(req, `Created ${result.path}`, result);
      return redirectWithSession(req, res, site ? `/admin/nginx/sites/${site._id}` : `/admin/nginx?serverId=${form.serverId}`);
    } catch (err) {
      return this.renderNew(req, res, form, {
        preview: str(body.content),
        formError: err instanceof Error && !('getStatus' in err) ? err.message : errorText(err, 'The site could not be created.'),
      });
    }
  }

  // ---- One site ----

  @Get('sites/:id')
  async show(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const site = await this.nginx.findSite(id);
    if (!site) {
      setFlash(req, { error: 'Nginx site not found. Scan the server again.' });
      return redirectWithSession(req, res, '/admin/nginx');
    }
    const [server, service, certs] = await Promise.all([
      this.servers.findById(site.serverId),
      site.serviceId ? this.services.findById(site.serviceId.toString()) : null,
      this.nginx.findCertificates({ serverId: site.serverId.toString() }),
    ]);
    const s = session(req);
    const draft = s?.nginxDraft?.siteId === id ? s.nginxDraft.content : null;
    if (s?.nginxDraft) delete s.nginxDraft;
    const now = new Date();
    const siteCerts = certs
      .filter((c) => c.domains.some((d) => site.serverNames.includes(d)))
      .map((c) => ({ ...c, health: certificateHealth(c.expiresAt, now) }));
    const issuable = site.serverNames.filter((d) => !d.startsWith('*.') && !d.startsWith('~') && d.includes('.'));
    return res.render('admin/nginx/show', {
      ...pageLocals(req, site.name, 'nginx'),
      site,
      server,
      service,
      certs: siteCerts,
      issuable,
      content: draft ?? site.content ?? '',
      result: takeResult(req),
      certbotEmail: this.config.certbotEmail ?? '',
    });
  }

  private async siteChange(req: Request, res: Response, id: string, title: string, fn: () => Promise<NginxChangeResult>, after?: string) {
    try {
      const result = await fn();
      setResult(req, result.ok ? title : `nginx -t failed: ${title.toLowerCase()} was undone`, result);
      if (result.ok && after) return redirectWithSession(req, res, after);
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The change could not be made.') });
    }
    return redirectWithSession(req, res, `/admin/nginx/sites/${id}`);
  }

  @Post('sites/:id')
  async save(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    const content = str(body.content);
    try {
      const result = await this.nginx.save(id, content);
      setResult(req, result.ok ? 'Saved' : 'nginx -t failed: your change was undone', result);
      // Keep the edit so it can be fixed instead of typed again
      if (!result.ok) session(req).nginxDraft = { siteId: id, content };
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The file could not be saved.') });
      session(req).nginxDraft = { siteId: id, content };
    }
    return redirectWithSession(req, res, `/admin/nginx/sites/${id}`);
  }

  @Post('sites/:id/enable')
  enable(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.siteChange(req, res, id, 'Enabled', () => this.nginx.setEnabled(id, true));
  }

  @Post('sites/:id/disable')
  disable(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.siteChange(req, res, id, 'Disabled', () => this.nginx.setEnabled(id, false));
  }

  @Post('sites/:id/delete')
  async remove(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const site = await this.nginx.findSite(id);
    const back = site ? `/admin/nginx?serverId=${site.serverId}` : '/admin/nginx';
    return this.siteChange(req, res, id, `Deleted ${site?.path ?? 'the file'}`, () => this.nginx.delete(id), back);
  }

  // ---- Certbot ----

  private async startOp(req: Request, res: Response, serverId: string, title: string, build: (useSudo: boolean) => string, back: string) {
    try {
      const server = await this.servers.getById(serverId);
      const op = await this.ops.start(serverId, title, build(server.useSudo), adminName(req));
      return redirectWithSession(req, res, `/admin/nginx/ops/${op.id}`);
    } catch (err) {
      setFlash(req, { error: err instanceof Error && !('getStatus' in err) ? err.message : errorText(err, 'certbot could not be started.') });
      return redirectWithSession(req, res, back);
    }
  }

  @Post('certificates/issue')
  async issue(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const serverId = str(body.serverId);
    const domains = splitList(str(body.domains));
    const email = str(body.email).trim() || this.config.certbotEmail || '';
    const back = str(body.siteId) ? `/admin/nginx/sites/${str(body.siteId)}` : `/admin/nginx?serverId=${serverId}`;
    return this.startOp(req, res, serverId, `Get a certificate for ${domains.join(', ')}`,
      (useSudo) => certbot.issue(useSudo, domains, email, checked(body.redirect)), back);
  }

  @Post('certificates/:id/renew')
  async renew(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    const cert = await this.nginx.findCertificate(id);
    if (!cert) return redirectWithSession(req, res, '/admin/nginx');
    const dryRun = checked(body.dryRun);
    return this.startOp(req, res, cert.serverId.toString(), `${dryRun ? 'Test renewal of' : 'Renew'} ${cert.name}`,
      (useSudo) => certbot.renew(useSudo, cert.name, dryRun), `/admin/nginx?serverId=${cert.serverId}`);
  }

  @Post('certificates/:id/delete')
  async deleteCert(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const cert = await this.nginx.findCertificate(id);
    if (!cert) return redirectWithSession(req, res, '/admin/nginx');
    return this.startOp(req, res, cert.serverId.toString(), `Delete certificate ${cert.name}`,
      (useSudo) => certbot.delete(useSudo, cert.name), `/admin/nginx?serverId=${cert.serverId}`);
  }

  @Get('ops/:id')
  async op(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const op = await this.ops.get(id);
    if (!op) {
      setFlash(req, { error: 'That certbot run is no longer kept (runs are kept for a day).' });
      return redirectWithSession(req, res, '/admin/nginx');
    }
    return res.render('admin/nginx/op', { ...pageLocals(req, op.title, 'nginx'), op });
  }

  @Get('ops/:id/stream')
  async opStream(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const op = await this.ops.get(id);
    if (!op) return res.status(404).end();
    const sse = openEventStream(res);
    if (op.status !== 'running') {
      sse.send('log', { text: await this.ops.output(id), replace: true });
      sse.send('end', {});
      return sse.end();
    }
    let closed = false;
    const reader = this.ops.reader();
    req.on('close', () => {
      closed = true;
      reader.disconnect();
    });
    let lastId = '0';
    try {
      while (!closed) {
        const entries = await this.ops.read(reader, id, lastId, BLOCK_MS).catch(() => null);
        if (closed) break;
        if (entries === null) {
          await new Promise((r) => setTimeout(r, BLOCK_MS));
          continue;
        }
        let ended = false;
        for (const e of entries) {
          lastId = e.id;
          if (e.text === OP_END) ended = true;
          else sse.send('log', { text: e.text });
        }
        // The run's process stopped without writing the end marker
        if (!ended && entries.length === 0 && (await this.ops.get(id))?.status !== 'running') ended = true;
        if (ended) {
          sse.send('end', {});
          break;
        }
        if (entries.length === 0) sse.ping();
      }
    } finally {
      reader.disconnect();
      if (!closed) sse.end();
    }
  }
}
