import {
  groupNotificationTypes,
  humanizeTypeKey,
  notificationTypeGroup,
} from './notification-type-key';

describe('humanizeTypeKey', () => {
  it('title-cases each dot, underscore or hyphen separated part', () => {
    expect(humanizeTypeKey('deploy.success')).toBe('Deploy Success');
    expect(humanizeTypeKey('payment_gateway.timed-out')).toBe(
      'Payment Gateway Timed Out',
    );
  });

  it('ignores repeated separators', () => {
    expect(humanizeTypeKey('a..b__c')).toBe('A B C');
  });

  it('keeps digits as-is', () => {
    expect(humanizeTypeKey('9am.report')).toBe('9am Report');
  });
});

describe('notificationTypeGroup', () => {
  it('returns the prefix before the first dot', () => {
    expect(notificationTypeGroup('deploy.success')).toBe('deploy');
    expect(notificationTypeGroup('deploy.prod.failed')).toBe('deploy');
  });

  it('returns other for keys without a dot', () => {
    expect(notificationTypeGroup('heartbeat')).toBe('other');
  });
});

describe('groupNotificationTypes', () => {
  it('sorts groups A–Z with other last, and types by key within a group', () => {
    const groups = groupNotificationTypes([
      { key: 'heartbeat' },
      { key: 'deploy.success' },
      { key: 'billing.refund' },
      { key: 'deploy.failed' },
      { key: 'zeta.x' },
    ]);

    expect(groups).toEqual([
      { group: 'billing', types: [{ key: 'billing.refund' }] },
      {
        group: 'deploy',
        types: [{ key: 'deploy.failed' }, { key: 'deploy.success' }],
      },
      { group: 'zeta', types: [{ key: 'zeta.x' }] },
      { group: 'other', types: [{ key: 'heartbeat' }] },
    ]);
  });

  it('returns no groups for no types', () => {
    expect(groupNotificationTypes([])).toEqual([]);
  });
});
