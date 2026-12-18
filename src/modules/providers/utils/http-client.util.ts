import { ProviderSendResult } from '../interfaces/notification-provider.interface';
import { MAX_RETRY_AFTER_SECONDS } from '../../../common/constants/providers.constants';
const DEFAULT_RETRY_AFTER_SECONDS = 5;

/**
 * Parses an HTTP `Retry-After` value (delta-seconds or HTTP-date) into whole
 * seconds, clamped to [1, 60]. Missing or unparseable values fall back to 5s.
 */
export function parseRetryAfterSeconds(
  headerValue: string | null | undefined,
  now: number = Date.now(),
): number {
  let seconds = DEFAULT_RETRY_AFTER_SECONDS;
  const raw = headerValue?.trim();

  if (raw) {
    const numeric = Number(raw);
    if (Number.isFinite(numeric)) {
      seconds = numeric;
    } else {
      const dateMs = Date.parse(raw);
      if (!Number.isNaN(dateMs)) {
        seconds = (dateMs - now) / 1000;
      }
    }
  }

  return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Math.ceil(seconds)));
}

/**
 * POSTs a JSON body to a webhook and classifies the outcome. Never throws,
 * never logs, and never echoes the webhook URL or payload in `error`.
 * Redirects are not followed, so a webhook cannot bounce us to another host.
 */
export async function sendJsonWebhook(
  webhookUrl: string,
  body: unknown,
  timeoutMs: number,
): Promise<ProviderSendResult> {
  const signal = AbortSignal.timeout(timeoutMs);

  let response: Response;
  try {
    response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain',
      },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal,
    });
  } catch (err: any) {
    return networkFailure(err, signal, timeoutMs);
  }

  // We never read the provider's response body; release the socket.
  await response.body?.cancel().catch(() => undefined);

  return classifyHttpStatus(response.status, response.headers);
}

/**
 * Classifies a provider's HTTP status: 2xx success, 429 rate limited (with
 * capped `Retry-After`), 5xx transient, anything else permanent (redirects
 * are never followed).
 */
export function classifyHttpStatus(
  status: number,
  headers: Pick<Headers, 'get'>,
): ProviderSendResult {
  if (status >= 200 && status < 300) {
    return {
      outcome: 'success',
      success: true,
      retryable: false,
      statusCode: status,
    };
  }

  if (status === 429) {
    const retryAfterSeconds = parseRetryAfterSeconds(
      headers.get('retry-after') ?? headers.get('x-ratelimit-reset-after'),
    );
    return {
      outcome: 'rate_limited',
      success: false,
      retryable: true,
      statusCode: status,
      retryAfterSeconds,
      error: `Rate limited by provider (HTTP 429), retry after ${retryAfterSeconds}s`,
    };
  }

  if (status >= 500) {
    return {
      outcome: 'transient',
      success: false,
      retryable: true,
      statusCode: status,
      error: `Transient provider error (HTTP ${status})`,
    };
  }

  // Non-429 4xx, plus any 0/1xx/3xx (redirects are not followed).
  return {
    outcome: 'permanent',
    success: false,
    retryable: false,
    statusCode: status,
    error: `Provider rejected the request (HTTP ${status})`,
  };
}

/** Sanitised result for a fetch that threw (network error or timeout). */
export function networkFailure(
  err: any,
  signal: AbortSignal,
  timeoutMs: number,
): ProviderSendResult {
  const timedOut =
    signal.aborted || err?.name === 'TimeoutError' || err?.name === 'AbortError';
  const code = err?.cause?.code || err?.code;
  return {
    outcome: 'transient',
    success: false,
    retryable: true,
    error: timedOut
      ? `Provider request timed out after ${timeoutMs}ms`
      : `Network error contacting provider${code && /^[A-Z_]+$/.test(code) ? ` (${code})` : ''}`,
  };
}
