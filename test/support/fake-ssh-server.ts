import type { AddressInfo } from 'node:net';
import { Server, utils, type ServerChannel } from 'ssh2';
import { fingerprintOf } from '../../src/modules/ssh/ssh.service';
import { PATH_PREFIX } from '../../src/common/constants/shell-quote.constants';

/** One command a client ran, with everything it sent on stdin. */
export interface RecordedExec {
  command: string;
  stdin: Buffer;
  pty: boolean;
  /** The client closed the channel before the reply finished. */
  closedEarly: boolean;
  at: number;
}

/** An interactive shell a client opened. */
export interface RecordedShell {
  size: { cols: number; rows: number; term: string } | null;
  input: string;
  resizes: { cols: number; rows: number }[];
  closed: boolean;
}

export interface FakeReply {
  stdout?: string | Buffer;
  stderr?: string;
  code?: number;
  /** Wait this long before replying (the client may close first). */
  delayMs?: number;
}

/** Decides the reply to a command; return undefined for the default (exit 0). */
export type FakeHandler = (exec: RecordedExec) => FakeReply | undefined | Promise<FakeReply | undefined>;

/**
 * A local SSH server for e2e tests. It accepts any of `authorizedKeys` and
 * runs nothing: every exec is recorded and answered by `handler`. stdin is
 * read to EOF first unless the client asked for a pty (then it replies at once).
 */
export async function startFakeSshServer(opts: { authorizedKeys: string[]; handler?: FakeHandler }) {
  const hostKey = utils.generateKeyPairSync('ed25519');
  const hostParsed = utils.parseKey(hostKey.private);
  const hostBlob = (Array.isArray(hostParsed) ? hostParsed[0] : (hostParsed as any)).getPublicSSH();
  const allowed = opts.authorizedKeys.map((k) => {
    const p = utils.parseKey(k) as any;
    return (Array.isArray(p) ? p[0] : p).getPublicSSH() as Buffer;
  });
  const execs: RecordedExec[] = [];
  const shells: RecordedShell[] = [];
  let handler: FakeHandler = opts.handler ?? (() => undefined);

  const clients = new Set<{ end(): void }>();
  const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('authentication', (ctx) => {
      if (ctx.method === 'publickey' && allowed.some((b) => b.equals(ctx.key.data))) return ctx.accept();
      return ctx.reject(['publickey']);
    });
    client.on('error', () => undefined);
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        let pty = false;
        let ptySize: { cols: number; rows: number; term: string } | null = null;
        session.on('pty', (acceptPty, _rejectPty, info) => {
          pty = true;
          ptySize = { cols: info.cols, rows: info.rows, term: info.term };
          acceptPty?.();
        });
        session.on('window-change', (acceptChange, _rejectChange, info) => {
          shells[shells.length - 1]?.resizes.push({ cols: info.cols, rows: info.rows });
          acceptChange?.();
        });
        // A tiny line-based shell: echoes input and answers a few commands
        session.on('shell', (acceptShell) => {
          const stream: ServerChannel = acceptShell();
          const record: RecordedShell = { size: ptySize, input: '', resizes: [], closed: false };
          shells.push(record);
          let line = '';
          stream.write('Welcome to the fake server\r\nfake$ ');
          stream.on('data', (c: Buffer) => {
            const text = c.toString('utf8');
            record.input += text;
            for (const ch of text) {
              if (ch === '\r') {
                const cmd = line.trim();
                line = '';
                if (cmd === 'exit') {
                  stream.write('\r\nlogout\r\n');
                  stream.exit(0);
                  stream.end();
                  return;
                }
                stream.write(`\r\n${cmd === 'whoami' ? 'deploy' : cmd ? `ran: ${cmd}` : ''}${cmd ? '\r\n' : ''}fake$ `);
              } else {
                line += ch;
                stream.write(ch);
              }
            }
          });
          stream.on('close', () => (record.closed = true));
        });
        session.on('signal', (acceptSignal) => acceptSignal?.());
        session.on('exec', (acceptExec, _reject, info) => {
          const stream: ServerChannel = acceptExec();
          const command = info.command.startsWith(PATH_PREFIX) ? info.command.slice(PATH_PREFIX.length).trim() : info.command;
          const exec: RecordedExec = { command, stdin: Buffer.alloc(0), pty, closedEarly: false, at: Date.now() };
          execs.push(exec);
          const chunks: Buffer[] = [];
          let finished = false;
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('close', () => {
            if (!finished) exec.closedEarly = true;
          });
          const respond = async () => {
            exec.stdin = Buffer.concat(chunks);
            const reply = (await handler(exec)) ?? {};
            if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
            if (exec.closedEarly) return;
            if (reply.stdout) stream.write(reply.stdout);
            if (reply.stderr) stream.stderr.write(reply.stderr);
            finished = true;
            stream.exit(reply.code ?? 0);
            stream.end();
          };
          if (pty) void respond();
          else stream.once('end', () => void respond());
        });
      });
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    host: '127.0.0.1',
    port,
    fingerprint: fingerprintOf(hostBlob),
    execs,
    shells,
    setHandler(h: FakeHandler) {
      handler = h;
    },
    /** Commands run so far that contain `needle`. */
    find(needle: string | RegExp) {
      return execs.filter((e) => (typeof needle === 'string' ? e.command.includes(needle) : needle.test(e.command)));
    },
    reset() {
      execs.length = 0;
    },
    async close() {
      for (const c of clients) c.end();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

export type FakeSshServer = Awaited<ReturnType<typeof startFakeSshServer>>;
