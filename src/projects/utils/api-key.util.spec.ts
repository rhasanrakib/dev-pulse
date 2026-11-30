import {
  generateApiKey,
  hashApiKeySecret,
  parseApiKey,
  verifyApiKeySecret,
} from './api-key.util';

describe('API Key Utility', () => {
  const pepper = 'super-secret-test-pepper-12345';

  it('generates a structured dr_live_<keyId>.<secret> API key', () => {
    const { apiKey, keyId, secret } = generateApiKey();

    expect(apiKey).toMatch(/^dr_live_[a-f0-9]{16}\.[A-Za-z0-9_-]{32}$/);
    expect(keyId).toHaveLength(16);
    expect(secret).toHaveLength(32);
    expect(apiKey).toBe(`dr_live_${keyId}.${secret}`);
  });

  it('parses valid structured API keys', () => {
    const rawKey = 'dr_live_abcdef0123456789.secretpart123456789012345678901';
    const parsed = parseApiKey(rawKey);

    expect(parsed).toEqual({
      keyId: 'abcdef0123456789',
      secret: 'secretpart123456789012345678901',
    });
  });

  it('rejects malformed API keys', () => {
    expect(parseApiKey('')).toBeNull();
    expect(parseApiKey('invalid_prefix_123.abc')).toBeNull();
    expect(parseApiKey('dr_live_no_dot')).toBeNull();
    expect(parseApiKey('dr_live_.secretOnly')).toBeNull();
    expect(parseApiKey('dr_live_keyIdOnly.')).toBeNull();
  });

  it('hashes and securely verifies secret with constant-time equality', () => {
    const secret = 'test-secret-value-abcdef123456';
    const hash = hashApiKeySecret(secret, pepper);

    expect(hash).toHaveLength(64); // SHA-256 hex is 64 chars
    expect(verifyApiKeySecret(secret, hash, pepper)).toBe(true);
    expect(verifyApiKeySecret('wrong-secret', hash, pepper)).toBe(false);
    expect(verifyApiKeySecret(secret, hash, 'wrong-pepper')).toBe(false);
  });
});
