import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ProjectsService } from '../projects/projects.service';
import { ServicesService } from '../services/services.service';
import { ServersService } from '../servers/servers.service';
import { DeploymentsService } from './deployments.service';
import { DeploymentLogService, END_MARKER } from './deployment-log.service';
import { DeployQueue } from './deploy-queue.service';
import { ACTIVE_DEPLOYMENT_STATUSES } from './schemas/deployment.schema';
import { errorText, pageLocals, redirectWithSession, session, setFlash, str } from '../../common/methods/admin-page';
import { remote } from './remote-commands';
import { LineBuffer } from './line-buffer';
import { stripAnsi } from '../../common/methods/strip-ansi';
import { openEventStream } from '../../common/methods/event-stream';
import { Area } from '../../common/decorators/area.decorator';

const BLOCK_MS = 2000;
const RUNTIME_LOG_MAX_MS = 30 * 60 * 1000;

function adminName(req: Request): string {
  return (session(req)?.adminUser?.name || session(req)?.adminUser?.email || 'admin');
}

@Controller('deployments')
@Area('deploy')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class DeploymentsController {
  constructor(
    private readonly deployments: DeploymentsService,
    private readonly logs: DeploymentLogService,
    private readonly services: ServicesService,
    private readonly projects: ProjectsService,
    private readonly queue: DeployQueue,
  ) {}

  @Get()
  async list(@Req() req: Request, @Res() res: Response, @Query() query: Record<string, string>) {
    const filter = { projectId: str(query.projectId), serviceId: str(query.serviceId), status: str(query.status), page: Number(query.page) || 1 };
    const [view, history, services, projects, queueStatus] = await Promise.all([
      this.deployments.queueView(),
      this.deployments.list(filter),
      this.services.findAll(),
      this.projects.findAll(),
      this.queue.status(),
    ]);
    const filterQuery = new URLSearchParams(
      Object.entries(filter).filter(([k, v]) => k !== 'page' && v) as [string, string][],
    ).toString();
    return res.render('admin/deployments/index', {
      ...pageLocals(req, 'Deployments', 'deployments'),
      running: view.running,
      waiting: view.waiting,
      ...history,
      filter,
      filterQuery,
      services,
      projects,
      servicesById: Object.fromEntries(services.map((s) => [s._id.toString(), s])),
      projectsById: Object.fromEntries(projects.map((p) => [p._id.toString(), p])),
      queueStatus,
    });
  }

  @Get(':id')
  async show(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const deployment = await this.deployments.findById(id);
    if (!deployment) {
      setFlash(req, { error: 'Deployment not found. Old deployments are deleted.' });
      return redirectWithSession(req, res, '/deployments');
    }
    const [service, project, view] = await Promise.all([
      this.services.findById(deployment.serviceId),
      this.projects.findById(deployment.projectId.toString()).catch(() => null),
      this.deployments.queueView(),
    ]);
    const position = view.waiting.findIndex((d) => d._id.toString() === id);
    return res.render('admin/deployments/show', {
      ...pageLocals(req, `Deployment ${deployment.commit?.sha ? deployment.commit.sha.slice(0, 7) : id.slice(-6)}`, 'deployments'),
      deployment,
      service,
      project,
      active: ACTIVE_DEPLOYMENT_STATUSES.includes(deployment.status),
      position: position === -1 ? null : position + 1,
      ahead: position === -1 ? 0 : position + view.running.length,
    });
  }

  /** The masked log as plain text. */
  @Get(':id/log.txt')
  async download(@Param('id') id: string, @Res() res: Response) {
    const d = await this.deployments.findById(id);
    if (!d) return res.status(404).send('Not found');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="deployment-${id}.log"`);
    return res.send(stripAnsi(d.log ?? ''));
  }

  /**
   * Live log and state over Server-Sent Events. Replays the Redis stream,
   * then follows it; a finished deployment sends its stored log once.
   */
  @Get(':id/stream')
  async stream(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const initial = await this.deployments.findById(id);
    if (!initial) return res.status(404).end();
    const sse = openEventStream(res);
    const stateOf = (d: NonNullable<typeof initial>) => ({ status: d.status, steps: d.steps, targets: d.targets, error: d.error, imageTag: d.imageTag, commit: d.commit });
    sse.send('state', stateOf(initial));

    if (!ACTIVE_DEPLOYMENT_STATUSES.includes(initial.status)) {
      sse.send('log', { text: initial.log, replace: true });
      sse.send('end', {});
      return sse.end();
    }

    let closed = false;
    const reader = this.logs.reader();
    req.on('close', () => {
      closed = true;
      reader.disconnect();
    });
    let lastId = '0';
    let lastState = JSON.stringify(stateOf(initial));
    try {
      while (!closed) {
        const entries = await this.logs.read(reader, id, lastId, BLOCK_MS).catch(() => null);
        if (closed) break;
        if (entries === null) {
          await new Promise((r) => setTimeout(r, BLOCK_MS));
        } else {
          for (const e of entries) {
            lastId = e.id;
            if (e.text !== END_MARKER) sse.send('log', { text: e.text });
          }
        }
        const fresh = await this.deployments.findById(id);
        if (!fresh) break;
        const state = JSON.stringify(stateOf(fresh));
        if (state !== lastState) {
          sse.send('state', stateOf(fresh));
          lastState = state;
        }
        if (!ACTIVE_DEPLOYMENT_STATUSES.includes(fresh.status)) {
          // Send what Redis lost (it may have expired or been reset), then stop
          if (lastId === '0' && fresh.log) sse.send('log', { text: fresh.log, replace: true });
          sse.send('end', {});
          break;
        }
        if (!entries?.length) sse.ping();
      }
    } finally {
      reader.disconnect();
      if (!closed) sse.end();
    }
  }

  @Post(':id/cancel')
  async cancel(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const result = await this.deployments.cancel(id);
      setFlash(req, { success: result === 'cancelled' ? 'Removed from the queue.' : 'Stopping. The current command is being interrupted.' });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The deployment could not be cancelled.') });
    }
    return redirectWithSession(req, res, `/deployments/${id}`);
  }
}

/** Deploy, redeploy, roll back and stop, from a Service's page; plus its container logs. */
@Controller('services')
@Area('deploy')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class ServiceDeployController {
  constructor(
    private readonly deployments: DeploymentsService,
    private readonly services: ServicesService,
    private readonly servers: ServersService,
    private readonly projects: ProjectsService,
  ) {}

  private async queued(req: Request, res: Response, serviceId: string, action: () => Promise<{ id: string; merged: boolean }>, what: string) {
    try {
      const queued = await action();
      setFlash(req, { success: queued.merged ? 'A deployment of this Service was already waiting; it will build the latest commit.' : `${what} queued.` });
      return redirectWithSession(req, res, `/deployments/${queued.id}`);
    } catch (err) {
      setFlash(req, { error: errorText(err, `${what} could not be queued.`) });
      return redirectWithSession(req, res, `/services/${serviceId}`);
    }
  }

  @Post(':id/deploy')
  deploy(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.queued(req, res, id, () => this.deployments.deploy(id, adminName(req)), 'Deployment');
  }

  @Post(':id/redeploy')
  redeploy(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.queued(req, res, id, () => this.deployments.redeploy(id, adminName(req)), 'Redeploy');
  }

  @Post(':id/rollback')
  rollback(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    return this.queued(req, res, id, () => this.deployments.rollback(id, str(body.deploymentId), adminName(req)), 'Rollback');
  }

  @Post(':id/stop')
  stop(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.queued(req, res, id, () => this.deployments.stop(id, adminName(req)), 'Stop');
  }

  /** Container logs from one run Server, live (`docker compose logs -f`). */
  @Get(':id/logs/stream')
  async runtimeLogs(@Param('id') id: string, @Query('serverId') serverId: string, @Req() req: Request, @Res() res: Response) {
    const service = await this.services.findById(id);
    if (!service || !service.runServerIds.some((s) => s.toString() === serverId)) return res.status(404).end();
    const [server, project] = await Promise.all([this.servers.findById(serverId), this.projects.findById(service.projectId.toString()).catch(() => null)]);
    if (!server || !project) return res.status(404).end();
    const sse = openEventStream(res);
    if (!service.currentImageTag) {
      sse.send('log', { text: 'Not deployed yet.\n', replace: true });
      sse.send('end', {});
      return sse.end();
    }
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    const buffer = new LineBuffer((text) => sse.send('log', { text }));
    const ping = setInterval(() => sse.ping(), 15_000);
    try {
      const dir = `${server.deployRoot}/${project.slug}/${service.slug}`;
      const result = await this.servers.exec(
        server,
        remote.composeLogs(server.useSudo, service.currentImageTag, `devpulse-${project.slug}-${service.slug}`, dir, 300, true),
        { pty: true, signal: controller.signal, timeoutMs: RUNTIME_LOG_MAX_MS, collect: false, onData: (chunk) => buffer.push(chunk) },
      );
      buffer.flush();
      if (!controller.signal.aborted) {
        if (result.code && result.code !== 0) sse.send('log', { text: `\n[devpulse] docker compose logs exited with ${result.code}\n` });
        sse.send('end', {});
      }
    } catch (err) {
      sse.send('log', { text: `[devpulse] ${(err as Error).message}\n` });
      sse.send('end', {});
    } finally {
      clearInterval(ping);
      if (!controller.signal.aborted) sse.end();
    }
  }
}
