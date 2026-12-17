import { describe, expect, it } from '@jest/globals';
import { hashToken, isTokenShape, newToken, normalizeEmail } from './auth-token';

describe('auth tokens', () => {
  it('keeps only a hash of each new token', () => {
    const a = newToken();
    const b = newToken();
    expect(a.token).not.toBe(b.token);
    expect(isTokenShape(a.token)).toBe(true);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).not.toContain(a.token);
  });

  it('refuses strings that are not tokens', () => {
    expect(isTokenShape('short')).toBe(false);
    expect(isTokenShape('a'.repeat(42) + '/')).toBe(false);
    expect(isTokenShape(undefined)).toBe(false);
  });

  it('normalises emails', () => {
    expect(normalizeEmail('  Rakib@Example.COM ')).toBe('rakib@example.com');
    expect(normalizeEmail('admin')).toBeNull();
    expect(normalizeEmail('a@b')).toBeNull();
    expect(normalizeEmail('a@b.c\n')).toBe('a@b.c');
    expect(normalizeEmail('x y@b.co')).toBeNull();
  });
});
