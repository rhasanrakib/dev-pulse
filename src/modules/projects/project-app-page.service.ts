import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Request } from 'express';
import { ServersService } from '../servers/servers.service';
import { SshKeysService } from '../ssh/ssh-keys.service';
import { DnsService } from '../dns/dns.service';
import { Deployment, DeploymentDocument } from '../deployments/schemas/deployment.schema';
import { ACTIVE_DEPLOYMENT_STATUSES } from '../../common/constants/deployments.constants';
import { ProjectAppsService } from './project-apps.service';
import type { ProjectAppView } from './interfaces/project-app-view.interface';
import { session } from '../../common/methods/admin-page';
import { PROJECT_TABS } from '../../common/constants/projects.constants';
import type { ProjectTab } from './interfaces/project-app-page.interface';

type ServerRef = { _id: unknown; name: string; host: string };

/** What the app tabs of the Project page show. */
@Injectable()
export class ProjectAppPageService {
  constructor(
    private readonly apps: ProjectAppsService,
    private readonly servers: ServersService,
    private readonly keys: SshKeysService,
    private readonly dns: DnsService,
    @InjectModel(Deployment.name) private readonly deployments: Model<DeploymentDocument>,
  ) {}

  /** The tabs shown: just Overview without deploy access; Overview and App until an app is set up. */
  tabsFor(canSeeDeploy: boolean, hasApp: boolean) {
    if (!canSeeDeploy) return PROJECT_TABS.filter((t) => t[0] === 'overview');
    return hasApp ? [...PROJECT_TABS] : PROJECT_TABS.filter((t) => t[0] === 'overview' || t[0] === 'app');
  }

  /** The latest Deployment of the Project, for its header. */
  latest(projectId: Types.ObjectId) {
    return this.deployments.findOne({ projectId }).sort({ createdAt: -1 }).select('-log').lean().exec();
  }

  /** Locals for an app tab (everything but Overview). */
  async locals(req: Request, app: ProjectAppView, tab: ProjectTab) {
    const id = app._id.toString();
    const s = session(req);
    const repoAccess = s?.repoAccess?.projectId === id ? s.repoAccess.results : null;
    if (s?.repoAccess) delete s.repoAccess;
    const composeDraft = s?.composeDraft?.projectId === id ? (s.composeDraft.text as string) : null;
    if (s?.composeDraft) delete s.composeDraft;

    const [servers, keys, deployments, active] = await Promise.all([
      this.servers.findAll(),
      this.keys.findAll(),
      this.deployments
        .find({ projectId: app._id })
        .sort({ createdAt: -1 })
        .limit(tab === 'deployments' ? 50 : 6)
        .select('-log')
        .lean()
        .exec(),
      this.deployments.countDocuments({ status: { $in: ACTIVE_DEPLOYMENT_STATUSES } }).exec(),
    ]);
    const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
    const current = app.currentDeploymentId
      ? await this.deployments.findById(app.currentDeploymentId).select('-log').lean().exec()
      : null;
    // Earlier successful builds whose image may still be on the servers
    const rollbackTargets = await this.deployments
      .find({ projectId: app._id, status: 'succeeded', imageTag: { $ne: null, $nin: [app.currentImageTag] }, trigger: { $ne: 'stop' } })
      .sort({ createdAt: -1 })
      .limit(app.keepImages)
      .select('-log')
      .lean()
      .exec();

    return {
      service: app,
      servers,
      serversById: Object.fromEntries(servers.map((sv) => [sv._id.toString(), sv])),
      keys,
      keysById: Object.fromEntries(keys.map((k) => [k._id.toString(), k])),
      deployments,
      current,
      rollbackTargets: Array.from(new Map(rollbackTargets.map((d) => [d.imageTag, d])).values()),
      queueBusy: active > 0,
      repoAccess,
      composeText: composeDraft ?? app.compose,
      // What the running deployment uses, when it came from the repo
      deployedCompose: tab === 'compose' && current ? (current.composeFile ?? null) : null,
      webhookUrl: app.webhook?.id ? `${apiBaseUrl}/api/v1/deploy-hooks/${app.webhook.id}` : null,
      nginxSites: tab === 'app' ? await this.apps.nginxSites(app._id) : [],
      domainDns: tab === 'app' && app.domains.length ? await this.domainDns(app, servers) : null,
    };
  }

  runServersOf(app: { runServerIds: unknown[] }, servers: ServerRef[]) {
    const ids = app.runServerIds.map(String);
    return servers.filter((s) => ids.includes(String(s._id))).map((s) => ({ name: s.name, host: s.host }));
  }

  /** The DNS check of the app's domains; a failure never breaks the page. */
  private async domainDns(app: ProjectAppView, servers: ServerRef[]) {
    return this.dns.serviceDomains(app.domains, this.runServersOf(app, servers)).catch(() => null);
  }
}
