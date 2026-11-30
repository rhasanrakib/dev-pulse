import { BadRequestException, ConflictException } from '@nestjs/common';
import { NOTIFICATION_TYPE_KEY_REGEX } from './schemas/notification-type.schema';

describe('Notification Type Schema & Regex', () => {
  it('validates compliant notification type keys', () => {
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('deploy.success')).toBe(true);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('alert_critical')).toBe(true);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('system-reboot')).toBe(true);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('a')).toBe(true);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('billing.invoice.paid')).toBe(true);
  });

  it('rejects invalid notification type keys', () => {
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('')).toBe(false);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('.leading.dot')).toBe(false);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('-leading-dash')).toBe(false);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('_leading_underscore')).toBe(false);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('UPPERCASE.KEY')).toBe(false);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('has spaces in key')).toBe(false);
    expect(NOTIFICATION_TYPE_KEY_REGEX.test('a'.repeat(65))).toBe(false);
  });
});
