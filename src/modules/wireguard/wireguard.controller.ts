import { Body, Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ServersService } from '../servers/servers.service';
import { AuditService } from '../audit/audit.service';
import { WireguardService } from './wireguard.service';
import { WireguardOpsService } from './wireguard-ops.service';
import { WireguardFirewallService } from './wireguard-firewall.service';
import { Area } from '../../common/decorators/area.decorator';
import { OP_END } from '../../common/constants/nginx.constants';
import { WG_ONLINE_MS } from '../../common/constants/wireguard.constants';
import { openEventStream } from '../../common/methods/event-stream';
import { errorText, pageLocals, redirectWithSession, setFlash, str } from '../../common/methods/admin-page';
import { actorName } from '../users/services/users.service';
import type { CurrentUser } from '../admin-auth/interfaces/admin-user.interface';
import type { WgActor } from './interfaces/wireguard.interface';

const BLOCK_MS = 2000;

function actor(req: Request): WgActor {
  const u = (req as any).currentUser as CurrentUser | undefined;
  return { id: u?.id ?? null, name: u ? actorName(u) : 'admin' };
}

/** Firewall and SSH changes are for owners and admins only. */
function canFirewall(req: Request): boolean {
  const role = ((req as any).currentUser as CurrentUser | undefined)?.role;
  return role === 'owner' || role === 'admin';
}

const message = (err: unknown, fallback: string) => (err instanceof Error && !('getStatus' in err) ? err.message : errorText(err, fallback));

@Controller('private-network')
@Area('servers')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class WireguardController {
  constructor(
    private readonly wg: WireguardService,
    private readonly ops: WireguardOpsService,
    private readonly servers: ServersService,
    private readonly audit: AuditService,
    private readonly firewall: WireguardFirewallService,
  ) {}

  @Get()
  async index(@Req() req: Request, @Res() res: Response) {
    const network = await this.wg.getNetwork(actor(req).name);
    const [hub, connected, events, peers] = await Promise.all([
      this.wg.findHub(),
      this.servers.findConnected(),
      this.audit.recent({ area: 'servers', actionPrefix: 'private-network.' }, 20),
      this.wg.listPeers(),
    ]);
    const hubServer = hub ? await this.servers.findById(hub.serverId) : null;
    const platform = await this.wg.platform();
    const active = peers.filter((p) => p.active);
    const serverPeers = active.filter((p) => p.kind === 'server');
    const onNetwork = new Set([...(hub ? [hub.serverId.toString()] : []), ...serverPeers.map((p) => p.serverId?.toString())]);
    const byId = Object.fromEntries(connected.map((sv) => [sv._id.toString(), sv]));
    return res.render('admin/private-network/index', {
      ...pageLocals(req, 'Private network', 'private-network'),
      network,
      hub,
      hubServer,
      servers: connected,
      events,
      peers: active.filter((p) => p.kind === 'device'),
      serverPeers: serverPeers.map((p) => ({ peer: p, server: p.serverId ? byId[p.serverId.toString()] ?? null : null })),
      joinable: connected.filter((sv) => !onNetwork.has(sv._id.toString())),
      platform,
      revoked: peers.filter((p) => !p.active).slice(0, 20),
      onlineMs: WG_ONLINE_MS,
    });
  }

  @Post('settings')
  async settings(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.wg.updateNetwork({ name: str(body.name), subnet: str(body.subnet) }, actor(req));
      setFlash(req, { success: 'Network settings saved.' });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The settings could not be saved.') });
    }
    return redirectWithSession(req, res, '/private-network#settings');
  }

  /** Reads the server and shows exactly what turning on the hub will change. */
  @Post('hub/preview')
  async preview(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const serverId = str(body.serverId);
    const back = str(body.from) === 'server' && serverId ? `/servers/${serverId}#private-network` : '/private-network';
    try {
      const record = await this.wg.preview(serverId, actor(req));
      return redirectWithSession(req, res, `/private-network/hub/preview/${record.id}`);
    } catch (err) {
      setFlash(req, { error: message(err, 'Could not read the server.') });
      return redirectWithSession(req, res, back);
    }
  }

  @Get('hub/preview/:id')
  async previewPage(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const record = await this.wg.getPlan(id);
    if (!record) {
      setFlash(req, { error: 'That preview expired (previews are kept 15 minutes). Preview again.' });
      return redirectWithSession(req, res, '/private-network');
    }
    const [server, network] = await Promise.all([this.servers.findById(record.serverId), this.wg.getNetwork()]);
    return res.render('admin/private-network/preview', {
      ...pageLocals(req, record.kind === 'peer' ? 'Join the network' : 'Turn on the hub', 'private-network'),
      record,
      plan: record.plan,
      server,
      network,
    });
  }

  @Post('hub/enable')
  async enable(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      const op = await this.wg.enable(str(body.planId), actor(req));
      return redirectWithSession(req, res, `/private-network/ops/${op.id}`);
    } catch (err) {
      setFlash(req, { error: message(err, 'The hub could not be turned on.') });
      return redirectWithSession(req, res, '/private-network');
    }
  }

  @Post('hub/refresh')
  async refresh(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const serverId = str(body.serverId);
    try {
      const r = await this.wg.refresh(serverId);
      setFlash(req, r.error ? { error: `Could not read the hub: ${r.error}` } : r.up ? { success: 'wg0 is up.' } : { warning: 'wg0 is not running on the hub.' });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'Could not read the hub.') });
    }
    return redirectWithSession(req, res, str(body.from) === 'server' ? `/servers/${serverId}#private-network` : '/private-network');
  }

  // ---- Servers, Dev Pulse, management path ----

  @Post('servers/preview')
  async previewJoin(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const serverId = str(body.serverId);
    const back = str(body.from) === 'server' && serverId ? `/servers/${serverId}#private-network` : '/private-network#servers';
    try {
      const record = await this.wg.preview(serverId, actor(req), 'peer');
      return redirectWithSession(req, res, `/private-network/hub/preview/${record.id}`);
    } catch (err) {
      setFlash(req, { error: message(err, 'Could not read the server.') });
      return redirectWithSession(req, res, back);
    }
  }

  @Post('servers/:serverId/leave')
  async leave(@Param('serverId') serverId: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      const r = await this.wg.leave(serverId, actor(req));
      setFlash(req, r.error ? { warning: `${r.name} is off the hub, but stopping wg0 on it failed: ${r.error}` } : { success: `${r.name} left the private network.` });
    } catch (err) {
      setFlash(req, { error: message(err, 'The server could not leave the network.') });
    }
    return redirectWithSession(req, res, str(body.from) === 'server' ? `/servers/${serverId}#private-network` : '/private-network#servers');
  }

  @Post('servers/:serverId/management')
  async management(@Param('serverId') serverId: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    const path = str(body.path) === 'private' ? 'private' : 'public';
    try {
      const where = await this.wg.setManagement(serverId, path, actor(req));
      setFlash(req, { success: `Tested and switched: Dev Pulse now manages this server ${where}.` });
    } catch (err) {
      setFlash(req, { error: message(err, 'The management path could not be changed.') });
    }
    return redirectWithSession(req, res, str(body.from) === 'server' ? `/servers/${serverId}#private-network` : '/private-network#servers');
  }

  @Post('platform/connect')
  async connectPlatform(@Req() req: Request, @Res() res: Response) {
    try {
      const peer = await this.wg.connectPlatform(actor(req));
      setFlash(req, { success: `Dev Pulse joins the network at ${peer.wgIp}. The sidecar applies it within a few seconds.` });
    } catch (err) {
      setFlash(req, { error: message(err, 'Dev Pulse could not be connected.') });
    }
    return redirectWithSession(req, res, '/private-network#platform');
  }

  @Post('platform/disconnect')
  async disconnectPlatform(@Req() req: Request, @Res() res: Response) {
    try {
      await this.wg.disconnectPlatform(actor(req));
      setFlash(req, { success: 'Dev Pulse left the private network.' });
    } catch (err) {
      setFlash(req, { error: message(err, 'Dev Pulse could not be disconnected.') });
    }
    return redirectWithSession(req, res, '/private-network#platform');
  }

  // ---- Firewall (owners and admins) ----

  @Get('firewall/:serverId')
  async firewallPage(@Param('serverId') serverId: string, @Req() req: Request, @Res() res: Response) {
    if (!canFirewall(req)) {
      setFlash(req, { error: 'Only owners and admins can change a server\'s firewall.' });
      return redirectWithSession(req, res, `/servers/${serverId}`);
    }
    try {
      const data = await this.firewall.page(serverId);
      return res.render('admin/private-network/firewall', { ...pageLocals(req, `${data.server.name} firewall`, 'private-network'), ...data });
    } catch (err) {
      setFlash(req, { error: message(err, 'Could not open the firewall.') });
      return redirectWithSession(req, res, `/servers/${serverId}`);
    }
  }

  @Post('firewall/:serverId/preview')
  async firewallPreview(@Param('serverId') serverId: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    if (!canFirewall(req)) return redirectWithSession(req, res, `/servers/${serverId}`);
    try {
      const record = await this.firewall.preview(serverId, WireguardFirewallService.wantedFrom(body ?? {}), str(body.sshLockdown) === 'on', actor(req));
      return redirectWithSession(req, res, `/private-network/firewall-preview/${record.id}`);
    } catch (err) {
      setFlash(req, { error: message(err, 'Could not prepare the change.') });
      return redirectWithSession(req, res, `/private-network/firewall/${serverId}`);
    }
  }

  @Get('firewall-preview/:id')
  async firewallPreviewPage(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const record = canFirewall(req) ? await this.firewall.getPlan(id) : null;
    if (!record) {
      setFlash(req, { error: 'That preview expired (previews are kept 15 minutes). Preview again.' });
      return redirectWithSession(req, res, '/private-network');
    }
    const server = await this.servers.findById(record.serverId);
    return res.render('admin/private-network/firewall-preview', { ...pageLocals(req, 'Firewall change', 'private-network'), record, plan: record.plan, server });
  }

  @Post('firewall-apply')
  async firewallApply(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    if (!canFirewall(req)) return redirectWithSession(req, res, '/private-network');
    try {
      const op = await this.firewall.apply(str(body.planId), actor(req));
      return redirectWithSession(req, res, `/private-network/ops/${op.id}`);
    } catch (err) {
      setFlash(req, { error: message(err, 'The change could not be started.') });
      return redirectWithSession(req, res, '/private-network');
    }
  }

  // ---- Devices and peers ----

  @Get('devices/new')
  async newDevice(@Req() req: Request, @Res() res: Response) {
    const hub = await this.wg.findHub();
    if (!hub || hub.status !== 'up' || !hub.publicKey) {
      setFlash(req, { error: 'Turn on the hub first: devices connect through it.' });
      return redirectWithSession(req, res, '/private-network');
    }
    return res.render('admin/private-network/device-new', {
      ...pageLocals(req, 'Add a device', 'private-network'),
      network: await this.wg.getNetwork(),
      hub,
    });
  }

  /** JSON for the add-device page: the browser sends only the public key it made. */
  @Post('devices')
  async addDevice(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const r = await this.wg.addDevice({ name: str(body.name), tunnel: str(body.tunnel), publicKey: str(body.publicKey) }, actor(req));
      return res.status(200).json(r);
    } catch (err) {
      return res.status(400).json({ message: message(err, 'The device could not be added.') });
    }
  }

  @Post('peers/:id/revoke')
  async revoke(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const r = await this.wg.revokePeer(id, actor(req));
      setFlash(req, r.applied
        ? { success: `${r.name} was revoked and can no longer connect.` }
        : { error: `${r.name} is revoked in Dev Pulse, but the hub could not be updated: ${r.error}` });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The peer could not be revoked.') });
    }
    return redirectWithSession(req, res, '/private-network#devices');
  }

  /** Handshakes and traffic, polled by the Private network page every 30 seconds. */
  @Get('peers/stats')
  async stats(@Res() res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await this.wg.peerStats());
  }

  @Get('ops/:id')
  async op(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const op = await this.ops.get(id);
    if (!op) {
      setFlash(req, { error: 'That change is no longer kept (changes are kept for a day).' });
      return redirectWithSession(req, res, '/private-network');
    }
    return res.render('admin/private-network/op', { ...pageLocals(req, op.title, 'private-network'), op });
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
