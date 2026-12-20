import { BadRequestException, Body, Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { Area } from '../../common/decorators/area.decorator';
import { errorText, pageLocals, redirectWithSession, session, setFlash, str } from '../../common/methods/admin-page';
import { accessSummary, normalizeAccess } from '../../common/methods/access';
import { ROLE_PRESETS } from '../../common/constants/access.constants';
import { AREA_HINTS, AREA_LABELS, AREAS, LEVEL_LABELS, LEVELS, ROLE_LABELS, ROLES } from '../../common/constants/access.constants';
import type { CurrentUser } from '../admin-auth/interfaces/admin-user.interface';
import { UsersService, actorName } from './services/users.service';
import { INVITE_DAYS, RESET_MINUTES } from '../../common/constants/users.constants';
import type { UserInput } from './interfaces/users.interface';
import { AccountMailService } from './services/account-mail.service';
import { TwoFactorService } from '../admin-auth/services/two-factor.service';
import { inviteEmail, resetEmail } from './account-mail.templates';

const current = (req: Request): CurrentUser => (req as any).currentUser;

/** Locals the invite and edit forms share. */
const accessLocals = {
  areas: AREAS,
  areaLabels: AREA_LABELS,
  areaHints: AREA_HINTS,
  levels: LEVELS,
  levelLabels: LEVEL_LABELS,
  roles: ROLES,
  roleLabels: ROLE_LABELS,
  presets: ROLE_PRESETS,
};

/** Reads the access grid: fields named `access[notify]` arrive as an object or flat keys. */
function formInput(body: Record<string, any>): UserInput {
  const access = typeof body.access === 'object' && body.access
    ? body.access
    : Object.fromEntries(AREAS.map((a) => [a, body[`access[${a}]`]]));
  return { email: body.email, name: body.name, role: body.role, access };
}

@Controller('users')
@UseGuards(AdminAuthGuard, CsrfGuard)
@Area('admin')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly mail: AccountMailService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  /** A full link for the admin to copy: APP_URL, else the address they are using now. */
  private copyLink(req: Request, path: string): string {
    return this.mail.link(path) ?? `${req.protocol}://${req.get('host')}${path}`;
  }

  /**
   * Emails a link when account email is set up; otherwise, or when sending
   * fails, shows it once for the admin to pass on.
   */
  private async deliver(
    req: Request,
    to: string,
    path: string,
    build: (url: string) => Parameters<AccountMailService['send']>[1],
    purpose: string,
    done: string,
    label: string,
  ) {
    const state = await this.mail.state();
    if (state.ready) {
      const problem = await this.mail.send(to, build(this.mail.link(path)!), purpose);
      if (!problem) return setFlash(req, { success: `${done} Sent to ${to}.` });
      return setFlash(req, { warning: `${problem}. Send them this link yourself.`, link: this.copyLink(req, path), linkLabel: label });
    }
    setFlash(req, { success: done, link: this.copyLink(req, path), linkLabel: label });
  }

  @Get()
  async index(@Req() req: Request, @Res() res: Response) {
    const users = await this.users.list();
    return res.render('admin/users/index', {
      ...pageLocals(req, 'Users', 'users'),
      users,
      me: current(req),
      mail: await this.mail.state(),
      summary: (u: { access: unknown }) => accessSummary(normalizeAccess(u.access)),
      roleLabels: ROLE_LABELS,
      now: Date.now(),
      twoFactorEnabled: this.twoFactor.enabled,
    });
  }

  @Get('new')
  async newForm(@Req() req: Request, @Res() res: Response) {
    const s = session(req);
    const draft = s?.userDraft ?? { role: 'viewer', access: ROLE_PRESETS.viewer };
    if (s) delete s.userDraft;
    return res.render('admin/users/form', {
      ...pageLocals(req, 'Invite a User', 'users'),
      ...accessLocals,
      pageClass: 'page-narrow',
      mode: 'new',
      user: null,
      draft: { ...draft, access: normalizeAccess(draft.access) },
      me: current(req),
      mail: await this.mail.state(),
      inviteDays: INVITE_DAYS,
    });
  }

  @Post()
  async invite(@Req() req: Request, @Res() res: Response, @Body() body: Record<string, any>) {
    const input = formInput(body);
    try {
      const { user, token } = await this.users.invite(current(req), input);
      const inviter = actorName(current(req));
      await this.deliver(
        req,
        user.email!,
        `/invite/${token}`,
        (url) => inviteEmail({ inviter, role: ROLE_LABELS[user.role], url, days: INVITE_DAYS }),
        `invitation for user ${user._id}`,
        `Invited ${user.email}.`,
        'Invitation link',
      );
      return redirectWithSession(req, res, '/users');
    } catch (err) {
      const s = session(req);
      if (s) s.userDraft = { email: str(input.email), name: str(input.name), role: str(input.role), access: input.access };
      setFlash(req, { error: errorText(err, 'The invitation could not be created') });
      return redirectWithSession(req, res, '/users/new');
    }
  }

  @Get(':id')
  async editForm(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const user = await this.users.get(id);
    return res.render('admin/users/form', {
      ...pageLocals(req, user.name || user.email || 'User', 'users'),
      ...accessLocals,
      pageClass: 'page-narrow',
      mode: 'edit',
      user,
      draft: { email: user.email, name: user.name, role: user.role, access: normalizeAccess(user.access) },
      me: current(req),
      mail: await this.mail.state(),
      inviteDays: INVITE_DAYS,
    });
  }

  @Post(':id')
  async update(@Param('id') id: string, @Req() req: Request, @Res() res: Response, @Body() body: Record<string, any>) {
    try {
      const user = await this.users.update(current(req), id, formInput(body));
      setFlash(req, { success: `Saved ${user.name || user.email}. Their access changes on their next click.` });
      return redirectWithSession(req, res, '/users');
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The User could not be saved') });
      return redirectWithSession(req, res, `/users/${encodeURIComponent(id)}`);
    }
  }

  @Post(':id/invite')
  async resend(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const { user, token } = await this.users.renewInvite(current(req), id);
      const inviter = actorName(current(req));
      await this.deliver(
        req,
        user.email!,
        `/invite/${token}`,
        (url) => inviteEmail({ inviter, role: ROLE_LABELS[user.role], url, days: INVITE_DAYS }),
        `invitation for user ${user._id}`,
        `New invitation for ${user.email}; the old link no longer works.`,
        'Invitation link',
      );
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The invitation could not be renewed') });
    }
    return redirectWithSession(req, res, '/users');
  }

  @Post(':id/reset')
  async reset(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const user = await this.users.get(id);
      if (user.role === 'owner' && current(req).role !== 'owner') {
        setFlash(req, { error: "Only an Owner can reset an Owner's password" });
        return redirectWithSession(req, res, '/users');
      }
      const token = await this.users.startReset(user);
      await this.deliver(
        req,
        user.email!,
        `/reset-password/${token}`,
        (url) => resetEmail({ url, minutes: RESET_MINUTES }),
        `password reset for user ${user._id}`,
        `Password reset link for ${user.email}; it works once, for ${RESET_MINUTES} minutes.`,
        'Password reset link',
      );
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The reset link could not be made') });
    }
    return redirectWithSession(req, res, '/users');
  }

  @Post(':id/authenticator/reset')
  async resetAuthenticator(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      if (!this.twoFactor.enabled) throw new BadRequestException('Authenticators are turned off on this Dev Pulse (TWO_FACTOR_ENABLED=false)');
      const user = await this.users.checkAuthenticatorReset(current(req), id);
      await this.twoFactor.reset(String(user._id));
      setFlash(req, { success: `Reset the authenticator of ${user.name || user.email}. They are signed out, and set up a new one when they next sign in.` });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The authenticator could not be reset') });
    }
    return redirectWithSession(req, res, '/users');
  }

  @Post(':id/delete')
  async remove(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const user = await this.users.remove(current(req), id);
      setFlash(req, { success: `Removed ${user.name || user.email}. They are signed out on their next click.` });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The User could not be removed') });
    }
    return redirectWithSession(req, res, '/users');
  }
}
