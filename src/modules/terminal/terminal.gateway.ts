import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import cookieParser from 'cookie-parser';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { AppConfigService } from '../config/app-config.service';
import { RedisService } from '../redis/redis.service';
import { ServersService } from '../servers/servers.service';
import { SshService } from '../ssh/ssh.service';
import { TerminalTicketsService } from './terminal-tickets.service';
import type { ShellSession } from '../ssh/interfaces/ssh.interface';
import type { TerminalClientMessage, TerminalServerMessage } from './interfaces/terminal.interface';
import { AdminAuthService } from '../admin-auth/services/admin-auth.service';
import type { SessionUser } from '../admin-auth/interfaces/admin-user.interface';
import { allows } from '../../common/methods/access';

export const TERMINAL_WS_PATH = '/admin/terminal/ws';
const MAX_TERMINALS = 20;
const IDLE_MS = 30 * 60_000;
const MAX_SESSION_MS = 12 * 60 * 60_000;
const CHECK_MS = 60_000;
const MAX_BUFFERED = 4 * 1024 * 1024;

interface OpenTerminal {
  ws: WebSocket;
  shell: ShellSession | null;
  server: string;
  admin: string;
  sessionId: string;
  openedAt: number;
  lastInput: number;
}

/** Clamps a terminal size from the browser. */
export function terminalSize(cols: unknown, rows: unknown) {
  const n = (v: unknown, min: number, max: number, dflt: number) => {
    const x = Math.floor(Number(v));
    return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : dflt;
  };
  return { cols: n(cols, 20, 500, 120), rows: n(rows, 5, 200, 32) };
}

/**
 * Browser terminals to Servers over a WebSocket at /admin/terminal/ws.
 * The socket must come from this site (Origin), carry a one-time ticket the
 * terminal page got with its CSRF token, and belong to a session that is
 * still signed in. Keystrokes go to an SSH shell; its output comes back as
 * binary frames. Nothing typed or shown is stored or logged.
 */
@Injectable()
export class TerminalGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TerminalGateway.name);
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  private readonly open = new Set<OpenTerminal>();
  private timer: NodeJS.Timeout | null = null;
  private httpServer: HttpServer | null = null;
  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!req.url || new URL(req.url, 'http://x').pathname !== TERMINAL_WS_PATH) return;
    void this.handleUpgrade(req, socket, head);
  };

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly config: AppConfigService,
    private readonly redis: RedisService,
    private readonly tickets: TerminalTicketsService,
    private readonly servers: ServersService,
    private readonly ssh: SshService,
    private readonly auth: AdminAuthService,
  ) {}

  onApplicationBootstrap() {
    this.httpServer = this.adapterHost.httpAdapter.getHttpServer() as HttpServer;
    this.httpServer.on('upgrade', this.onUpgrade);
    this.timer = setInterval(() => void this.sweep(), CHECK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.httpServer?.off('upgrade', this.onUpgrade);
    for (const t of this.open) this.end(t, 'Dev Pulse is shutting down');
    this.wss.close();
  }

  /** Number of open terminals in this process. */
  get count() {
    return this.open.size;
  }

  private refuse(socket: Duplex, status: number, text: string) {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  /** The signed session id from the request's session cookie, or null. */
  private sessionIdOf(req: IncomingMessage): string | null {
    const header = req.headers.cookie ?? '';
    for (const part of header.split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name !== 'connect.sid') continue;
      let value: string;
      try {
        value = decodeURIComponent(rest.join('='));
      } catch {
        return null;
      }
      const sid = cookieParser.signedCookie(value, this.config.sessionSecret);
      return typeof sid === 'string' && sid !== value ? sid : null;
    }
    return null;
  }

  private async signedIn(sessionId: string): Promise<boolean> {
    const raw = await this.redis.getClient().get(`${this.config.redisSessionPrefix}${sessionId}`).catch(() => null);
    if (!raw) return false;
    let adminUser: unknown;
    try {
      adminUser = JSON.parse(raw)?.adminUser;
    } catch {
      return false;
    }
    // Still the same User, still allowed to manage Servers (checked again while the shell is open)
    const user = adminUser ? await this.auth.currentUser(adminUser as SessionUser).catch(() => null) : null;
    return !!user && !user.needsEmail && allows(user.access, 'servers', 'manage');
  }

  private async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => undefined);
    try {
      // Only this site's own pages may open a terminal (no cross-site WebSocket)
      const origin = req.headers.origin;
      let originHost: string | null = null;
      try {
        originHost = origin ? new URL(origin).host : null;
      } catch {
        originHost = null;
      }
      if (!originHost || originHost !== req.headers.host) return this.refuse(socket, 403, 'Forbidden');

      const url = new URL(req.url ?? '', 'http://x');
      const sessionId = this.sessionIdOf(req);
      const ticket = await this.tickets.consume(url.searchParams.get('ticket') ?? '');
      if (!sessionId || !ticket || ticket.sessionId !== sessionId || !(await this.signedIn(sessionId))) {
        return this.refuse(socket, 401, 'Unauthorized');
      }
      if (this.open.size >= MAX_TERMINALS) return this.refuse(socket, 503, 'Service Unavailable');

      const size = terminalSize(url.searchParams.get('cols'), url.searchParams.get('rows'));
      this.wss.handleUpgrade(req, socket, head, (ws) => void this.attach(ws, ticket.serverId, ticket.admin, sessionId, size));
    } catch (err) {
      this.logger.warn(`Terminal upgrade failed: ${(err as Error).message}`);
      this.refuse(socket, 500, 'Internal Server Error');
    }
  }

  private send(ws: WebSocket, msg: TerminalServerMessage) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  private async attach(ws: WebSocket, serverId: string, admin: string, sessionId: string, size: { cols: number; rows: number }) {
    const now = Date.now();
    const term: OpenTerminal = { ws, shell: null, server: serverId, admin, sessionId, openedAt: now, lastInput: now };
    this.open.add(term);
    let shell: ShellSession;
    let ended = false;
    ws.on('close', () => {
      ended = true;
      this.end(term, 'Browser closed the terminal');
    });

    try {
      const server = await this.servers.getById(serverId);
      term.server = server.name;
      shell = await this.ssh.shell(await this.servers.target(server), size);
      if (ended) return shell.close();
      term.shell = shell;
      this.logger.log(`Terminal opened on ${server.name} by ${admin}`);
      this.send(ws, { type: 'ready', server: server.name, login: `${server.username}@${server.host}` });
    } catch (err) {
      this.send(ws, { type: 'error', message: (err as Error).message });
      ws.close(1011, 'SSH failed');
      this.open.delete(term);
      return;
    }

    const forward = (chunk: Buffer) => {
      if (ws.readyState !== ws.OPEN) return;
      ws.send(chunk);
      // Slow browser: stop reading from SSH until the socket drains
      if (ws.bufferedAmount > MAX_BUFFERED) {
        shell.stream.pause();
        const wait = setInterval(() => {
          if (ws.readyState !== ws.OPEN || ws.bufferedAmount < MAX_BUFFERED / 4) {
            clearInterval(wait);
            shell.stream.resume();
          }
        }, 50);
      }
    };
    shell.stream.on('data', forward);
    shell.stream.stderr.on('data', forward);
    shell.stream.on('close', () => this.end(term, 'The shell ended'));

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) return;
      let msg: TerminalClientMessage;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg?.type === 'input' && typeof msg.data === 'string') {
        term.lastInput = Date.now();
        shell.stream.write(msg.data);
      } else if (msg?.type === 'resize') {
        const s = terminalSize(msg.cols, msg.rows);
        shell.resize(s.cols, s.rows);
      }
    });
  }

  private end(term: OpenTerminal, reason: string) {
    if (!this.open.delete(term)) return;
    term.shell?.close();
    if (term.ws.readyState === term.ws.OPEN) {
      this.send(term.ws, { type: 'exit', reason });
      term.ws.close(1000, 'closed');
    }
    if (term.shell) {
      const minutes = Math.round((Date.now() - term.openedAt) / 60_000);
      this.logger.log(`Terminal on ${term.server} by ${term.admin} closed after ${minutes} min: ${reason}`);
    }
  }

  /** Closes idle, too-long and signed-out terminals. */
  private async sweep() {
    const now = Date.now();
    for (const t of [...this.open]) {
      if (now - t.lastInput > IDLE_MS) this.end(t, 'Closed after 30 minutes without input');
      else if (now - t.openedAt > MAX_SESSION_MS) this.end(t, 'Closed after 12 hours');
      else if (!(await this.signedIn(t.sessionId))) this.end(t, 'Signed out');
    }
  }
}
