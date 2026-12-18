import type { WebSocket } from 'ws';
import type { ShellSession } from '../../ssh/interfaces/ssh.interface';
/** What a one-time terminal ticket grants: one shell on one Server, for one signed-in session. */
export interface TerminalTicket {
  serverId: string;
  admin: string;
  /** The express-session id that asked for the ticket. */
  sessionId: string;
}

/** Messages the browser sends as text frames. Keystrokes and resizes only. */
export type TerminalClientMessage =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number };

/** Control messages Dev Pulse sends as text frames; terminal output goes as binary frames. */
export type TerminalServerMessage =
  | { type: 'ready'; server: string; login: string }
  | { type: 'exit'; reason: string }
  | { type: 'error'; message: string };

export interface OpenTerminal {
  ws: WebSocket;
  shell: ShellSession | null;
  server: string;
  admin: string;
  sessionId: string;
  openedAt: number;
  lastInput: number;
}
