import type { Client } from 'ssh2';
/** Everything needed to open a verified SSH connection to a Server. */
export interface SshTarget {
  /** Server id; connections are pooled per Server. */
  id: string;
  host: string;
  port: number;
  username: string;
  /** Decrypted OpenSSH private key. Never logged. */
  privateKey: string;
  /** The pinned host key, `SHA256:<base64>`. */
  hostKeySha256: string;
  /** Changes when connection settings change, so stale connections are dropped. */
  version: string;
  /** Prefix privileged commands with `sudo -n`. */
  useSudo: boolean;
}

/** An interactive shell on a Server (see SshService.shell). */
export interface ShellSession {
  /** Duplex: write keystrokes, read terminal output. */
  stream: import('ssh2').ClientChannel;
  resize(cols: number, rows: number): void;
  /** Ends the shell and its connection. Safe to call twice. */
  close(): void;
}

export interface HostKeyInfo {
  algorithm: string;
  fingerprint: string;
}

export interface ExecOptions {
  /** Written to the command's stdin, then stdin is closed. */
  stdin?: string | Buffer;
  /** Called with each output chunk as it arrives. */
  onData?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Allocate a pseudo-terminal so closing the channel stops the remote process group. */
  pty?: boolean;
  /** Keep output in the result (default true, capped at 1 MB). */
  collect?: boolean;
}

export interface ExecResult {
  /** Exit code; null when the channel closed without one. */
  code: number | null;
  stdout: string;
  stderr: string;
  aborted: boolean;
  timedOut: boolean;
}

export interface PooledClient {
  key: string;
  client: Client;
  ready: Promise<Client>;
  channels: number;
  idleTimer: NodeJS.Timeout | null;
}
