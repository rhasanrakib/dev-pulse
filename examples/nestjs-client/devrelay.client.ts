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

  private post(path: string, body: unknown): Promise<Response> {
    return fetch(new URL(path, this.options.baseUrl), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 3000),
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
