import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12; // 96-bit recommended IV length for GCM
const FORMAT_VERSION = 'v1';

/**
 * A stored secret did not decrypt: it was saved with a different
 * ENCRYPTION_KEY (e.g. another instance sharing the database), or the stored
 * value was changed. The message names the secret and is safe to show.
 */
export class SecretDecryptError extends Error {
  constructor(readonly what: string) {
    super(
      `Could not decrypt ${what}. It was saved with a different ENCRYPTION_KEY ` +
        `(another Dev Pulse instance sharing this database?) or the stored value is damaged. ` +
        `Use the ENCRYPTION_KEY that saved it, or save ${what} again.`,
    );
    this.name = 'SecretDecryptError';
  }
}

/**
 * Encrypts plaintext into an authenticated envelope:
 * `v1:<iv_base64>:<authTag_base64>:<ciphertext_base64>`
 */
export function encryptSecret(plaintext: string, key: Buffer): string {
  if (!plaintext) {
    throw new Error('Cannot encrypt empty secret');
  }
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('Encryption key must be a 32-byte Buffer');
  }

  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    FORMAT_VERSION,
    iv.toString('base64'),
    authTag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

/**
 * Decrypts a `v1:<iv_base64>:<authTag_base64>:<ciphertext_base64>` envelope.
 * `what` names the secret in the error when it does not decrypt, e.g.
 * `the env file ".env" of Project "web"`.
 */
export function decryptSecret(envelope: string, key: Buffer, what = 'a stored secret'): string {
  if (!envelope || typeof envelope !== 'string') {
    throw new Error('Invalid encrypted secret envelope');
  }
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('Encryption key must be a 32-byte Buffer');
  }

  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new Error('Unsupported or malformed encrypted secret format');
  }

  const [, ivB64, authTagB64, ciphertextB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== 16) {
    throw new Error('Invalid IV or authentication tag length');
  }

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    // OpenSSL only says "Unsupported state or unable to authenticate data"
    throw new SecretDecryptError(what);
  }
}
