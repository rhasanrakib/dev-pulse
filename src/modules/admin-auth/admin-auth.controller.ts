import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthService } from './services/admin-auth.service';
import { AdminRateLimiterService } from './services/admin-rate-limiter.service';
import { CsrfGuard } from './guards/csrf.guard';
import { AppConfigService } from '../config/app-config.service';
import { TwoFactorService } from './services/two-factor.service';
import { normalizeEmail } from '../../common/methods/auth-token';
import type { PendingSignIn } from '../../common/interfaces/admin-auth.interface';

const LOGIN_FAILED = 'Wrong email or password';
const PENDING_MS = 10 * 60 * 1000;
const MAX_CODE_TRIES = 5;

@Controller()
@UseGuards(CsrfGuard)
export class AdminAuthController {
  constructor(
    private readonly authService: AdminAuthService,
    private readonly rateLimiter: AdminRateLimiterService,
    private readonly config: AppConfigService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  private renderLogin(req: Request, res: Response, status: number, flash: Record<string, string> | null, email = '') {
    const session = (req as any).session;
    return res.status(status).render('admin/login', {
      title: 'Sign in — Dev Pulse',
      flash: flash || {},
      csrfToken: session?.csrfToken,
      email,
    });
  }

  @Get('login')
  getLogin(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    if (session?.adminUser) {
      return res.redirect('/dashboard');
    }
    const flash = session?.flash || {};
    if (session) delete session.flash;
    return this.renderLogin(req, res, 200, flash);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async postLogin(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: Record<string, string>,
  ) {
    const session = (req as any).session;
    const ip = req.ip || req.socket.remoteAddress || '127.0.0.1';
    const login = typeof body.email === 'string' ? body.email.trim() : typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const shown = login.slice(0, 254);
    const perAccount = normalizeEmail(login) ?? login.toLowerCase();
    const limit = this.config.rateLimitLoginPer15Min;

    if (
      (await this.rateLimiter.isRateLimited(ip)) ||
      (perAccount && (await this.rateLimiter.isOver('login-account', perAccount, limit)))
    ) {
      return this.renderLogin(req, res, HttpStatus.TOO_MANY_REQUESTS, {
        error: 'Too many sign-in attempts. Try again in 15 minutes.',
      }, shown);
    }

    if (!login || !password) {
      await this.rateLimiter.recordAttempt(ip);
      return this.renderLogin(req, res, HttpStatus.OK, { error: 'Enter your email and password' }, shown);
    }

    const user = await this.authService.validateUser(login, password);
    if (!user) {
      await this.rateLimiter.recordAttempt(ip);
      await this.rateLimiter.hit('login-account', perAccount, limit, 15 * 60);
      return this.renderLogin(req, res, HttpStatus.OK, { error: LOGIN_FAILED }, shown);
    }

    await this.rateLimiter.reset(ip);

    if (!this.twoFactor.enabled) {
      // TWO_FACTOR_ENABLED=false: the password is enough
      await this.rateLimiter.clear('login-account', perAccount);
      const pending: PendingSignIn = { id: String(user._id), v: user.sessionVersion ?? 0, at: Date.now(), tries: 0, account: perAccount, step: 'verify' };
      return res.redirect((await this.finish(req, pending)) ? '/dashboard' : '/login');
    }

    // The password was right; the authenticator comes next (set up first if there is none)
    session.pendingSignIn = {
      id: String(user._id),
      v: user.sessionVersion ?? 0,
      at: Date.now(),
      tries: 0,
      account: perAccount,
      ...(user.totp ? { step: 'verify' } : { step: 'setup', secretEncrypted: this.twoFactor.newSetup() }),
    } satisfies PendingSignIn;
    session.save(() => res.redirect(user.totp ? '/login/verify' : '/login/setup'));
  }

  /** The half-finished sign-in in this session, if it is still fresh. */
  private pending(req: Request, step: PendingSignIn['step']): PendingSignIn | null {
    if (!this.twoFactor.enabled) return null; // no code steps while TWO_FACTOR_ENABLED=false
    const p = (req as any).session?.pendingSignIn as PendingSignIn | undefined;
    if (!p || p.step !== step || Date.now() - p.at > PENDING_MS) return null;
    return p;
  }

  /** Ends a sign-in: a new session id, then the User is in. */
  private async finish(req: Request, pending: PendingSignIn, flash?: Record<string, string>) {
    const user = await this.authService.findById(pending.id);
    // Gone, not active, or signed out everywhere (say, a password reset) since the password step
    if (!user || user.status !== 'active' || (user.sessionVersion ?? 0) !== pending.v) return false;
    await new Promise<void>((done) => (req as any).session.regenerate(() => done()));
    const fresh = (req as any).session;
    fresh.adminUser = this.authService.sessionUser(user);
    if (flash) fresh.flash = flash;
    if (!user.email) fresh.flash = { warning: 'Dev Pulse now signs in with email. Add yours to keep signing in.' };
    await new Promise<void>((done) => fresh.save(() => done()));
    return true;
  }

  private authPage(req: Request, res: Response, view: string, status: number, locals: Record<string, unknown>) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(status).render(view, { csrfToken: (req as any).session?.csrfToken, flash: {}, ...locals });
  }

  @Get('login/verify')
  verifyPage(@Req() req: Request, @Res() res: Response) {
    if (!this.pending(req, 'verify')) return res.redirect('/login');
    return this.authPage(req, res, 'auth/verify', 200, { title: 'Authenticator code — Dev Pulse' });
  }

  @Post('login/verify')
  async verify(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    const p = this.pending(req, 'verify');
    if (!p) return res.redirect('/login');
    const kind = await this.twoFactor.verify(p.id, body.code);
    if (!kind) {
      p.tries += 1;
      await this.rateLimiter.hit('login-account', p.account, this.config.rateLimitLoginPer15Min, 15 * 60);
      if (p.tries >= MAX_CODE_TRIES) {
        delete (req as any).session.pendingSignIn;
        (req as any).session.flash = { error: 'Too many wrong codes. Sign in again.' };
        return (req as any).session.save(() => res.redirect('/login'));
      }
      return this.authPage(req, res, 'auth/verify', 200, {
        title: 'Authenticator code — Dev Pulse',
        flash: { error: "That code didn't work. Use the newest code from your app, or a recovery code." },
      });
    }
    await this.rateLimiter.clear('login-account', p.account);
    const left = kind === 'recovery' ? await this.authService.recoveryCodesLeft(p.id) : null;
    const ok = await this.finish(
      req,
      p,
      kind === 'recovery'
        ? { warning: `You used a recovery code; ${left} left. If your phone is gone, set up a new authenticator under Account.` }
        : undefined,
    );
    return res.redirect(ok ? '/dashboard' : '/login');
  }

  @Get('login/setup')
  async setupPage(@Req() req: Request, @Res() res: Response) {
    const p = this.pending(req, 'setup');
    if (!p?.secretEncrypted) return res.redirect('/login');
    const user = await this.authService.findById(p.id);
    if (!user) return res.redirect('/login');
    return this.authPage(req, res, 'auth/setup', 200, {
      title: 'Set up your authenticator — Dev Pulse',
      ...(await this.twoFactor.setupView(p.secretEncrypted, user.email || user.username || 'Dev Pulse')),
      action: '/login/setup',
    });
  }

  @Post('login/setup')
  async setup(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    const p = this.pending(req, 'setup');
    if (!p?.secretEncrypted) return res.redirect('/login');
    let codes: string[];
    try {
      codes = await this.twoFactor.enable(p.id, p.secretEncrypted, body.code);
    } catch (err) {
      const user = await this.authService.findById(p.id);
      return this.authPage(req, res, 'auth/setup', 200, {
        title: 'Set up your authenticator — Dev Pulse',
        ...(await this.twoFactor.setupView(p.secretEncrypted, user?.email || user?.username || 'Dev Pulse')),
        action: '/login/setup',
        flash: { error: err instanceof Error ? err.message : 'That code did not match' },
      });
    }
    if (!(await this.finish(req, p))) return res.redirect('/login');
    return this.authPage(req, res, 'auth/recovery-codes', 200, {
      title: 'Your recovery codes — Dev Pulse',
      codes,
      next: '/dashboard',
    });
  }

  @Post('logout')
  postLogout(@Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    if (session) {
      session.destroy(() => {
        res.clearCookie('connect.sid');
        return res.redirect('/login');
      });
    } else {
      return res.redirect('/login');
    }
  }
}
