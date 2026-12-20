import { describe, expect, it } from '@jest/globals';
import { newPasswordIssue, newPasswordProblem, passwordProblem } from './password-policy';

describe('password policy', () => {
  it('needs 12 to 128 characters', () => {
    expect(passwordProblem('short-pass1')).toMatch(/at least 12/);
    expect(passwordProblem('x'.repeat(129) + 'y')).toMatch(/at most 128/);
    expect(passwordProblem('correct horse battery')).toBeNull();
  });

  it('refuses common and repeated passwords', () => {
    expect(passwordProblem('Password1234')).toMatch(/too easy/);
    expect(passwordProblem('aaaaaaaaaaaaaa')).toMatch(/too easy/);
  });

  it("refuses the email's name in the password", () => {
    expect(passwordProblem('rakib-secret-words', 'rakib@example.test')).toMatch(/email/);
    expect(passwordProblem('rakib-secret-words', 'someone@example.test')).toBeNull();
  });

  it('checks the confirmation', () => {
    expect(newPasswordProblem('', '')).toMatch(/Enter/);
    expect(newPasswordProblem('correct horse battery', 'correct horse')).toMatch(/match/);
    expect(newPasswordProblem('correct horse battery', 'correct horse battery')).toBeNull();
  });

  it('says which field a problem belongs to', () => {
    expect(newPasswordIssue('', '')).toEqual({ field: 'password', message: 'Enter a new password' });
    expect(newPasswordIssue('short', 'short')?.field).toBe('password');
    // A weak password is reported on the password, even when the repeat differs too
    expect(newPasswordIssue('Password1234', 'other')).toEqual({ field: 'password', message: 'That password is too easy to guess' });
    expect(newPasswordIssue('correct horse battery', 'correct horse')).toEqual({ field: 'confirm', message: "The passwords don't match" });
    expect(newPasswordIssue('correct horse battery', 'correct horse battery')).toBeNull();
  });
});
