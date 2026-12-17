import { classifySmtpError } from './smtp-error.util';

describe('classifySmtpError', () => {
  it('retries SMTP 4xx replies and connection failures', () => {
    expect(classifySmtpError({ responseCode: 421, response: '421 4.7.0 Try again later' })).toMatchObject({
      outcome: 'transient', retryable: true, error: 'SMTP server deferred the message: 421 4.7.0 Try again later',
    });
    expect(classifySmtpError({ responseCode: 452 }).outcome).toBe('transient');
    expect(classifySmtpError({ code: 'ETIMEDOUT' })).toMatchObject({ outcome: 'transient', error: 'Could not reach the SMTP server (ETIMEDOUT)' });
  });

  it('never retries 5xx replies, auth or envelope errors', () => {
    expect(classifySmtpError({ responseCode: 550, response: '550 5.1.1 User unknown\r\nmore' })).toMatchObject({
      outcome: 'permanent', retryable: false, error: 'SMTP server rejected the message: 550 5.1.1 User unknown',
    });
    expect(classifySmtpError({ code: 'EAUTH', responseCode: 535 }).error).toMatch(/authentication/);
    expect(classifySmtpError({ code: 'EENVELOPE' }).outcome).toBe('permanent');
  });

  it('treats unknown errors as transient without leaking their text', () => {
    expect(classifySmtpError(new Error('secret host smtp.internal:25'))).toEqual({
      outcome: 'transient', success: false, retryable: true, error: 'SMTP error',
    });
  });
});
