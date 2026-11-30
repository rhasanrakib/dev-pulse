import { AppConfigService } from './app-config.service';

describe('AppConfigService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      PORT: '3100',
      TRUST_PROXY: '1',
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
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('exposes validated config values', () => {
    const service = new AppConfigService();
    expect(service.port).toBe(3100);
    expect(service.trustProxy).toBe(1);
    expect(service.encryptionKey).toHaveLength(32);
    expect(service.isProduction).toBe(false);
  });

  it('handles boolean trustProxy strings', () => {
    process.env.TRUST_PROXY = 'true';
    let service = new AppConfigService();
    expect(service.trustProxy).toBe(true);

    process.env.TRUST_PROXY = 'false';
    service = new AppConfigService();
    expect(service.trustProxy).toBe(false);
  });
});
