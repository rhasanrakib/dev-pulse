import { redactRecipients } from './redact-recipients';

describe('redactRecipients', () => {
  it('removes email addresses, keeping the rest of an SMTP reply', () => {
    expect(redactRecipients('SMTP server rejected the message: 550 5.1.1 <ana.k+x@school.example>: no such user')).toBe(
      'SMTP server rejected the message: 550 5.1.1 <<address>>: no such user',
    );
  });

  it('removes phone numbers but not status codes', () => {
    expect(redactRecipients('Gateway replied HTTP 400 for +880 1711-000000')).toBe('Gateway replied HTTP 400 for <number>');
    expect(redactRecipients('Attempt 2 failed, retrying: HTTP 503')).toBe('Attempt 2 failed, retrying: HTTP 503');
  });
});
