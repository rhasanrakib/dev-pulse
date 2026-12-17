import { Injectable } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { AppConfigService } from '../config/app-config.service';
import {
  assertPublicHost,
  assertSmtpPort,
  ProviderHostError,
} from '../../common/methods/provider-host.validator';
import type {
  SmtpConfig,
  SmtpCredentials,
} from '../integrations/interfaces/smtp-config.interface';
import type {
  EmailPayload,
  MessageSendResult,
} from './interfaces/message-provider.interface';
import { classifySmtpError } from './utils/smtp-error.util';

/**
 * Sends email through an Integration's SMTP server. One short-lived
 * connection per send. The host is re-checked against the SSRF guard and the
 * connection goes to the address that passed it (the hostname is kept for TLS
 * verification), so DNS cannot be rebound in between. Never throws, never
 * logs addresses or content.
 */
@Injectable()
export class SmtpProvider {
  constructor(private readonly appConfig: AppConfigService) {}

  private get hostOptions() {
    return {
      allowPrivate:
        this.appConfig.allowCustomWebhookHosts && !this.appConfig.isProduction,
    };
  }

  private async transport(config: SmtpConfig, credentials: SmtpCredentials) {
    assertSmtpPort(config.port, this.hostOptions);
    const [address] = await assertPublicHost(config.host, this.hostOptions);
    const timeout = this.appConfig.smtpTimeoutMs;
    return nodemailer.createTransport({
      host: address,
      port: config.port,
      secure: config.security === 'tls',
      requireTLS: config.security === 'starttls',
      ignoreTLS: config.security === 'none',
      tls: { servername: config.host },
      auth: config.username
        ? { user: config.username, pass: credentials.password ?? '' }
        : undefined,
      connectionTimeout: timeout,
      greetingTimeout: timeout,
      socketTimeout: timeout,
      // Content comes from API callers: never let it read files or URLs.
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  private hostFailure(err: unknown): MessageSendResult | null {
    if (err instanceof ProviderHostError) {
      return { outcome: 'permanent', success: false, retryable: false, error: err.message };
    }
    return null;
  }

  async send(
    config: SmtpConfig,
    credentials: SmtpCredentials,
    email: EmailPayload,
  ): Promise<MessageSendResult> {
    let transporter: Awaited<ReturnType<SmtpProvider['transport']>> | undefined;
    try {
      transporter = await this.transport(config, credentials);
      const info = await transporter.sendMail({
        from: { name: config.fromName || config.fromEmail, address: config.fromEmail },
        to: email.to,
        cc: email.cc.length > 0 ? email.cc : undefined,
        bcc: email.bcc.length > 0 ? email.bcc : undefined,
        replyTo: email.replyTo || config.replyTo || undefined,
        subject: email.subject,
        text: email.text,
        html: email.html,
        attachments: email.attachments.map((a) => ({
          filename: a.filename,
          contentType: a.contentType,
          content: a.content,
        })),
      });
      const rejected = ((info.rejected ?? []) as unknown[]).map((r) =>
        typeof r === 'string' ? r : String((r as { address?: string })?.address ?? ''),
      );
      return {
        outcome: 'success',
        success: true,
        retryable: false,
        providerMessageId: info.messageId,
        rejectedRecipients: rejected.length > 0 ? rejected : undefined,
      };
    } catch (err) {
      return this.hostFailure(err) ?? classifySmtpError(err);
    } finally {
      transporter?.close();
    }
  }

  /** Connects and authenticates without sending (admin "Test connection"). */
  async verify(
    config: SmtpConfig,
    credentials: SmtpCredentials,
  ): Promise<MessageSendResult> {
    let transporter: Awaited<ReturnType<SmtpProvider['transport']>> | undefined;
    try {
      transporter = await this.transport(config, credentials);
      await transporter.verify();
      return { outcome: 'success', success: true, retryable: false };
    } catch (err) {
      return this.hostFailure(err) ?? classifySmtpError(err);
    } finally {
      transporter?.close();
    }
  }
}
