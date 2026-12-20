import { Body, Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { TwoFactorService } from '../admin-auth/services/two-factor.service';
import type { PendingSignIn } from '../../common/interfaces/admin-auth.interface';
import { AdminRateLimiterService } from '../admin-auth/services/admin-rate-limiter.service';
import { errorText, session } from '../../common/methods/admin-page';
import { normalizeEmail } from '../../common/methods/auth-token';
import { newPasswordIssue } from '../../common/methods/password-policy';
import { PASSWORD_MIN } from '../../common/constants/password-policy.constants';
import { UsersService } from './services/users.service';
import { RESET_MINUTES } from '../../common/constants/users.constants';
import { AccountMailService } from './services/account-mail.service';
import { passwordChangedEmail, resetEmail } from './account-mail.templates';

const FORGOT_PER_HOUR = 3;
const FORGOT_SENT = 'If that email has an account, a reset link is on its way. It works once, for 60 minutes.';

/**
 * Pages for people who are not signed in: accepting an invitation, and
 * resetting a forgotten password. Links carry a secret token, so these pages
 * are never cached and never send a Referer.
 */
@Controller()
@UseGuards(CsrfGuard)
export class PublicAuthController {
  constructor(
    private readonly users: UsersService,
    private readonly twoFactor: TwoFactorService,
    private readonly mail: AccountMailService,
    private readonly limiter: AdminRateLimiterService,
  ) {}

  private page(req: Request, res: Response, view: string, status: number, locals: Record<string, unknown>) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return res.status(status).render(view, {
      csrfToken: session(req)?.csrfToken,
      flash: {},
      passwordMin: PASSWORD_MIN,
      ...locals,
    });
  }

  private ip(req: Request) {
    return req.ip || req.socket.remoteAddress || '127.0.0.1';
  }

  // Invitations

  @Get('invite/:token')
  async invitePage(@Param('token') token: string, @Req() req: Request, @Res() res: Response) {
    const user = await this.users.findInvite(token);
    if (!user) {
      return this.page(req, res, 'auth/link-expired', 410, {
        title: 'Invitation expired — Dev Pulse',
        heading: 'This invitation has expired or was already used',
        message: 'Ask the person who invited you to send a new one.',
      });
    }
    return this.page(req, res, 'auth/invite', 200, {
      title: 'Join Dev Pulse',
      token,
      email: user.email,
      name: user.name ?? '',
      invitedBy: user.invite?.invitedBy ?? null,
    });
  }

  @Post('invite')
  async accept(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    if (await this.limiter.hit('invite', this.ip(req), 20, 15 * 60)) {
      return this.page(req, res, 'auth/link-expired', 429, {
        title: 'Too many attempts — Dev Pulse',
        heading: 'Too many attempts',
        message: 'Try again in 15 minutes.',
      });
    }
    const user = await this.users.findInvite(body.token);
    if (!user) return res.redirect(303, `/invite/expired`);
    const problem = newPasswordIssue(body.password, body.confirmPassword, user.email);
    if (problem) {
      return this.page(req, res, 'auth/invite', 200, {
        title: 'Join Dev Pulse',
        token: body.token,
        email: user.email,
        name: typeof body.name === 'string' ? body.name : '',
        invitedBy: user.invite?.invitedBy ?? null,
        flash: { error: problem.message, field: problem.field === 'confirm' ? 'confirmPassword' : 'password' },
      });
    }
    try {
      const active = await this.users.acceptInvite(body.token, body.name, body.password);
      await new Promise<void>((done) => session(req).regenerate(() => done()));
      const s = session(req);
      if (!this.twoFactor.enabled) {
        // TWO_FACTOR_ENABLED=false: no authenticator to set up, so sign in with the new password
        s.flash = { success: 'Your account is ready. Sign in with your email and password.' };
        await new Promise<void>((done) => s.save(() => done()));
        return res.redirect(303, '/login');
      }
      // Every User has an authenticator: set it up before the first sign-in completes
      s.pendingSignIn = {
        id: String(active._id),
        v: active.sessionVersion ?? 0,
        at: Date.now(),
        tries: 0,
        account: active.email!,
        step: 'setup',
        secretEncrypted: this.twoFactor.newSetup(),
      } satisfies PendingSignIn;
      await new Promise<void>((done) => s.save(() => done()));
      return res.redirect(303, '/login/setup');
    } catch (err) {
      return this.page(req, res, 'auth/link-expired', 400, {
        title: 'Invitation — Dev Pulse',
        heading: 'The invitation could not be accepted',
        message: errorText(err, 'Ask the person who invited you to send a new one.'),
      });
    }
  }

  // Forgotten password

  @Get('forgot-password')
  async forgotPage(@Req() req: Request, @Res() res: Response) {
    return this.page(req, res, 'auth/forgot', 200, {
      title: 'Forgot password — Dev Pulse',
      mailReady: (await this.mail.state()).ready,
      email: '',
    });
  }

  @Post('forgot-password')
  async forgot(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    const mailReady = (await this.mail.state()).ready;
    const email = normalizeEmail(body.email);
    const locals = { title: 'Forgot password — Dev Pulse', mailReady, email: typeof body.email === 'string' ? body.email.slice(0, 254) : '' };
    if (!email) return this.page(req, res, 'auth/forgot', 200, { ...locals, flash: { error: 'Enter your email address' } });

    const ipLimited = await this.limiter.hit('forgot-ip', this.ip(req), 10, 3600);
    const emailLimited = await this.limiter.hit('forgot-email', email, FORGOT_PER_HOUR, 3600);
    if (ipLimited) {
      return this.page(req, res, 'auth/forgot', 429, { ...locals, flash: { error: 'Too many requests. Try again in an hour.' } });
    }
    // The same answer whether or not the email has an account
    if (mailReady && !emailLimited) {
      const user = await this.users.findActiveByEmail(email);
      if (user) {
        const token = await this.users.startReset(user);
        await this.mail.send(
          email,
          resetEmail({ url: this.mail.link(`/reset-password/${token}`)!, minutes: RESET_MINUTES }),
          `password reset for user ${user._id}`,
        );
      }
    }
    return this.page(req, res, 'auth/forgot', 200, { ...locals, sent: true, flash: { success: FORGOT_SENT } });
  }

  @Get('reset-password/:token')
  async resetPage(@Param('token') token: string, @Req() req: Request, @Res() res: Response) {
    const user = await this.users.findReset(token);
    if (!user) {
      return this.page(req, res, 'auth/link-expired', 410, {
        title: 'Reset link expired — Dev Pulse',
        heading: 'This reset link has expired or was already used',
        message: 'Ask for a new one.',
        retry: '/forgot-password',
      });
    }
    return this.page(req, res, 'auth/reset', 200, { title: 'Choose a new password — Dev Pulse', token, email: user.email });
  }

  @Post('reset-password')
  async reset(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    if (await this.limiter.hit('reset', this.ip(req), 20, 15 * 60)) {
      return this.page(req, res, 'auth/link-expired', 429, {
        title: 'Too many attempts — Dev Pulse',
        heading: 'Too many attempts',
        message: 'Try again in 15 minutes.',
      });
    }
    const user = await this.users.findReset(body.token);
    if (!user) return res.redirect(303, '/reset-password/expired');
    const problem = newPasswordIssue(body.password, body.confirmPassword, user.email);
    if (problem) {
      return this.page(req, res, 'auth/reset', 200, {
        title: 'Choose a new password — Dev Pulse',
        token: body.token,
        email: user.email,
        flash: { error: problem.message, field: problem.field === 'confirm' ? 'confirmPassword' : 'password' },
      });
    }
    try {
      const updated = await this.users.completeReset(body.token, body.password);
      await this.limiter.reset(this.ip(req));
      await this.limiter.clear('login-account', updated.email!);
      await this.mail.send(
        updated.email!,
        passwordChangedEmail({ when: new Date().toUTCString() }),
        `password changed notice for user ${updated._id}`,
      );
      session(req).flash = { success: 'Password changed, and every session signed out. Sign in with your new password.' };
      await new Promise<void>((done) => session(req).save(() => done()));
      return res.redirect(303, '/login');
    } catch (err) {
      return this.page(req, res, 'auth/link-expired', 400, {
        title: 'Reset link — Dev Pulse',
        heading: 'The password could not be changed',
        message: errorText(err, 'Ask for a new reset link.'),
        retry: '/forgot-password',
      });
    }
  }
}
