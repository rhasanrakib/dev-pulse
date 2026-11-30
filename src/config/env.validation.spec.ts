import {
  Environment,
  parseEncryptionKey,
  validateEnvironment,
} from './env.validation';

describe('Environment Validation', () => {
  const validBaseConfig: Record<string, string> = {
    NODE_ENV: 'test',
    PORT: '3000',
    TRUST_PROXY: 'false',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/devrelay_test',
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: '6379',
    SESSION_SECRET: 'super-secret-session-key-minimum-16',
    ADMIN_BOOTSTRAP_USERNAME: 'admin',
    ADMIN_BOOTSTRAP_PASSWORD: 'securePassword123!',
    ENCRYPTION_KEY:
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    API_KEY_PEPPER: 'super-secure-api-key-pepper-min-16',
  };

  it('validates a complete, valid configuration', () => {
    const config = validateEnvironment(validBaseConfig);
    expect(config.NODE_ENV).toBe(Environment.Test);
    expect(config.PORT).toBe(3000);
    expect(config.REDIS_PORT).toBe(6379);
    expect(config.QUEUE_CONCURRENCY).toBe(5);
  });

  it('fails fast when a required variable is missing', () => {
    const invalid = { ...validBaseConfig };
    delete (invalid as Record<string, unknown>).MONGODB_URI;

    expect(() => validateEnvironment(invalid)).toThrow(
      /Environment validation failed/,
    );
  });

  it('fails fast when SESSION_SECRET is too short', () => {
    const invalid = { ...validBaseConfig, SESSION_SECRET: 'short' };
    expect(() => validateEnvironment(invalid)).toThrow(
      /SESSION_SECRET must be longer than or equal to 16 characters/,
    );
  });

  it('fails fast when ALLOW_CUSTOM_WEBHOOK_HOSTS is true in production', () => {
    const prodConfig = {
      ...validBaseConfig,
      NODE_ENV: 'production',
      ALLOW_CUSTOM_WEBHOOK_HOSTS: 'true',
    };

    expect(() => validateEnvironment(prodConfig)).toThrow(
      /ALLOW_CUSTOM_WEBHOOK_HOSTS cannot be set to true in production mode/,
    );
  });

  it('allows ALLOW_CUSTOM_WEBHOOK_HOSTS in non-production', () => {
    const testConfig = {
      ...validBaseConfig,
      NODE_ENV: 'test',
      ALLOW_CUSTOM_WEBHOOK_HOSTS: 'true',
    };

    const validated = validateEnvironment(testConfig);
    expect(validated.ALLOW_CUSTOM_WEBHOOK_HOSTS).toBe(true);
  });

  describe('parseEncryptionKey', () => {
    it('parses a valid 64-character hex key to a 32-byte Buffer', () => {
      const hex =
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const buf = parseEncryptionKey(hex);
      expect(buf).toBeInstanceOf(Buffer);
      expect(buf.length).toBe(32);
    });

    it('parses a valid 32-character raw UTF-8 string to a 32-byte Buffer', () => {
      const raw32 = '12345678901234567890123456789012';
      const buf = parseEncryptionKey(raw32);
      expect(buf).toBeInstanceOf(Buffer);
      expect(buf.length).toBe(32);
    });

    it('rejects keys that are not 32 bytes', () => {
      expect(() => parseEncryptionKey('too-short')).toThrow(
        /ENCRYPTION_KEY must be exactly 32 bytes/,
      );
      expect(() => parseEncryptionKey('')).toThrow(
        /ENCRYPTION_KEY is required/,
      );
    });
  });
});
