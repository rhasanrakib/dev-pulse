import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { AdminAuthService } from '../admin-auth/services/admin-auth.service';
import { TwoFactorService } from '../admin-auth/services/two-factor.service';
import { AdminRateLimiterService } from '../admin-auth/services/admin-rate-limiter.service';
import { Area } from '../../common/decorators/area.decorator';
import { errorText, pageLocals, redirectWithSession, session, setFlash } from '../../common/methods/admin-page';
import { accessSummary } from '../../common/methods/access';
import { ROLE_LABELS } from '../../common/constants/access.constants';
import { newPasswordIssue } from '../../common/methods/password-policy';
import { PASSWORD_MIN } from '../../common/constants/password-policy.constants';
import type { CurrentUser } from '../admin-auth/interfaces/admin-user.interface';
import { UsersService } from './services/users.service';

const current = (req: Request): CurrentUser => (req as any).currentUser;

/** The signed-in User's own name, email, password and sessions. */
@Controller('account')
@UseGuards(AdminAuthGuard, CsrfGuard)
@Area(null)
export class AccountController {
  constructor(
    private readonly users: UsersService,
    private readonly auth: AdminAuthService,
    private readonly twoFactor: TwoFactorService,
    private readonly limiter: AdminRateLimiterService,
  ) {}

  /**
   * Checks the password and an authenticator (or recovery) code before a
   * change to the authenticator itself. Null when both are right, else why.
   */
  private async confirm(me: CurrentUser, body: Record<string, string>): Promise<string | null> {
    if (!this.twoFactor.enabled) return 'Authenticators are turned off on this Dev Pulse (TWO_FACTOR_ENABLED=false)';
    if (await this.limiter.isOver('account-confirm', me.id, 10)) return 'Too many wrong attempts. Try again in 15 minutes.';
    const passwordOk = await this.auth.checkPassword(me.id, typeof body.currentPassword === 'string' ? body.currentPassword : '');
    const codeOk = passwordOk && (await this.twoFactor.verify(me.id, body.code)) !== null;
    if (passwordOk && codeOk) return null;
    await this.limiter.hit('account-confirm', me.id, 10, 15 * 60);
    return passwordOk ? "That authenticator code didn't work" : 'Your current password is wrong';
  }

  private codesPage(req: Request, res: Response, codes: string[]) {
    res.setHeader('Cache-Control', 'no-store');
    return res.render('auth/recovery-codes', { title: 'Your recovery codes — Dev Pulse', csrfToken: session(req)?.csrfToken, flash: {}, codes, next: '/account' });
  }

  @Post('recovery-codes')
  async recoveryCodes(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    const problem = await this.confirm(current(req), body);
    if (problem) {
      setFlash(req, { error: problem });
      return redirectWithSession(req, res, '/account#account-authenticator');
    }
    return this.codesPage(req, res, await this.twoFactor.renewRecoveryCodes(current(req).id));
  }

  /** Moving to a new phone: confirm with the old one, then scan a new code. */
  @Post('authenticator/start')
  async startNewAuthenticator(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    const problem = await this.confirm(current(req), body);
    if (problem) {
      setFlash(req, { error: problem });
      return redirectWithSession(req, res, '/account#account-authenticator');
    }
    session(req).newAuthenticator = { secretEncrypted: this.twoFactor.newSetup(), at: Date.now() };
    return redirectWithSession(req, res, '/account/authenticator');
  }

  private newSetup(req: Request): string | null {
    const pending = session(req)?.newAuthenticator;
    return pending && Date.now() - pending.at < 10 * 60 * 1000 ? pending.secretEncrypted : null;
  }

  @Get('authenticator')
  async newAuthenticatorPage(@Req() req: Request, @Res() res: Response) {
    const secret = this.twoFactor.enabled ? this.newSetup(req) : null;
    if (!secret) return res.redirect('/account');
    res.setHeader('Cache-Control', 'no-store');
    return res.render('auth/setup', {
      title: 'Set up a new authenticator — Dev Pulse',
      csrfToken: session(req)?.csrfToken,
      flash: {},
      ...(await this.twoFactor.setupView(secret, current(req).email || 'Dev Pulse')),
      action: '/account/authenticator',
      cancelHref: '/account',
    });
  }

  @Post('authenticator')
  async saveNewAuthenticator(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    const secret = this.twoFactor.enabled ? this.newSetup(req) : null;
    if (!secret) return res.redirect('/account');
    try {
      const codes = await this.twoFactor.enable(current(req).id, secret, body.code);
      delete session(req).newAuthenticator;
      return this.codesPage(req, res, codes);
    } catch (err) {
      res.setHeader('Cache-Control', 'no-store');
      return res.render('auth/setup', {
        title: 'Set up a new authenticator — Dev Pulse',
        csrfToken: session(req)?.csrfToken,
        flash: { error: errorText(err, 'That code did not match') },
        ...(await this.twoFactor.setupView(secret, current(req).email || 'Dev Pulse')),
        action: '/account/authenticator',
        cancelHref: '/account',
      });
    }
  }

  @Get()
  async show(@Req() req: Request, @Res() res: Response) {
    const me = current(req);
    const user = await this.users.get(me.id);
    return res.render('admin/account', {
      ...pageLocals(req, 'Account', 'account'),
      pageClass: 'page-narrow',
      me,
      user,
      roleLabel: ROLE_LABELS[me.role],
      summary: accessSummary(me.access),
      passwordMin: PASSWORD_MIN,
      recoveryLeft: user.recoveryCodes?.length ?? 0,
      twoFactorEnabled: this.twoFactor.enabled,
    });
  }

  @Post('name')
  async name(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    await this.users.setName(current(req).id, body.name);
    setFlash(req, { success: 'Name saved.' });
    return redirectWithSession(req, res, '/account');
  }

  @Post('email')
  async email(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    try {
      const email = await this.users.changeEmail(current(req).id, body.email, typeof body.currentPassword === 'string' ? body.currentPassword : '');
      const s = session(req);
      s.adminUser = { ...s.adminUser, email };
      delete s.adminUser.needsEmail;
      setFlash(req, { success: `You now sign in with ${email}.` });
      return redirectWithSession(req, res, s.adminUser && current(req).needsEmail ? '/dashboard' : '/account');
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The email could not be changed') });
      return redirectWithSession(req, res, '/account');
    }
  }

  @Post('password')
  async password(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, string>) {
    const me = current(req);
    // `field` puts the message under the input it is about (account.ejs)
    if (!body.currentPassword) {
      setFlash(req, { error: 'Enter your current password', field: 'currentPassword' });
      return redirectWithSession(req, res, '/account#account-password');
    }
    const problem = newPasswordIssue(body.newPassword, body.confirmPassword, me.email);
    if (problem) {
      setFlash(req, { error: problem.message, field: problem.field === 'confirm' ? 'confirmPassword' : 'newPassword' });
      return redirectWithSession(req, res, '/account#account-password');
    }
    const version = await this.auth.changePassword(me.id, body.currentPassword, body.newPassword);
    if (version === null) {
      setFlash(req, { error: 'Your current password is wrong', field: 'currentPassword' });
      return redirectWithSession(req, res, '/account#account-password');
    }
    // This session stays signed in; every other one is signed out
    session(req).adminUser = { ...session(req).adminUser, v: version };
    setFlash(req, { success: 'Password changed. Your other sessions were signed out.' });
    return redirectWithSession(req, res, '/account');
  }

  @Post('sign-out-others')
  async signOutOthers(@Req() req: Request, @Res() res: Response) {
    const version = await this.users.signOutOthers(current(req).id);
    session(req).adminUser = { ...session(req).adminUser, v: version };
    setFlash(req, { success: 'Signed out of every other session.' });
    return redirectWithSession(req, res, '/account');
  }
}
