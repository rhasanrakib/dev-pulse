import type { MessageSendResult } from '../interfaces/message-provider.interface';

const CONNECTION_CODES = new Set([
  'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ETLS', 'EPROTOCOL',
  'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN',
]);

/** First line of the server reply, without control characters, at most 160 chars. */
function shortReply(response: unknown): string {
  if (typeof response !== 'string') return '';
  const line = response.split(/\r?\n/)[0].replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/**
 * Maps a nodemailer error to the webhook outcome model:
 * - SMTP 4xx replies and connection problems are transient (retry);
 * - SMTP 5xx replies, authentication and envelope errors are permanent.
 */
export function classifySmtpError(err: any): MessageSendResult {
  const code: string | undefined = typeof err?.code === 'string' ? err.code : undefined;
  const responseCode: number | undefined =
    typeof err?.responseCode === 'number' ? err.responseCode : undefined;
  const reply = shortReply(err?.response);

  if (code === 'EAUTH') {
    return {
      outcome: 'permanent', success: false, retryable: false, statusCode: responseCode,
      error: 'SMTP authentication failed; check the username and password',
    };
  }
  if (responseCode !== undefined && responseCode >= 500) {
    return {
      outcome: 'permanent', success: false, retryable: false, statusCode: responseCode,
      error: `SMTP server rejected the message${reply ? `: ${reply}` : ` (${responseCode})`}`,
    };
  }
  if (responseCode !== undefined && responseCode >= 400) {
    return {
      outcome: 'transient', success: false, retryable: true, statusCode: responseCode,
      error: `SMTP server deferred the message${reply ? `: ${reply}` : ` (${responseCode})`}`,
    };
  }
  if (code && CONNECTION_CODES.has(code)) {
    return {
      outcome: 'transient', success: false, retryable: true,
      error: `Could not reach the SMTP server (${code})`,
    };
  }
  if (code === 'EENVELOPE' || code === 'EMESSAGE') {
    return {
      outcome: 'permanent', success: false, retryable: false,
      error: code === 'EENVELOPE' ? 'SMTP server refused the recipients' : 'The message could not be built',
    };
  }
  return {
    outcome: 'transient', success: false, retryable: true,
    error: `SMTP error${code && /^[A-Z_]+$/.test(code) ? ` (${code})` : ''}`,
  };
}
