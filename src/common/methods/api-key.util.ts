import crypto from 'node:crypto';

export interface GeneratedApiKey {
  apiKey: string;
  keyId: string;
  secret: string;
}

const API_KEY_REGEX = /^dr_live_([a-f0-9]{16})\.([A-Za-z0-9_-]{24,64})$/;

export function generateApiKey(): GeneratedApiKey {
  const keyId = crypto.randomBytes(8).toString('hex'); // 16 hex characters
  const secret = crypto.randomBytes(24).toString('base64url'); // 32 URL-safe chars
  const apiKey = `dr_live_${keyId}.${secret}`;

  return { apiKey, keyId, secret };
}

export function parseApiKey(
  rawKey: string,
): { keyId: string; secret: string } | null {
  if (!rawKey || typeof rawKey !== 'string') {
    return null;
  }

  const trimmed = rawKey.trim();
  const match = API_KEY_REGEX.exec(trimmed);
  if (!match) {
    return null;
  }

  return { keyId: match[1], secret: match[2] };
}

export function hashApiKeySecret(secret: string, pepper: string): string {
  return crypto.createHmac('sha256', pepper).update(secret).digest('hex');
}

export function verifyApiKeySecret(
  secret: string,
  expectedHash: string,
  pepper: string,
): boolean {
  if (!secret || !expectedHash || !pepper) {
    return false;
  }

  const computedHash = hashApiKeySecret(secret, pepper);
  const compBuf = Buffer.from(computedHash, 'hex');
  const expBuf = Buffer.from(expectedHash, 'hex');

  if (compBuf.length !== expBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(compBuf, expBuf);
}
