import { Body, Controller, Get, HttpException, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ProjectsService } from '../projects/projects.service';
import { parseAddressList, normalizePhone, isE164, isEmailAddress } from '../../common/methods/address-list';
import { MessagesService } from './messages.service';
import { MAX_ATTACHMENTS } from '../../common/methods/attachment-policy';
import { AppConfigService } from '../config/app-config.service';
import { MAX_SMS_LENGTH } from './messages.constants';
import { Area } from '../../common/decorators/area.decorator';

function redirectWithSession(req: Request, res: Response, url: string) {
  const session = (req as any).session;
  if (session && typeof session.save === 'function') {
    session.save(() => res.redirect(url));
  } else {
    res.redirect(url);
  }
}

function takeFlash(req: Request) {
  const session = (req as any).session;
  const flash = session?.flash || null;
  if (session?.flash) delete session.flash;
  return flash;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Fields of the Compose form kept across a failed send (never attachments). */
interface ComposeDraft {
  channel: 'email' | 'sms';
  projectId: string;
  integrationId: string;
  to: string;
  cc?: string;
  bcc?: string;
  replyTo?: string;
  subject?: string;
  text?: string;
  html?: string;
  message?: string;
}

@Controller('admin/messages')
@Area('notify')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class MessagesController {
  constructor(
    private readonly messages: MessagesService,
    private readonly projects: ProjectsService,
    private readonly config: AppConfigService,
  ) {}

  private base(req: Request, title: string) {
    const session = (req as any).session;
    return {
      title: `${title} — Dev Pulse`,
      activeNav: 'messages',
      adminUser: session?.adminUser,
      csrfToken: session?.csrfToken,
      flash: takeFlash(req),
    };
  }

  @Get()
  async list(@Req() req: Request, @Res() res: Response, @Query() query: Record<string, string>) {
    const filter = {
      projectId: str(query.projectId),
      channel: str(query.channel),
      status: str(query.status),
      q: str(query.q),
      page: Number(query.page) || 1,
    };
    const [result, projects] = await Promise.all([this.messages.list(filter), this.projects.findAll()]);
    const projectsById = Object.fromEntries(projects.map((p) => [p._id.toString(), p]));
    const params = new URLSearchParams(
      Object.entries(filter).filter(([k, v]) => k !== 'page' && v) as [string, string][],
    ).toString();
    return res.render('admin/messages/index', {
      ...this.base(req, 'Messages'),
      ...result,
      filter,
      filterQuery: params,
      projects,
      projectsById,
    });
  }

  @Get('new')
  async compose(@Req() req: Request, @Res() res: Response, @Query() query: Record<string, string>) {
    const session = (req as any).session;
    const draft: ComposeDraft | null = session?.composeDraft ?? null;
    if (session?.composeDraft) delete session.composeDraft;

    const channel = (draft?.channel ?? (query.channel === 'sms' ? 'sms' : 'email')) as 'email' | 'sms';
    const projects = await this.projects.findAll();
    const projectId = draft?.projectId || str(query.projectId) || projects[0]?._id.toString() || '';
    const project = projects.find((p) => p._id.toString() === projectId) ?? null;
    const integrations = project
      ? await this.projects.findMessagingIntegrations(projectId)
      : { email: [], sms: [] };
    const options = channel === 'email' ? integrations.email : integrations.sms;
    const defaultId = channel === 'email' ? project?.defaultEmailIntegrationId : project?.defaultSmsIntegrationId;

    return res.render('admin/messages/new', {
      ...this.base(req, channel === 'email' ? 'Send email' : 'Send SMS'),
      channel,
      projects,
      project,
      integrations: options,
      selectedIntegrationId: draft?.integrationId || defaultId?.toString() || options[0]?._id.toString() || '',
      draft: draft ?? {},
      maxSmsLength: MAX_SMS_LENGTH,
      maxAttachments: MAX_ATTACHMENTS,
      maxAttachmentMb: Math.floor(this.config.emailMaxAttachmentBytes / (1024 * 1024)),
    });
  }

  /** Compose → email. The multipart body was parsed before the guards (bootstrap-app). */
  @Post('email')
  async sendEmail(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const session = (req as any).session;
    const draft: ComposeDraft = {
      channel: 'email',
      projectId: str(body.projectId),
      integrationId: str(body.integrationId),
      to: str(body.to), cc: str(body.cc), bcc: str(body.bcc), replyTo: str(body.replyTo),
      subject: str(body.subject), text: str(body.text), html: str(body.html),
    };
    const back = `/admin/messages/new?channel=email&projectId=${encodeURIComponent(draft.projectId)}`;
    const fail = (error: string) => {
      session.composeDraft = draft;
      session.flash = { error };
      return redirectWithSession(req, res, back);
    };

    if ((req as any).uploadError) return fail((req as any).uploadError);
    const lists = { to: parseAddressList(draft.to), cc: parseAddressList(draft.cc), bcc: parseAddressList(draft.bcc) };
    const invalid = [...lists.to, ...lists.cc, ...lists.bcc].find((a) => !isEmailAddress(a));
    if (invalid) return fail(`"${invalid}" is not a valid email address`);
    if (draft.replyTo && !isEmailAddress(draft.replyTo.trim())) return fail('Reply-To is not a valid email address');
    if (!draft.subject?.trim()) return fail('Subject is required');
    if (/[\r\n]/.test(draft.subject)) return fail('Subject must be a single line');

    try {
      const integration = await this.integrationKeyFor(draft.projectId, 'email', draft.integrationId);
      const files = ((req as any).files ?? []) as Express.Multer.File[];
      const accepted = await this.messages.acceptEmail(
        draft.projectId,
        {
          integration,
          ...lists,
          replyTo: draft.replyTo?.trim() || undefined,
          subject: draft.subject.trim(),
          text: draft.text || undefined,
          html: draft.html || undefined,
          attachments: files.map((f) => ({ filename: f.originalname, contentType: f.mimetype, content: f.buffer })),
        },
        'admin',
      );
      session.flash = { success: 'Email queued.' };
      return redirectWithSession(req, res, `/admin/messages/${accepted.messageId}`);
    } catch (err) {
      return fail(err instanceof HttpException ? err.message : 'The email could not be queued.');
    }
  }

  @Post('sms')
  async sendSms(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const session = (req as any).session;
    const draft: ComposeDraft = {
      channel: 'sms',
      projectId: str(body.projectId),
      integrationId: str(body.integrationId),
      to: str(body.to),
      message: str(body.message),
    };
    const fail = (error: string) => {
      session.composeDraft = draft;
      session.flash = { error };
      return redirectWithSession(req, res, `/admin/messages/new?channel=sms&projectId=${encodeURIComponent(draft.projectId)}`);
    };

    const phones = parseAddressList(draft.to).map(normalizePhone);
    const invalid = phones.find((p) => !isE164(p));
    if (invalid) return fail(`"${invalid}" is not an E.164 phone number such as +8801711000000`);
    if (!draft.message?.trim()) return fail('Message is required');
    if (draft.message.length > MAX_SMS_LENGTH) return fail(`Message must be at most ${MAX_SMS_LENGTH} characters`);

    try {
      const integration = await this.integrationKeyFor(draft.projectId, 'sms', draft.integrationId);
      const accepted = await this.messages.acceptSms(draft.projectId, { integration, to: phones, message: draft.message }, 'admin');
      session.flash = { success: `${accepted.messages.length} SMS queued.` };
      return redirectWithSession(req, res, `/admin/messages?channel=sms&projectId=${encodeURIComponent(draft.projectId)}`);
    } catch (err) {
      return fail(err instanceof HttpException ? err.message : 'The SMS could not be queued.');
    }
  }

  /** The chosen Integration's key; it must be one of the Project's own. */
  private async integrationKeyFor(projectId: string, channel: 'email' | 'sms', integrationId: string): Promise<string> {
    const lists = await this.projects.findMessagingIntegrations(projectId).catch(() => null);
    const match = lists?.[channel].find((d) => d._id.toString() === integrationId);
    if (!match?.key) {
      throw new HttpException(`Choose one of the Project's ${channel === 'email' ? 'Email' : 'SMS'} Integrations`, 400);
    }
    return match.key;
  }

  @Get(':id')
  async show(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const message = await this.messages.findById(id);
    if (!message) {
      (req as any).session.flash = { error: 'Message not found. It may have expired from the log.' };
      return redirectWithSession(req, res, '/admin/messages');
    }
    const project = await this.projects.findById(message.projectId.toString()).catch(() => null);
    return res.render('admin/messages/show', {
      ...this.base(req, message.channel === 'email' ? message.subject || 'Email' : 'SMS'),
      message,
      project,
    });
  }

  @Post(':id/retry')
  async retry(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const session = (req as any).session;
    try {
      await this.messages.retry(id);
      session.flash = { success: 'Queued again.' };
    } catch (err) {
      session.flash = { error: err instanceof HttpException ? err.message : 'Retry failed.' };
    }
    return redirectWithSession(req, res, `/admin/messages/${id}`);
  }
}
