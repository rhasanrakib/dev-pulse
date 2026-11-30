import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from './crypto.util';

describe('AES-256-GCM Crypto Utility', () => {
  const key = crypto.randomBytes(32);

  it('encrypts and decrypts secrets cleanly in v1 envelope format', () => {
    const secret = 'https://discord.com/api/webhooks/123456/abcdefg-token';
    const encrypted = encryptSecret(secret, key);

    const parts = encrypted.split(':');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('v1');
    expect(Buffer.from(parts[1], 'base64')).toHaveLength(12); // 96-bit IV
    expect(Buffer.from(parts[2], 'base64')).toHaveLength(16); // 128-bit auth tag

    expect(decryptSecret(encrypted, key)).toBe(secret);
  });

  it('generates a fresh unique IV for every encryption call', () => {
    const secret = 'https://hooks.slack.com/services/T00/B00/XXX';
    const e1 = encryptSecret(secret, key);
    const e2 = encryptSecret(secret, key);

    expect(e1).not.toBe(e2);
    expect(e1.split(':')[1]).not.toBe(e2.split(':')[1]);
    expect(decryptSecret(e1, key)).toBe(secret);
    expect(decryptSecret(e2, key)).toBe(secret);
  });

  it('throws on tampered ciphertext, wrong auth tag, or wrong key', () => {
    const encrypted = encryptSecret(
      'https://hooks.slack.com/services/T00/B00/XXX',
      key,
    );
    const parts = encrypted.split(':');
    // Flip a character in ciphertext
    const badCipher =
      parts[3].slice(0, -1) + (parts[3].slice(-1) === 'A' ? 'B' : 'A');
    const tampered = [parts[0], parts[1], parts[2], badCipher].join(':');

    expect(() => decryptSecret(tampered, key)).toThrow();
    expect(() => decryptSecret(encrypted, crypto.randomBytes(32))).toThrow();
    expect(() => decryptSecret('v2:bad:format:here', key)).toThrow();
  });
});
