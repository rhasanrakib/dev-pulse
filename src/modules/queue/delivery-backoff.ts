import { DELIVERY_BACKOFF_BASE_MS } from '../../common/constants/queue.constants';

/** Thrown by the worker on a 429 so the backoff honours `Retry-After`. */
export class RateLimitedDeliveryError extends Error {
  constructor(
    public readonly retryAfterMs: number,
    message: string,
  ) {
    super(message);
    this.name = 'RateLimitedDeliveryError';
  }
}

/**
 * BullMQ custom backoff: a 429 waits exactly `Retry-After` (already capped
 * at 60s); anything else backs off exponentially from 2s (2s, 4s, …).
 */
export function deliveryBackoff(
  attemptsMade: number,
  _type?: string,
  err?: Error,
): number {
  if (err instanceof RateLimitedDeliveryError) {
    return err.retryAfterMs;
  }
  return Math.round(2 ** Math.max(0, attemptsMade - 1) * DELIVERY_BACKOFF_BASE_MS);
}
