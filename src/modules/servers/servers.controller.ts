import { Body, Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ServersService } from './servers.service';
import { SshKeysService } from '../ssh/ssh-keys.service';
import { checked, errorText, pageLocals, redirectWithSession, setFlash, str, strList } from '../../common/methods/admin-page';
import { cmd, sudo } from '../../common/methods/shell-quote';
import type { ServerInput } from './interfaces/server-input.interface';
import { Area } from '../../common/decorators/area.decorator';

function formInput(body: any): ServerInput {
  return {
    name: str(body.name),
    host: str(body.host),
    port: str(body.port) || 22,
    username: str(body.username),
    sshKeyId: str(body.sshKeyId),
    useSudo: checked(body.useSudo),
    roles: strList(body.roles),
    deployRoot: str(body.deployRoot),
  };
}

/** Draft kept in the session after a failed save. The pasted private key is never kept. */
function draftOf(input: ServerInput, sshKeyChoice: string) {
  return { ...input, sshKeyId: sshKeyChoice === 'generate' ? '' : sshKeyChoice };
}

@Controller('servers')
@Area('servers')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class ServersController {
  constructor(
    private readonly servers: ServersService,
    private readonly keys: SshKeysService,
  ) {}

  @Get()
  async list(@Req() req: Request, @Res() res: Response) {
    const [servers, keys] = await Promise.all([this.servers.findAll(), this.keys.findAll()]);
    const usage = Object.fromEntries(
      await Promise.all(servers.map(async (s) => [s._id.toString(), (await this.servers.usage(s._id.toString())).length] as const)),
    );
    return res.render('admin/servers/index', { ...pageLocals(req, 'Servers', 'servers'), servers, keyCount: keys.length, usage });
  }

  @Get('new')
  async newForm(@Req() req: Request, @Res() res: Response) {
    const s = (req as any).session;
    const draft = s?.serverDraft ?? {};
    if (s?.serverDraft) delete s.serverDraft;
    return res.render('admin/servers/form', {
      ...pageLocals(req, 'New Server', 'servers'),
      server: null,
      draft: { port: 22, username: 'root', deployRoot: '/opt/devpulse', roles: ['build', 'run'], ...draft },
      keys: await this.keys.findAll(),
    });
  }

  /**
   * Turns the form's key choice into a key id: "generate" makes a key,
   * "import" stores the pasted private key. Returns the id of a key made
   * here, so it can be removed again if the Server is not saved.
   */
  private async resolveKey(input: ServerInput, body: any): Promise<string | null> {
    if (input.sshKeyId === 'generate') {
      const key = await this.keys.generate(await this.keys.freeName(`${input.name || 'server'} key`));
      input.sshKeyId = key._id.toString();
      return input.sshKeyId;
    }
    if (input.sshKeyId === 'import') {
      const { key, created } = await this.keys.importOrReuse(`${input.name || 'server'} key`, str(body.privateKey));
      input.sshKeyId = key._id.toString();
      return created ? input.sshKeyId : null;
    }
    return null;
  }

  private async dropKey(id: string | null) {
    if (id) await this.keys.delete(id).catch(() => undefined);
  }

  @Post()
  async create(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const input = formInput(body);
    const choice = input.sshKeyId;
    let madeKey: string | null = null;
    try {
      madeKey = await this.resolveKey(input, body);
      const server = await this.servers.create(input);
      setFlash(req, choice === 'import'
        ? { success: 'Server added with your key. If its public key is already in authorized_keys on the server, go straight to confirming the host key.' }
        : { success: 'Server added. Authorize its key, then confirm the host key.' });
      return redirectWithSession(req, res, `/servers/${server._id}`);
    } catch (err) {
      await this.dropKey(madeKey);
      (req as any).session.serverDraft = draftOf(input, choice);
      setFlash(req, { error: errorText(err, 'The Server could not be saved.') + (choice === 'import' ? ' Paste the key again.' : '') });
      return redirectWithSession(req, res, '/servers/new');
    }
  }

  @Get(':id')
  async show(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const server = await this.servers.findById(id);
    if (!server) {
      setFlash(req, { error: 'Server not found.' });
      return redirectWithSession(req, res, '/servers');
    }
    const [key, projects, hub, wgPeer, networkHasHub] = await Promise.all([
      this.keys.findById(server.sshKeyId.toString()),
      this.servers.usage(id),
      this.servers.privateNetworkHub(id),
      this.servers.privateNetworkPeer(id),
      this.servers.privateNetworkHasHub(),
    ]);
    return res.render('admin/servers/show', { ...pageLocals(req, server.name, 'servers'), server, key, projects, hub, wgPeer, networkHasHub });
  }

  @Get(':id/edit')
  async editForm(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const server = await this.servers.findById(id);
    if (!server) return redirectWithSession(req, res, '/servers');
    const s = (req as any).session;
    const draft = s?.serverDraft ?? null;
    if (s?.serverDraft) delete s.serverDraft;
    return res.render('admin/servers/form', {
      ...pageLocals(req, `Edit ${server.name}`, 'servers'),
      server,
      draft: draft ?? { ...server, sshKeyId: server.sshKeyId.toString() },
      keys: await this.keys.findAll(),
    });
  }

  @Post(':id')
  async update(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    const input = formInput(body);
    const choice = input.sshKeyId;
    let madeKey: string | null = null;
    try {
      madeKey = await this.resolveKey(input, body);
      const { unpinned } = await this.servers.update(id, input);
      setFlash(req, unpinned
        ? { warning: 'Saved. The address or key changed, so the host key was unpinned: confirm it again.' }
        : { success: 'Server saved.' });
      return redirectWithSession(req, res, `/servers/${id}`);
    } catch (err) {
      await this.dropKey(madeKey);
      (req as any).session.serverDraft = draftOf(input, choice);
      setFlash(req, { error: errorText(err, 'The Server could not be saved.') + (choice === 'import' ? ' Paste the key again.' : '') });
      return redirectWithSession(req, res, `/servers/${id}/edit`);
    }
  }

  @Post(':id/host-key')
  async fetchHostKey(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      await this.servers.fetchHostKey(id);
    } catch (err) {
      setFlash(req, { error: errorText(err, 'Could not read the host key.') });
    }
    return redirectWithSession(req, res, `/servers/${id}#host-key`);
  }

  @Post(':id/host-key/confirm')
  async confirmHostKey(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      await this.servers.confirmHostKey(id, str(body.fingerprint));
      const check = await this.servers.check(id);
      setFlash(req, check.error
        ? { warning: `Host key pinned, but connecting failed: ${check.error}` }
        : check.ok
          ? { success: 'Host key pinned and the Server is ready.' }
          : { warning: 'Host key pinned. Some required tools are missing; see the check below.' });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'Could not pin the host key.') });
    }
    return redirectWithSession(req, res, `/servers/${id}`);
  }

  @Post(':id/check')
  async check(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const result = await this.servers.check(id);
      setFlash(req, result.error
        ? { error: result.error }
        : result.ok ? { success: 'Connected. Everything this Server needs is installed.' } : { warning: 'Connected, but some required tools are missing.' });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The check failed.') });
    }
    return redirectWithSession(req, res, `/servers/${id}`);
  }

  /** Every container on the Server, live from `docker ps`. */
  @Get(':id/containers')
  async containers(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const server = await this.servers.findById(id);
    if (!server) return redirectWithSession(req, res, '/servers');
    let containers: Record<string, string>[] = [];
    let error: string | null = null;
    try {
      const r = await this.servers.exec(
        server,
        cmd([...sudo(server.useSudo), 'docker', 'ps', '-a', '--no-trunc', '--format', '{{json .}}']),
        { timeoutMs: 20_000 },
      );
      if (r.code !== 0) error = (r.stderr || r.stdout).trim().split('\n')[0] || `docker ps exited with ${r.code}`;
      else containers = r.stdout.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch (err) {
      error = (err as Error).message;
    }
    return res.render('admin/servers/containers', { ...pageLocals(req, `${server.name} containers`, 'servers'), server, containers, error });
  }

  @Post(':id/delete')
  async remove(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const server = await this.servers.findById(id);
      await this.servers.delete(id);
      // Point out a key that nothing uses any more, so it can be removed too
      const key = server ? await this.keys.findById(server.sshKeyId.toString()) : null;
      const left = key ? await this.keys.usage(key._id.toString()) : null;
      setFlash(req, {
        success: 'Server removed from Dev Pulse. Nothing was changed on the machine.'
          + (key && left && left.servers.length + left.projects.length === 0
            ? ` Its SSH key "${key.name}" is no longer used; you can delete it under Servers → SSH keys.`
            : ''),
      });
      return redirectWithSession(req, res, '/servers');
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The Server could not be deleted.') });
      return redirectWithSession(req, res, `/servers/${id}`);
    }
  }
}
