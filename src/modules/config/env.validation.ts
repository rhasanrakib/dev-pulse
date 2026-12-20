import 'reflect-metadata';
import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

export enum Environment {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

export class EnvironmentVariables {
  @IsEnum(Environment)
  @IsOptional()
  NODE_ENV: Environment = Environment.Development;

  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  PORT: number = 3000;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  TRUST_PROXY: string = 'false';

  @IsString()
  @IsNotEmpty()
  MONGODB_URI!: string;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  REDIS_HOST: string = '127.0.0.1';

  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  REDIS_PORT: number = 6379;

  @IsString()
  @IsOptional()
  REDIS_PASSWORD?: string;

  @IsInt()
  @Min(0)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  REDIS_DB: number = 0;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  REDIS_CACHE_PREFIX: string = 'devrelay:config:v1:';

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  REDIS_BULL_PREFIX: string = 'devrelay:bull';

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  REDIS_SESSION_PREFIX: string = 'devrelay:session:';

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  REDIS_RATELIMIT_PREFIX: string = 'devrelay:ratelimit:';

  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  CACHE_TTL_SENSITIVE_SECONDS: number = 60;

  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  CACHE_TTL_STANDARD_SECONDS: number = 300;

  @IsString()
  @MinLength(16)
  SESSION_SECRET!: string;

  @IsInt()
  @Min(1000)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  SESSION_MAX_AGE_MS: number = 86400000;

  /** Email of the first Owner, created when there are no Users yet. */
  @IsString()
  @IsOptional()
  ADMIN_BOOTSTRAP_EMAIL?: string;

  /** Older sign-in name; only used to give that account ADMIN_BOOTSTRAP_EMAIL. */
  @IsString()
  @IsOptional()
  ADMIN_BOOTSTRAP_USERNAME?: string;

  @IsString()
  @MinLength(8)
  ADMIN_BOOTSTRAP_PASSWORD!: string;

  @IsString()
  @IsNotEmpty()
  ENCRYPTION_KEY!: string;

  @IsString()
  @MinLength(16)
  API_KEY_PEPPER!: string;

  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  QUEUE_CONCURRENCY: number = 5;

  @IsInt()
  @Min(1000)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  PROVIDER_TIMEOUT_MS: number = 10000;

  @IsInt()
  @Min(1024)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  NOTIFICATION_MAX_BODY_BYTES: number = 16384;

  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  RATE_LIMIT_PROJECT_PER_MINUTE: number = 120;

  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  RATE_LIMIT_UNAUTH_PER_MINUTE: number = 60;

  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  RATE_LIMIT_LOGIN_PER_15MIN: number = 10;

  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  MAX_NOTIFICATION_TYPES_PER_PROJECT: number = 100;

  /** Days an email / SMS Message stays in the log (MongoDB TTL). */
  @IsInt()
  @Min(1)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  MESSAGE_LOG_RETENTION_DAYS: number = 30;

  /** JSON body cap for POST /api/v1/emails (base64 attachments included). */
  @IsInt()
  @Min(16384)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  EMAIL_MAX_BODY_BYTES: number = 15728640;

  /** Decoded size cap for all attachments of one email. */
  @IsInt()
  @Min(1024)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  EMAIL_MAX_ATTACHMENT_BYTES: number = 10485760;

  @IsInt()
  @Min(1000)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  SMTP_TIMEOUT_MS: number = 30000;

  @IsBoolean()
  @Transform(({ obj }) => envFlag(obj.ALLOW_CUSTOM_WEBHOOK_HOSTS, false))
  @IsOptional()
  ALLOW_CUSTOM_WEBHOOK_HOSTS: boolean = false;

  /**
   * Whether signing in needs an authenticator code. On unless set to
   * false/0/off/no; turning it off keeps every User's saved authenticator,
   * so turning it back on asks for the same codes again.
   */
  @IsBoolean()
  @Transform(({ obj }) => envFlag(obj.TWO_FACTOR_ENABLED, true))
  @IsOptional()
  TWO_FACTOR_ENABLED: boolean = true;

  /** Longest a single deployment step (clone, build, transfer…) may run. */
  @IsInt()
  @Min(10000)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  DEPLOY_STEP_TIMEOUT_MS: number = 1800000;

  /** Stored log size per Deployment; the middle is cut when it is larger. */
  @IsInt()
  @Min(65536)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  DEPLOY_LOG_MAX_BYTES: number = 2097152;

  /** Deployments kept per Service; older ones are deleted. */
  @IsInt()
  @Min(5)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  DEPLOYMENTS_KEEP_PER_SERVICE: number = 50;

  @IsInt()
  @Min(1000)
  @Transform(({ value }) => parseInt(value, 10))
  @IsOptional()
  SSH_CONNECT_TIMEOUT_MS: number = 15000;

  /** Account email for certbot (Let's Encrypt). Required to issue certificates. */
  @IsString()
  @IsOptional()
  CERTBOT_EMAIL?: string;

  /** Folder shared with the WireGuard sidecar (docker-compose.private-network.yml). Unset: Dev Pulse is not on the private network. */
  @IsString()
  @IsOptional()
  WG_SHARED_DIR?: string;

  /** Cloudflare API base URL. Only tests change it. */
  @IsString()
  @IsOptional()
  CLOUDFLARE_API_URL: string = 'https://api.cloudflare.com/client/v4';

  /** The panel's public address, used for links in invitation and reset emails. */
  @IsString()
  @IsOptional()
  APP_URL?: string;
}

/**
 * A true/false variable from its raw text: true/1/on/yes or false/0/off/no,
 * any case; unset or blank gives `fallback`. Boolean @Transforms must read the
 * raw value from `obj`: implicit conversion has already turned "false" into
 * true by the time `value` arrives. Anything else is left as text, so
 * @IsBoolean rejects it with a clear error.
 */
export function envFlag(raw: unknown, fallback: boolean): boolean | string {
  if (typeof raw === 'boolean') return raw;
  const text = raw === undefined || raw === null ? '' : String(raw).trim().toLowerCase();
  if (!text) return fallback;
  if (['true', '1', 'on', 'yes'].includes(text)) return true;
  if (['false', '0', 'off', 'no'].includes(text)) return false;
  return String(raw);
}

export function parseEncryptionKey(rawKey: string): Buffer {
  if (!rawKey) {
    throw new Error('ENCRYPTION_KEY is required and cannot be empty');
  }

  // Check if hex-encoded 32-byte key (64 hex characters)
  if (/^[0-9a-fA-F]{64}$/.test(rawKey)) {
    return Buffer.from(rawKey, 'hex');
  }

  // Check if raw 32-byte string
  const buf = Buffer.from(rawKey, 'utf8');
  if (buf.length === 32) {
    return buf;
  }

  throw new Error(
    `ENCRYPTION_KEY must be exactly 32 bytes (got ${buf.length} bytes as UTF-8, or 64 hex characters)`,
  );
}

export function validateEnvironment(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const validatedConfig = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    const messages = errors
      .map((err) => Object.values(err.constraints || {}).join(', '))
      .join('; ');
    throw new Error(`Environment validation failed: ${messages}`);
  }

  // Security constraint: Custom webhook hosts must never be enabled in production
  if (
    validatedConfig.ALLOW_CUSTOM_WEBHOOK_HOSTS &&
    validatedConfig.NODE_ENV === Environment.Production
  ) {
    throw new Error(
      'Security error: ALLOW_CUSTOM_WEBHOOK_HOSTS cannot be set to true in production mode',
    );
  }

  // Verify encryption key parses cleanly to 32 bytes
  parseEncryptionKey(validatedConfig.ENCRYPTION_KEY);

  return validatedConfig;
}
