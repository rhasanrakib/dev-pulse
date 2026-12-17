import { describe, expect, it } from '@jest/globals';
import {
  base32Decode,
  base32Encode,
  hashRecoveryCode,
  hotp,
  looksLikeRecoveryCode,
  newRecoveryCodes,
  newTotpSecret,
  otpauthUri,
  totp,
  totpStep,
  verifyTotp,
} from './totp';

describe('totp', () => {
  it('round-trips base32 (RFC 4648 vectors)', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    expect(base32Decode('mzxw 6ytb oi').toString()).toBe('foobar');
    const s = newTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
  });

  it('matches the RFC 6238 SHA-1 test vectors', () => {
    const secret = Buffer.from('12345678901234567890');
    const cases: Array<[number, string]> = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
    ];
    for (const [seconds, code] of cases) expect(hotp(secret, totpStep(seconds * 1000), 8)).toBe(code);
  });

  it('accepts the current code and one step of drift, once', () => {
    const secret = newTotpSecret();
    const now = Date.UTC(2026, 11, 17, 12, 0, 10);
    const step = verifyTotp(secret, totp(secret, now), now);
    expect(step).toBe(totpStep(now));
    expect(verifyTotp(secret, totp(secret, now - 30_000), now)).toBe(totpStep(now) - 1);
    expect(verifyTotp(secret, totp(secret, now - 90_000), now)).toBeNull();
    // Already used
    expect(verifyTotp(secret, totp(secret, now), now, step!)).toBeNull();
    expect(verifyTotp(secret, '12345', now)).toBeNull();
    expect(verifyTotp(secret, undefined, now)).toBeNull();
    expect(verifyTotp(secret, ` ${totp(secret, now).slice(0, 3)} ${totp(secret, now).slice(3)} `, now)).toBe(step);
  });

  it('builds the otpauth link for the QR code', () => {
    expect(otpauthUri('ABCD', 'amy@school.test')).toBe(
      'otpauth://totp/Dev%20Pulse%3Aamy%40school.test?secret=ABCD&issuer=Dev+Pulse&algorithm=SHA1&digits=6&period=30',
    );
  });

  it('makes recovery codes that are told apart from app codes and hashed loosely', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(hashRecoveryCode(codes[0].toUpperCase().replace('-', ' '))).toBe(hashRecoveryCode(codes[0]));
    expect(looksLikeRecoveryCode('abcde-12345')).toBe(true);
    expect(looksLikeRecoveryCode('123456')).toBe(false);
  });
});
