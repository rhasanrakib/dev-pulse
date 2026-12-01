import { parseRetryAfterSeconds } from './http-client.util';

describe('parseRetryAfterSeconds', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');

  it('parses delta-seconds, rounding up', () => {
    expect(parseRetryAfterSeconds('7', now)).toBe(7);
    expect(parseRetryAfterSeconds('2.2', now)).toBe(3);
  });

  it('caps at 60 seconds', () => {
    expect(parseRetryAfterSeconds('120', now)).toBe(60);
    expect(parseRetryAfterSeconds('3600', now)).toBe(60);
  });

  it('floors at 1 second', () => {
    expect(parseRetryAfterSeconds('0', now)).toBe(1);
    expect(parseRetryAfterSeconds('-5', now)).toBe(1);
  });

  it('parses an HTTP-date relative to now', () => {
    expect(
      parseRetryAfterSeconds('Thu, 01 Jan 2026 00:00:30 GMT', now),
    ).toBe(30);
  });

  it('defaults to 5 seconds when missing or unparseable', () => {
    expect(parseRetryAfterSeconds(null, now)).toBe(5);
    expect(parseRetryAfterSeconds('', now)).toBe(5);
    expect(parseRetryAfterSeconds('soon', now)).toBe(5);
  });
});
