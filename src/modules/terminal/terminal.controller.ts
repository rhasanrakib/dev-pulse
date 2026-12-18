import { Controller, Get, HttpCode, NotFoundException, BadRequestException, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ServersService } from '../servers/servers.service';
import { TerminalTicketsService } from './terminal-tickets.service';
import { TERMINAL_WS_PATH } from '../../common/constants/terminal.constants';
import { pageLocals, redirectWithSession, session, setFlash } from '../../common/methods/admin-page';
import { terminalCsp } from '../../common/methods/terminal-csp';
import { Area } from '../../common/decorators/area.decorator';

@Controller('terminal')
@Area('servers', 'manage')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class TerminalController {
  constructor(
    private readonly servers: ServersService,
    private readonly tickets: TerminalTicketsService,
  ) {}

  /** Pick a Server to open a terminal on. */
  @Get()
  async list(@Req() req: Request, @Res() res: Response) {
    const servers = await this.servers.findAll();
    return res.render('admin/terminal/index', { ...pageLocals(req, 'Terminal', 'terminal'), servers });
  }

  @Get(':serverId')
  async page(@Param('serverId') serverId: string, @Req() req: Request, @Res() res: Response) {
    const server = await this.servers.findById(serverId);
    if (!server) {
      setFlash(req, { error: 'Server not found.' });
      return redirectWithSession(req, res, '/terminal');
    }
    if (!server.hostKey) {
      setFlash(req, { warning: `Confirm ${server.name}'s host key before opening a terminal.` });
      return redirectWithSession(req, res, `/servers/${server._id}`);
    }
    const csp = res.getHeader('Content-Security-Policy');
    if (typeof csp === 'string') res.setHeader('Content-Security-Policy', terminalCsp(csp, req.get('host') ?? ''));
    return res.render('admin/terminal/show', {
      ...pageLocals(req, `Terminal · ${server.name}`, 'terminal'),
      pageClass: 'page-wide',
      server,
      wsPath: TERMINAL_WS_PATH,
    });
  }

  /** A one-time ticket for the terminal WebSocket (needs the page's CSRF token). */
  @Post(':serverId/ticket')
  @HttpCode(200)
  async ticket(@Param('serverId') serverId: string, @Req() req: Request) {
    const server = await this.servers.findById(serverId);
    if (!server) throw new NotFoundException('Server not found');
    if (!server.hostKey) throw new BadRequestException('Confirm the host key first');
    const s = session(req);
    return {
      ticket: await this.tickets.issue({ serverId: server._id.toString(), admin: (s?.adminUser?.name || s?.adminUser?.email || 'admin'), sessionId: req.sessionID }),
    };
  }
}
