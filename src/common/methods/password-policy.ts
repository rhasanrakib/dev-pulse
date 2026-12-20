import { PASSWORD_MIN, PASSWORD_MAX } from '../constants/password-policy.constants';

/** A short list of passwords that are long enough but guessed first. */
const COMMON = new Set([
  '123456789012', '1234567890123', 'qwertyuiopas', 'password1234', 'password12345', 'passwordpassword',
  'iloveyou1234', 'administrator', 'administrator1', 'adminadminadmin', 'welcome12345', 'letmein12345',
  'changeme1234', 'qwerty123456', '111111111111', '000000000000', 'abcdefghijkl', 'abc123abc123',
  'devpulse1234', 'devrelay1234', 'trustno11234', 'football1234', 'baseball1234', 'superman1234',
]);

/** Why a password can't be used, or null if it can. */
export function passwordProblem(password: string, email?: string | null): string | null {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) {
    return `Use at least ${PASSWORD_MIN} characters`;
  }
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters`;
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password)) return 'That password is too easy to guess';
  const local = (email ?? '').split('@')[0]?.toLowerCase() ?? '';
  if (local.length >= 3 && lower.includes(local)) return "Don't use your email in your password";
  return null;
}

/**
 * Problem with a new password and its confirmation, or null, with the field
 * it belongs to so the form can show it there.
 */
export function newPasswordIssue(
  password: unknown,
  confirm: unknown,
  email?: string | null,
): { field: 'password' | 'confirm'; message: string } | null {
  if (typeof password !== 'string' || !password) return { field: 'password', message: 'Enter a new password' };
  const weak = passwordProblem(password, email);
  if (weak) return { field: 'password', message: weak };
  if (password !== confirm) return { field: 'confirm', message: "The passwords don't match" };
  return null;
}

/** Problem with a new password and its confirmation, or null. */
export function newPasswordProblem(password: unknown, confirm: unknown, email?: string | null): string | null {
  return newPasswordIssue(password, confirm, email)?.message ?? null;
}
