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

function jsonCurl(baseUrl: string, path: string, body: unknown): string {
  const url = `${baseUrl.replace(/\/+$/, '')}${path}`;
  return [
    `curl -X POST ${shellQuote(url)} \\`,
    `  -H "Authorization: Bearer $DEVRELAY_API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d ${shellQuote(JSON.stringify(body, null, 2))}`,
  ].join('\n');
}

/**
 * A copy-paste `curl` that sends an email with one attachment. `key` names
 * the Integration; without it the Project's default Email Integration is used.
 */
export function buildSendEmailCurl(baseUrl: string, key?: string): string {
  return jsonCurl(baseUrl, '/api/v1/emails', {
    ...(key ? { integration: key } : {}),
    to: ['parent@example.com'],
    cc: ['office@example.com'],
    subject: 'Fee receipt',
    text: 'Your payment was received. The receipt is attached.',
    html: '<p>Your payment was received. The receipt is attached.</p>',
    attachments: [
      { filename: 'receipt.txt', contentType: 'text/plain', content: 'UmVjZWlwdCAjMTAwMQ==' },
    ],
  });
}

/** A copy-paste `curl` that sends one SMS to two numbers. */
export function buildSendSmsCurl(baseUrl: string, key?: string): string {
  return jsonCurl(baseUrl, '/api/v1/sms', {
    ...(key ? { integration: key } : {}),
    to: ['+8801711000000', '+8801811000000'],
    message: 'Your OTP is 482913. It expires in 5 minutes.',
  });
}
