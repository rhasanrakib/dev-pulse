import crypto from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Client, type ClientChannel } from 'ssh2';
import { AppConfigService } from '../config/app-config.service';
import { PATH_PREFIX } from '../../common/methods/shell-quote';
import type { ExecOptions, ExecResult, HostKeyInfo, ShellSession, SshTarget } from './interfaces/ssh.interface';

const IDLE_CLOSE_MS = 60_000;
const COLLECT_LIMIT = 1024 * 1024;

/** `SHA256:<base64>` like `ssh-keygen -lf`, from a raw public key blob. */
export function fingerprintOf(keyBlob: Buffer): string {
  return 'SHA256:' + crypto.createHash('sha256').update(keyBlob).digest('base64').replace(/=+$/, '');
}

/** The key type name at the start of an SSH public key blob. */
export function algorithmOf(keyBlob: Buffer): string {
  try {
    const len = keyBlob.readUInt32BE(0);
    return keyBlob.subarray(4, 4 + len).toString('ascii') || 'unknown';
  } catch {
    return 'unknown';
  }
}

interface PooledClient {
  key: string;
  client: Client;
  ready: Promise<Client>;
  channels: number;
  idleTimer: NodeJS.Timeout | null;
}

/**
 * SSH to Servers. Every connection verifies the Server's pinned host key and
 * refuses a mismatch. Connections are pooled per Server and closed after a
 * minute without open channels.
 */
@Injectable()
export class SshService implements OnModuleDestroy {
  private readonly logger = new Logger(SshService.name);
  private readonly pool = new Map<string, PooledClient>();

  constructor(private readonly config: AppConfigService) {}

  onModuleDestroy() {
    for (const entry of this.pool.values()) entry.client.end();
    this.pool.clear();
  }

  /** Connects only far enough to read the host key; never authenticates. */
  probeHostKey(host: string, port: number): Promise<HostKeyInfo> {
    return new Promise((resolve, reject) => {
      const client = new Client();
      let seen: HostKeyInfo | null = null;
      const done = () => {
        client.end();
        if (seen) resolve(seen);
        else reject(new Error(`Could not read the host key of ${host}:${port}`));
      };
      client.on('error', (err) => {
        if (seen) return done();
        client.end();
        reject(new Error(friendlyError(err, host, port)));
      });
      client.on('close', () => (seen ? resolve(seen) : undefined));
      client.connect({
        host,
        port,
        username: 'devpulse-probe',
        readyTimeout: this.config.sshConnectTimeoutMs,
        hostVerifier: (key: Buffer) => {
          seen = { algorithm: algorithmOf(key), fingerprint: fingerprintOf(key) };
          return false; // stop here: the admin must confirm it first
        },
      });
    });
  }

  /** Opens (or reuses) a verified, authenticated connection. */
  private acquire(target: SshTarget): Promise<PooledClient> {
    const key = `${target.id}:${target.version}`;
    const existing = this.pool.get(key);
    if (existing) {
      if (existing.idleTimer) clearTimeout(existing.idleTimer);
      existing.idleTimer = null;
      return existing.ready.then(() => existing);
    }
    // A Server's settings changed: drop its stale connections
    for (const [k, entry] of this.pool) {
      if (k.startsWith(`${target.id}:`)) {
        entry.client.end();
        this.pool.delete(k);
      }
    }

    const client = new Client();
    const entry: PooledClient = { key, client, channels: 0, idleTimer: null, ready: null as never };
    entry.ready = this.connect(client, target, () => this.pool.delete(key));
    client.on('close', () => this.pool.delete(key));
    this.pool.set(key, entry);
    return entry.ready.then(() => entry);
  }

  /** Connects `client`, verifying the pinned host key; `onError` runs on failure. */
  private connect(client: Client, target: SshTarget, onError?: () => void): Promise<Client> {
    return new Promise<Client>((resolve, reject) => {
      let mismatch: string | null = null;
      client.once('ready', () => resolve(client));
      client.on('error', (err) => {
        onError?.();
        reject(new Error(mismatch ?? friendlyError(err, target.host, target.port)));
      });
      client.connect({
        host: target.host,
        port: target.port,
        username: target.username,
        privateKey: target.privateKey,
        readyTimeout: this.config.sshConnectTimeoutMs,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 4,
        hostVerifier: (blob: Buffer) => {
          const fp = fingerprintOf(blob);
          if (fp === target.hostKeySha256) return true;
          mismatch = `Host key of ${target.host} changed (got ${fp}, pinned ${target.hostKeySha256}). Refusing to connect; re-pin the host key if the server was rebuilt.`;
          return false;
        },
      });
    });
  }

  /**
   * An interactive login shell with a pseudo-terminal, on a connection of its
   * own (not the pool), so terminals never use up the channels deployments
   * need. Closing the returned session ends the connection.
   */
  async shell(target: SshTarget, size: { cols: number; rows: number }): Promise<ShellSession> {
    const client = new Client();
    client.on('error', () => undefined);
    try {
      await this.connect(client, target);
      const stream = await new Promise<ClientChannel>((resolve, reject) =>
        client.shell({ term: 'xterm-256color', cols: size.cols, rows: size.rows }, (err, s) => (err ? reject(err) : resolve(s))),
      );
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          stream.close();
        } catch {
          /* already closed */
        }
        client.end();
      };
      stream.on('close', close);
      client.on('close', close);
      return {
        stream,
        resize: (cols: number, rows: number) => {
          if (!closed) stream.setWindow(rows, cols, 0, 0);
        },
        close,
      };
    } catch (err) {
      client.end();
      throw err;
    }
  }

  private release(entry: PooledClient) {
    entry.channels = Math.max(0, entry.channels - 1);
    if (entry.channels === 0 && this.pool.get(entry.key) === entry) {
      entry.idleTimer = setTimeout(() => {
        entry.client.end();
        this.pool.delete(entry.key);
      }, IDLE_CLOSE_MS);
      entry.idleTimer.unref();
    }
  }

  /** Opens an exec channel; resolves once the channel exists. */
  private async open(target: SshTarget, command: string, pty: boolean): Promise<{ entry: PooledClient; stream: ClientChannel }> {
    const entry = await this.acquire(target);
    entry.channels++;
    try {
      const stream = await new Promise<ClientChannel>((resolve, reject) =>
        entry.client.exec(
          `${PATH_PREFIX} ${command}`,
          pty ? { pty: { term: 'dumb', cols: 200, rows: 50 } } : {},
          (err, s) => (err ? reject(err) : resolve(s)),
        ),
      );
      return { entry, stream };
    } catch (err) {
      this.release(entry);
      throw err;
    }
  }

  /**
   * Runs one command. Output is streamed to `onData` and collected (up to
   * 1 MB) unless `collect` is false. Abort or timeout closes the channel; with
   * `pty` the remote process group then gets SIGHUP and stops.
   */
  async exec(target: SshTarget, command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    if (opts.signal?.aborted) return { code: null, stdout: '', stderr: '', aborted: true, timedOut: false };
    const { entry, stream } = await this.open(target, command, !!opts.pty);
    return new Promise<ExecResult>((resolve) => {
      const result: ExecResult = { code: null, stdout: '', stderr: '', aborted: false, timedOut: false };
      const collect = opts.collect !== false;
      // One decoder per stream, so a character split across two chunks is
      // decoded whole instead of becoming two replacement characters.
      const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
      const take = (kind: 'stdout' | 'stderr', text: string) => {
        if (!text) return;
        if (collect && result[kind].length < COLLECT_LIMIT) result[kind] += text;
        opts.onData?.(opts.pty ? text.replace(/\r\n/g, '\n') : text, kind);
      };
      stream.on('data', (chunk: Buffer) => take('stdout', decoders.stdout.write(chunk)));
      stream.stderr.on('data', (chunk: Buffer) => take('stderr', decoders.stderr.write(chunk)));

      const stop = (why: 'aborted' | 'timedOut') => {
        result[why] = true;
        try {
          stream.signal('KILL');
        } catch {
          /* not all servers accept signals; closing is enough with a pty */
        }
        stream.close();
      };
      const timer = opts.timeoutMs ? setTimeout(() => stop('timedOut'), opts.timeoutMs) : null;
      const onAbort = () => stop('aborted');
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      stream.on('close', (code: number | null) => {
        take('stdout', decoders.stdout.end());
        take('stderr', decoders.stderr.end());
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        result.code = typeof code === 'number' ? code : null;
        this.release(entry);
        resolve(result);
      });

      if (opts.stdin !== undefined) stream.end(opts.stdin);
      else if (!opts.pty) stream.end();
    });
  }

  /**
   * Streams the stdout of `srcCommand` on one Server into the stdin of
   * `dstCommand` on another, with backpressure. Used to move Docker images.
   */
  async pipe(
    src: SshTarget,
    srcCommand: string,
    dst: SshTarget,
    dstCommand: string,
    opts: { signal?: AbortSignal; timeoutMs?: number; onProgress?: (bytes: number) => void } = {},
  ): Promise<{ src: ExecResult; dst: ExecResult; bytes: number }> {
    const a = await this.open(src, srcCommand, false);
    let b: { entry: PooledClient; stream: ClientChannel };
    try {
      b = await this.open(dst, dstCommand, false);
    } catch (err) {
      a.stream.close();
      throw err;
    }
    let bytes = 0;
    const settle = (side: { entry: PooledClient; stream: ClientChannel }) =>
      new Promise<ExecResult>((resolve) => {
        const r: ExecResult = { code: null, stdout: '', stderr: '', aborted: false, timedOut: false };
        side.stream.stderr.on('data', (c: Buffer) => {
          if (r.stderr.length < 64 * 1024) r.stderr += c.toString('utf8');
        });
        if (side === b) side.stream.on('data', (c: Buffer) => { if (r.stdout.length < 64 * 1024) r.stdout += c.toString('utf8'); });
        side.stream.on('close', (code: number | null) => {
          r.code = typeof code === 'number' ? code : null;
          this.release(side.entry);
          resolve(r);
        });
      });
    const srcDone = settle(a);
    const dstDone = settle(b);

    a.stream.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      opts.onProgress?.(bytes);
      if (!b.stream.write(chunk)) {
        a.stream.pause();
        b.stream.once('drain', () => a.stream.resume());
      }
    });
    a.stream.on('end', () => b.stream.end());
    a.stream.end();

    let killedBy: 'aborted' | 'timedOut' | null = null;
    const kill = (flag: 'aborted' | 'timedOut') => {
      killedBy = flag;
      for (const s of [a.stream, b.stream]) s.close();
    };
    const timer = opts.timeoutMs ? setTimeout(() => kill('timedOut'), opts.timeoutMs) : null;
    const onAbort = () => kill('aborted');
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const [srcResult, dstResult] = await Promise.all([srcDone, dstDone]);
    if (timer) clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
    const stoppedBy = killedBy as 'aborted' | 'timedOut' | null;
    if (stoppedBy) {
      srcResult[stoppedBy] = true;
      dstResult[stoppedBy] = true;
    }
    return { src: srcResult, dst: dstResult, bytes };
  }
}

function friendlyError(err: Error & { level?: string; code?: string }, host: string, port: number): string {
  const where = `${host}:${port}`;
  if (err.code === 'ECONNREFUSED') return `Connection refused by ${where}: is sshd running on that port?`;
  if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') return `Could not resolve ${host}`;
  if (err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH') return `${where} is unreachable`;
  if (err.code === 'ETIMEDOUT' || /Timed out/i.test(err.message)) return `Timed out connecting to ${where}`;
  if (err.level === 'client-authentication')
    return `${where} rejected the SSH key: add the public key to the user's ~/.ssh/authorized_keys`;
  return `SSH to ${where} failed: ${err.message}`;
}
