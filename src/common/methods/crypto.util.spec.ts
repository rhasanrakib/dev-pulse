import * as crypto from 'node:crypto';
import { decryptSecret, encryptSecret, SecretDecryptError } from './crypto.util';

describe('crypto.util', () => {
  const key = crypto.randomBytes(32);
  const otherKey = crypto.randomBytes(32);

  it('round-trips a secret', () => {
    expect(decryptSecret(encryptSecret('hello', key), key)).toBe('hello');
  });

  it('names the secret when it was saved with another key', () => {
    const envelope = encryptSecret('hello', otherKey);
    let err: unknown;
    try {
      decryptSecret(envelope, key, 'the env file ".env" of Project "web"');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SecretDecryptError);
    const message = (err as Error).message;
    expect(message).toContain('Could not decrypt the env file ".env" of Project "web"');
    expect(message).toContain('different ENCRYPTION_KEY');
    expect(message).not.toContain('Unsupported state');
  });

  it('reports a damaged ciphertext the same way', () => {
    const [v, iv, tag, ct] = encryptSecret('hello', key).split(':');
    const flipped = Buffer.from(ct, 'base64');
    flipped[0] ^= 0xff;
    expect(() => decryptSecret([v, iv, tag, flipped.toString('base64')].join(':'), key)).toThrow(SecretDecryptError);
  });

  it('falls back to a generic label', () => {
    expect(() => decryptSecret(encryptSecret('hello', otherKey), key)).toThrow('Could not decrypt a stored secret');
  });
});
