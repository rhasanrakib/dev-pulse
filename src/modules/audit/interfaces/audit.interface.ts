/** Who did it, as the controllers know them. */
export interface AuditActor {
  id?: string | null;
  name: string;
}

export interface AuditEntry {
  area: string;
  action: string;
  outcome: 'ok' | 'failed';
  target: string;
  targetId?: string | null;
  detail?: string;
}
