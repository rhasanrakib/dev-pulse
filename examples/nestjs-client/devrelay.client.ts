import {
  DynamicModule,
  Inject,
  Injectable,
  Logger,
  Module,
} from '@nestjs/common';

/**
 * Drop-in DevRelay client for a NestJS service. Copy this file into your app.
 * It uses the built-in `fetch` (Node 18+) and has no other dependencies.
 *
 *   @Module({
 *     imports: [
 *       DevRelayModule.forRoot({
 *         baseUrl: process.env.DEVRELAY_URL!,      // e.g. https://devrelay.internal
 *         apiKey: process.env.DEVRELAY_API_KEY!,   // dr_live_<keyId>.<secret>
 *       }),
 *     ],
 *   })
 *   export class AppModule {}
 */

export type DevRelayPriority = 'low' | 'normal' | 'high' | 'critical';

export interface DevRelayNotification {
  /** Notification Type key, e.g. `payment.failed`; an unknown key is auto-registered */
  type: string;
  /** ≤ 200 characters */
  title: string;
  /** ≤ 4,000 characters */
  message: string;
  priority?: DevRelayPriority;
  /** Flat primitives only: ≤ 20 entries, keys ≤ 64 chars, strings ≤ 500 chars */
  metadata?: Record<string, string | number | boolean>;
}

export interface DevRelayAccepted {
  status: 'accepted';
  /** Number of Deliveries queued (0 when the type is muted or unrouted) */
  queued: number;
  message?: string;
  /** True when this Notification auto-registered its Notification Type */
  typeRegistered?: boolean;
}

export interface DevRelayAttachment {
  filename: string;
  contentType?: string;
  /** The file itself, or its base64 text */
  content: Buffer | string;
}

export interface DevRelayEmail {
  /** Integration Key of the SMTP account; omit to use the Project's default */
  integration?: string;
  /** ≤ 50 recipients across to, cc and bcc */
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  /** One line, ≤ 998 characters */
  subject: string;
  /** Give text, html or both */
  text?: string;
  html?: string;
  /** ≤ 10 files; executables are refused */
  attachments?: DevRelayAttachment[];
}

export interface DevRelaySms {
  /** Integration Key of the SMS gateway; omit to use the Project's default */
  integration?: string;
  /** E.164 numbers such as +8801711000000; ≤ 100, one Message each */
  to: string[];
  /** ≤ 1,600 characters */
  message: string;
}

/** The outcome of a send: accepted with ids, or rejected with the reason. */
export type DevRelaySendResult<T> =
  | ({ ok: true } & T)
  | { ok: false; status: number; error: string };

export interface DevRelayMessageStatus {
  id: string;
  channel: 'email' | 'sms';
  status: 'queued' | 'sending' | 'sent' | 'failed';
  error?: string;
  attempts: number;
  createdAt: string;
  sentAt?: string;
}

export interface DevRelayClientOptions {
  baseUrl: string;
  apiKey: string;
  /** Default 3000 ms. DevRelay answers fast; it never waits on Discord/Slack. */
  timeoutMs?: number;
}

export const DEVRELAY_OPTIONS = Symbol('DEVRELAY_OPTIONS');

@Injectable()
export class DevRelayClient {
  private readonly logger = new Logger(DevRelayClient.name);

  constructor(
    @Inject(DEVRELAY_OPTIONS) private readonly options: DevRelayClientOptions,
  ) {}

  /**
   * Sends a Notification. Never throws: alerting must not break the caller.
   * Returns the 202 body, or `null` if DevRelay rejected or was unreachable.
   */
  async notify(
    notification: DevRelayNotification,
  ): Promise<DevRelayAccepted | null> {
    try {
      const res = await this.post('/api/v1/notifications', notification);
      if (res.status === 202) {
        return (await res.json()) as DevRelayAccepted;
      }
      // 400/413 bad payload · 401/403 key/IP · 422 type cap reached · 429 rate limit · 503 Redis down
      this.logger.warn(
        `DevRelay rejected "${notification.type}" with HTTP ${res.status}`,
      );
    } catch (err) {
      this.logger.warn(`DevRelay unreachable: ${(err as Error).name}`);
    }
    return null;
  }

  /**
   * Registers a Notification Type for this Project (idempotent: an existing
   * key is fine). New types start enabled with no Routes; an admin wires them
   * to Integrations in the DevRelay Routing Matrix.
   */
  async registerType(
    key: string,
    name: string,
    description?: string,
  ): Promise<boolean> {
    const res = await this.post('/api/v1/notification-types', {
      key,
      name,
      description,
    });
    return res.status === 201 || res.status === 409;
  }

  /**
   * Queues an email. Never throws; check `ok`. Delivery happens later: poll
   * `getMessage(messageId)` if you need to know it was sent.
   */
  sendEmail(
    email: DevRelayEmail,
  ): Promise<DevRelaySendResult<{ messageId: string; integration: string }>> {
    const attachments = email.attachments?.map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      content: Buffer.isBuffer(a.content) ? a.content.toString('base64') : a.content,
    }));
    // Attachments make the body large; allow more time than for a Notification
    return this.send('/api/v1/emails', { ...email, attachments }, 30000);
  }

  /** Queues one SMS per number. Never throws; check `ok`. */
  sendSms(
    sms: DevRelaySms,
  ): Promise<DevRelaySendResult<{ integration: string; messages: { messageId: string; to: string }[] }>> {
    return this.send('/api/v1/sms', sms);
  }

  /** Status of one of this Project's Messages, or `null` if unknown or unreachable. */
  async getMessage(messageId: string): Promise<DevRelayMessageStatus | null> {
    try {
      const res = await fetch(
        new URL(`/api/v1/messages/${encodeURIComponent(messageId)}`, this.options.baseUrl),
        {
          headers: { Authorization: `Bearer ${this.options.apiKey}` },
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 3000),
        },
      );
      return res.ok ? ((await res.json()) as DevRelayMessageStatus) : null;
    } catch {
      return null;
    }
  }

  private async send<T>(
    path: string,
    body: unknown,
    timeoutMs?: number,
  ): Promise<DevRelaySendResult<T>> {
    try {
      const res = await this.post(path, body, timeoutMs);
      const json = (await res.json().catch(() => ({}))) as any;
      if (res.status === 202) return { ok: true, ...(json as T) };
      // 400 invalid · 401/403 key/IP · 404 unknown integration · 413 too large
      // 422 no default / wrong channel / not assigned · 429 rate limit · 503 Redis down
      const error = Array.isArray(json.message) ? json.message.join('; ') : String(json.message ?? res.statusText);
      this.logger.warn(`DevRelay rejected ${path} with HTTP ${res.status}`);
      return { ok: false, status: res.status, error };
    } catch (err) {
      this.logger.warn(`DevRelay unreachable: ${(err as Error).name}`);
      return { ok: false, status: 0, error: 'DevRelay unreachable' };
    }
  }

  private post(path: string, body: unknown, timeoutMs?: number): Promise<Response> {
    return fetch(new URL(path, this.options.baseUrl), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs ?? this.options.timeoutMs ?? 3000),
    });
  }
}

@Module({})
export class DevRelayModule {
  static forRoot(options: DevRelayClientOptions): DynamicModule {
    return {
      module: DevRelayModule,
      global: true,
      providers: [{ provide: DEVRELAY_OPTIONS, useValue: options }, DevRelayClient],
      exports: [DevRelayClient],
    };
  }
}
