import { HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';

/** Flash shown once on the next admin page. */
export interface Flash {
  success?: string;
  error?: string;
  warning?: string;
  apiKey?: string;
  /** Extra one-time values a page may show (e.g. a webhook secret). */
  [key: string]: string | undefined;
}

export function session(req: Request): any {
  return (req as any).session;
}

export function setFlash(req: Request, flash: Flash) {
  const s = session(req);
  if (s) s.flash = flash;
}

export function takeFlash(req: Request): Flash | null {
  const s = session(req);
  const flash = s?.flash || null;
  if (s?.flash) delete s.flash;
  return flash;
}

/** Redirects after the session (and its flash) is saved. */
export function redirectWithSession(req: Request, res: Response, url: string) {
  const s = session(req);
  if (s && typeof s.save === 'function') s.save(() => res.redirect(url));
  else res.redirect(url);
}

/** Locals every admin page needs. */
export function pageLocals(req: Request, title: string, activeNav: string) {
  const s = session(req);
  return {
    title: `${title} — Dev Pulse`,
    activeNav,
    adminUser: s?.adminUser,
    csrfToken: s?.csrfToken,
    flash: takeFlash(req),
  };
}

/** A user-facing message for an error: HttpException text, else a fallback. */
export function errorText(err: unknown, fallback: string): string {
  return err instanceof HttpException ? err.message : fallback;
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const checked = (v: unknown): boolean => v === 'on' || v === 'true' || v === '1' || v === true;
/** A form field that may arrive as one string or several. */
export const strList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).filter((x): x is string => typeof x === 'string');
