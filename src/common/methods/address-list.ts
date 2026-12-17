/**
 * Splits a comma, semicolon or newline separated list (as typed into the
 * Compose form) into trimmed, de-duplicated entries.
 */
export function parseAddressList(input: unknown): string[] {
  const parts = (Array.isArray(input) ? input : [input])
    .filter((v): v is string => typeof v === 'string')
    .flatMap((v) => v.split(/[,;\r\n]+/))
    .map((v) => v.trim())
    .filter(Boolean);
  return [...new Set(parts)];
}

/** E.164: `+`, country code, up to 15 digits in total. */
export const E164_REGEX = /^\+[1-9]\d{6,14}$/;

/** Removes spaces, dashes, dots and brackets people type in phone numbers. */
export function normalizePhone(raw: string): string {
  return String(raw ?? '').replace(/[\s\-().]/g, '');
}

export function isE164(phone: string): boolean {
  return E164_REGEX.test(phone);
}

/** Pragmatic address check (one @, a dotted domain, no spaces or brackets). */
export function isEmailAddress(value: string): boolean {
  return (
    value.length <= 254 &&
    /^[^\s@<>()[\]\\,;:"]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(value)
  );
}
