/** Wraps a value in single quotes for POSIX shells (bash, zsh, sh). */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * A copy-paste `curl` that sends one Notification of the given Type.
 * The API key is left as `$DEVRELAY_API_KEY`: the raw key is shown only once
 * and never stored, so it cannot be embedded here.
 */
export function buildSendNotificationCurl(
  baseUrl: string,
  type: { key: string; name: string },
): string {
  const body = JSON.stringify(
    {
      type: type.key,
      title: type.name,
      message: `Example ${type.key} notification`,
      priority: 'normal',
      metadata: { source: 'curl' },
    },
    null,
    2,
  );
  const url = `${baseUrl.replace(/\/+$/, '')}/api/v1/notifications`;
  return [
    `curl -X POST ${shellQuote(url)} \\`,
    `  -H "Authorization: Bearer $DEVRELAY_API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d ${shellQuote(body)}`,
  ].join('\n');
}

/** A copy-paste `curl` that registers a Notification Type for the Project. */
export function buildRegisterTypeCurl(baseUrl: string): string {
  const body = JSON.stringify(
    { key: 'deploy.failed', name: 'Deploy failed', description: 'CI/CD failures' },
    null,
    2,
  );
  const url = `${baseUrl.replace(/\/+$/, '')}/api/v1/notification-types`;
  return [
    `curl -X POST ${shellQuote(url)} \\`,
    `  -H "Authorization: Bearer $DEVRELAY_API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d ${shellQuote(body)}`,
  ].join('\n');
}
