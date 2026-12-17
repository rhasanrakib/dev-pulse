/** True for an absolute http(s) URL. */
export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

const SLACK_EMOJI_NAME = /^[a-z0-9_+'-]{1,100}$/;

/**
 * Normalizes a Slack emoji to `:name:` form, accepting `rocket` or `:rocket:`
 * (case-insensitive). Returns '' for blank input and null when invalid.
 */
export function normalizeSlackEmoji(value: string | undefined): string | null {
  const trimmed = (value ?? '').trim().toLowerCase();
  if (!trimmed) return '';
  const name = trimmed.replace(/^:/, '').replace(/:$/, '');
  return SLACK_EMOJI_NAME.test(name) ? `:${name}:` : null;
}
