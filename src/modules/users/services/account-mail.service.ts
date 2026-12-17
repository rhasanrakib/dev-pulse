import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AppSetting, AppSettingDocument } from '../schemas/app-setting.schema';
import { IntegrationsService } from '../../integrations/integrations.service';
import { SmtpProvider } from '../../providers/smtp.provider';
import { AppConfigService } from '../../config/app-config.service';
import type { SmtpConfig, SmtpCredentials } from '../../integrations/interfaces/smtp-config.interface';
import type { AccountEmail } from '../account-mail.templates';

const KEY = 'account-email';

export interface AccountMailState {
  /** The Email Integration that sends account mail, if one is picked. */
  integrationId: string | null;
  integrationName: string | null;
  /** APP_URL, which links in the emails are built from. */
  appUrl: string | null;
  /** Both are set, so invitations and resets can go by email. */
  ready: boolean;
}

/**
 * Sends invitations and password resets through the Email Integration an
 * admin picked in Settings. These emails go straight out, not through the
 * Project message log: they belong to no Project and carry secret links.
 * Neither the links nor the addresses are ever logged.
 */
@Injectable()
export class AccountMailService {
  private readonly logger = new Logger(AccountMailService.name);

  constructor(
    @InjectModel(AppSetting.name) private readonly settings: Model<AppSettingDocument>,
    private readonly integrations: IntegrationsService,
    private readonly smtp: SmtpProvider,
    private readonly config: AppConfigService,
  ) {}

  /** APP_URL, or null when it is missing or not acceptable. */
  appUrl(): string | null {
    try {
      return this.config.appUrl;
    } catch {
      return null;
    }
  }

  async state(): Promise<AccountMailState> {
    const doc = await this.settings.findOne({ key: KEY }).lean();
    const integration = doc?.integrationId ? await this.integrations.findById(String(doc.integrationId)) : null;
    const usable = integration && integration.provider === 'smtp' && integration.enabled ? integration : null;
    const appUrl = this.appUrl();
    return {
      integrationId: usable ? String(usable._id) : null,
      integrationName: usable ? usable.name : null,
      appUrl,
      ready: !!usable && !!appUrl,
    };
  }

  /** Picks the Email Integration for account mail, or none (null). */
  async setIntegration(id: string | null): Promise<void> {
    if (id) {
      const integration = Types.ObjectId.isValid(id) ? await this.integrations.findById(id) : null;
      if (!integration || integration.provider !== 'smtp') throw new BadRequestException('Pick one of your Email Integrations');
      if (!integration.enabled) throw new BadRequestException('That Email Integration is turned off');
    }
    await this.settings.updateOne(
      { key: KEY },
      { $set: { integrationId: id ? new Types.ObjectId(id) : null } },
      { upsert: true },
    );
  }

  /** The full link for a path like `/admin/invite/<token>`, or null without APP_URL. */
  link(path: string): string | null {
    const base = this.appUrl();
    return base ? `${base}${path}` : null;
  }

  /**
   * Sends one email. Returns null when it went out, else a reason that is
   * safe to show (never the address or the content). `purpose` is all that
   * is logged.
   */
  async send(to: string, email: AccountEmail, purpose: string): Promise<string | null> {
    const doc = await this.settings.findOne({ key: KEY }).lean();
    const integration = doc?.integrationId ? await this.integrations.findById(String(doc.integrationId)) : null;
    if (!integration || integration.provider !== 'smtp' || !integration.enabled) {
      return 'No Email Integration is set to send account email (Settings → Account email)';
    }
    let creds: SmtpCredentials;
    try {
      creds = this.integrations.decryptMessagingCredentials<SmtpCredentials>(integration);
    } catch {
      return `The Email Integration "${integration.name}" can't be used: re-enter its password`;
    }
    const result = await this.smtp.send(integration.config as SmtpConfig, creds, {
      to: [to],
      cc: [],
      bcc: [],
      subject: email.subject,
      text: email.text,
      html: email.html,
      attachments: [],
    });
    if (result.success && !(result.rejectedRecipients?.length)) {
      this.logger.log(`Account email sent: ${purpose}`);
      return null;
    }
    this.logger.warn(`Account email failed: ${purpose}`);
    return result.success ? 'The mail server refused the address' : `The email could not be sent: ${result.error ?? 'unknown error'}`;
  }
}
