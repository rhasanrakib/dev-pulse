import { Injectable } from '@nestjs/common';
import {
  Environment,
  EnvironmentVariables,
  parseEncryptionKey,
  validateEnvironment,
} from './env.validation';

@Injectable()
export class AppConfigService {
  private readonly env: EnvironmentVariables;
  private readonly encryptionKeyBuffer: Buffer;

  constructor() {
    this.env = validateEnvironment(process.env);
    this.encryptionKeyBuffer = parseEncryptionKey(this.env.ENCRYPTION_KEY);
  }

  get nodeEnv(): Environment {
    return this.env.NODE_ENV;
  }

  get isProduction(): boolean {
    return this.env.NODE_ENV === Environment.Production;
  }

  get port(): number {
    return this.env.PORT;
  }

  get trustProxy(): string | boolean | number {
    const raw = this.env.TRUST_PROXY;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    const num = parseInt(raw, 10);
    if (!isNaN(num)) return num;
    return raw;
  }

  get mongodbUri(): string {
    return this.env.MONGODB_URI;
  }

  get redisHost(): string {
    return this.env.REDIS_HOST;
  }

  get redisPort(): number {
    return this.env.REDIS_PORT;
  }

  get redisPassword(): string | undefined {
    return this.env.REDIS_PASSWORD;
  }

  get redisDb(): number {
    return this.env.REDIS_DB;
  }

  get redisCachePrefix(): string {
    return this.env.REDIS_CACHE_PREFIX;
  }

  get redisBullPrefix(): string {
    return this.env.REDIS_BULL_PREFIX;
  }

  get redisSessionPrefix(): string {
    return this.env.REDIS_SESSION_PREFIX;
  }

  get redisRateLimitPrefix(): string {
    return this.env.REDIS_RATELIMIT_PREFIX;
  }

  get cacheTtlSensitiveSeconds(): number {
    return this.env.CACHE_TTL_SENSITIVE_SECONDS;
  }

  get cacheTtlStandardSeconds(): number {
    return this.env.CACHE_TTL_STANDARD_SECONDS;
  }

  get sessionSecret(): string {
    return this.env.SESSION_SECRET;
  }

  get sessionMaxAgeMs(): number {
    return this.env.SESSION_MAX_AGE_MS;
  }

  get adminBootstrapEmail(): string | null {
    const v = (this.env.ADMIN_BOOTSTRAP_EMAIL || '').trim().toLowerCase();
    return v || null;
  }

  get adminBootstrapUsername(): string | null {
    return (this.env.ADMIN_BOOTSTRAP_USERNAME || '').trim() || null;
  }

  /**
   * The panel's public address without a trailing slash, or null when not
   * set. Links in emails are built from it, never from the request's Host
   * header. Anything but https is refused unless it is this machine.
   */
  get appUrl(): string | null {
    const raw = (this.env.APP_URL || '').trim().replace(/\/+$/, '');
    if (!raw) return null;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error('APP_URL must be a full URL, like https://pulse.example.com');
    }
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
      throw new Error('APP_URL must be an https URL');
    }
    return url.origin + url.pathname.replace(/\/+$/, '');
  }

  get adminBootstrapPassword(): string {
    return this.env.ADMIN_BOOTSTRAP_PASSWORD;
  }

  get encryptionKey(): Buffer {
    return this.encryptionKeyBuffer;
  }

  get apiKeyPepper(): string {
    return this.env.API_KEY_PEPPER;
  }

  get queueConcurrency(): number {
    return this.env.QUEUE_CONCURRENCY;
  }

  get providerTimeoutMs(): number {
    return this.env.PROVIDER_TIMEOUT_MS;
  }

  get notificationMaxBodyBytes(): number {
    return this.env.NOTIFICATION_MAX_BODY_BYTES;
  }

  get rateLimitProjectPerMinute(): number {
    return this.env.RATE_LIMIT_PROJECT_PER_MINUTE;
  }

  get rateLimitUnauthPerMinute(): number {
    return this.env.RATE_LIMIT_UNAUTH_PER_MINUTE;
  }

  get rateLimitLoginPer15Min(): number {
    return this.env.RATE_LIMIT_LOGIN_PER_15MIN;
  }

  /** Cap on Notification Types per Project, enforced on auto-registration. */
  get maxNotificationTypesPerProject(): number {
    return this.env.MAX_NOTIFICATION_TYPES_PER_PROJECT;
  }

  get messageLogRetentionDays(): number {
    return this.env.MESSAGE_LOG_RETENTION_DAYS;
  }

  get emailMaxBodyBytes(): number {
    return this.env.EMAIL_MAX_BODY_BYTES;
  }

  get emailMaxAttachmentBytes(): number {
    return this.env.EMAIL_MAX_ATTACHMENT_BYTES;
  }

  get smtpTimeoutMs(): number {
    return this.env.SMTP_TIMEOUT_MS;
  }

  get allowCustomWebhookHosts(): boolean {
    return this.env.ALLOW_CUSTOM_WEBHOOK_HOSTS;
  }

  /** TWO_FACTOR_ENABLED: whether signing in needs an authenticator code. */
  get twoFactorEnabled(): boolean {
    return this.env.TWO_FACTOR_ENABLED;
  }

  get deployStepTimeoutMs(): number {
    return this.env.DEPLOY_STEP_TIMEOUT_MS;
  }

  get deployLogMaxBytes(): number {
    return this.env.DEPLOY_LOG_MAX_BYTES;
  }

  get deploymentsKeepPerService(): number {
    return this.env.DEPLOYMENTS_KEEP_PER_SERVICE;
  }

  get sshConnectTimeoutMs(): number {
    return this.env.SSH_CONNECT_TIMEOUT_MS;
  }

  get certbotEmail(): string | null {
    return this.env.CERTBOT_EMAIL?.trim() || null;
  }

  /** Folder shared with the WireGuard sidecar, or null when there is none (ADR 0011). */
  get wgSharedDir(): string | null {
    return this.env.WG_SHARED_DIR?.trim() || null;
  }

  /**
   * Cloudflare API base URL, without a trailing slash. Tokens are sent to
   * it, so anything but https is refused unless it is this machine (tests).
   */
  get cloudflareApiUrl(): string {
    const raw = (this.env.CLOUDFLARE_API_URL || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');
    const url = new URL(raw);
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
      throw new Error('CLOUDFLARE_API_URL must be an https URL');
    }
    return raw;
  }

  get rawEnv(): EnvironmentVariables {
    return this.env;
  }
}
