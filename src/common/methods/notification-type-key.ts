/** Group for Notification Type keys that have no `.` prefix. */
export const UNGROUPED_NOTIFICATION_TYPE_GROUP = 'other';

/**
 * Readable name derived from a Notification Type key, used when a type is
 * auto-registered: `deploy.success` → `Deploy Success`.
 */
export function humanizeTypeKey(key: string): string {
  return key
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Display-only Notification Type Group: the key prefix before the first `.`,
 * or `other` when the key has no dot.
 */
export function notificationTypeGroup(key: string): string {
  const dot = key.indexOf('.');
  return dot > 0 ? key.slice(0, dot) : UNGROUPED_NOTIFICATION_TYPE_GROUP;
}

export interface NotificationTypeGroupView<T> {
  group: string;
  types: T[];
}

/**
 * Buckets Notification Types by group: groups A–Z with `other` last, types
 * sorted by key within each group.
 */
export function groupNotificationTypes<T extends { key: string }>(
  types: T[],
): NotificationTypeGroupView<T>[] {
  const buckets = new Map<string, T[]>();
  for (const type of types) {
    const group = notificationTypeGroup(type.key);
    const bucket = buckets.get(group);
    if (bucket) bucket.push(type);
    else buckets.set(group, [type]);
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => {
      if (a === b) return 0;
      if (a === UNGROUPED_NOTIFICATION_TYPE_GROUP) return 1;
      if (b === UNGROUPED_NOTIFICATION_TYPE_GROUP) return -1;
      return a.localeCompare(b);
    })
    .map(([group, bucket]) => ({
      group,
      types: bucket.sort((x, y) => x.key.localeCompare(y.key)),
    }));
}
