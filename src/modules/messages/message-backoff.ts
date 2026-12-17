import { RateLimitedDeliveryError } from '../queue/delivery-backoff';

export const MESSAGE_BACKOFF_BASE_MS = 30_000;
/** Custom backoff type name registered on the message worker. */
export const MESSAGE_BACKOFF_TYPE = 'devrelay-message';

/**
 * Mail servers defer (greylisting) for minutes, so Messages back off from
 * 30s: 30s, 1m, 2m, 4m. A 429 waits exactly the provider's `Retry-After`.
 */
export function messageBackoff(
  attemptsMade: number,
  _type?: string,
  err?: Error,
): number {
  if (err instanceof RateLimitedDeliveryError) return err.retryAfterMs;
  return 2 ** Math.max(0, attemptsMade - 1) * MESSAGE_BACKOFF_BASE_MS;
}
