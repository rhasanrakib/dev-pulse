import { RateLimitedDeliveryError } from '../queue/delivery-backoff';
import { messageBackoff } from './message-backoff';

describe('messageBackoff', () => {
  it('doubles from 30 seconds', () => {
    expect([1, 2, 3, 4].map((n) => messageBackoff(n))).toEqual([30_000, 60_000, 120_000, 240_000]);
  });

  it('honours Retry-After for rate limits', () => {
    expect(messageBackoff(3, undefined, new RateLimitedDeliveryError(7000, 'x'))).toBe(7000);
  });
});
