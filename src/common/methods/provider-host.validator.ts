import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

/**
 * SSRF guard for admin-configured Email (SMTP) and SMS (HTTP gateway) hosts.
 * Unlike chat webhooks there is no fixed host allowlist, so the rule is:
 * only public unicast addresses, checked when the Integration is saved and
 * again before every send (DNS can change in between).
 *
 * `allowPrivate` is the non-production `ALLOW_CUSTOM_WEBHOOK_HOSTS` escape
 * hatch, used by tests and local mail catchers.
 */
export interface ProviderHostOptions {
  allowPrivate: boolean;
}

export class ProviderHostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderHostError';
  }
}

/** Standard SMTP submission and relay ports. */
export const SMTP_ALLOWED_PORTS = [25, 465, 587, 2525];

const HOSTNAME = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** Syntax only: a hostname or an IP literal. Returns it lowercased. */
export function normalizeHost(raw: string): string {
  const host = String(raw ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || !(HOSTNAME.test(host) || ipaddr.isValid(host))) {
    throw new ProviderHostError('Host must be a hostname or IP address');
  }
  return host;
}

function isPublicAddress(address: string): boolean {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}

/**
 * Throws unless every address `host` resolves to is public unicast. A host
 * that does not resolve is rejected too. Returns the checked addresses so a
 * caller can connect to one of them (no second lookup to rebind); with
 * `allowPrivate` it returns the host itself, unresolved.
 */
export async function assertPublicHost(
  rawHost: string,
  opts: ProviderHostOptions,
): Promise<string[]> {
  const host = normalizeHost(rawHost);
  if (opts.allowPrivate) return [host];

  let addresses: string[];
  if (ipaddr.isValid(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true, verbatim: true })).map(
        (a) => a.address,
      );
    } catch {
      throw new ProviderHostError(`Host "${host}" could not be resolved`);
    }
  }
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
    throw new ProviderHostError(
      `Host "${host}" resolves to a private, loopback or reserved address`,
    );
  }
  return addresses;
}

export function assertSmtpPort(port: number, opts: ProviderHostOptions): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ProviderHostError('SMTP port must be between 1 and 65535');
  }
  if (!opts.allowPrivate && !SMTP_ALLOWED_PORTS.includes(port)) {
    throw new ProviderHostError(
      `SMTP port must be one of ${SMTP_ALLOWED_PORTS.join(', ')}`,
    );
  }
}

/**
 * Validates an SMS gateway URL template's fixed part (placeholders may only
 * appear in the query string). HTTPS is required unless `allowPrivate`.
 * Returns the hostname for `assertPublicHost`.
 */
export function smsGatewayUrlHost(rawUrl: string, opts: ProviderHostOptions): string {
  const url = String(rawUrl ?? '').trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ProviderHostError('Gateway URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:' && !(opts.allowPrivate && parsed.protocol === 'http:')) {
    throw new ProviderHostError('Gateway URL must use HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new ProviderHostError(
      'Put gateway credentials in Secrets, not in the URL',
    );
  }
  if (/[{}]/.test(decodeURIComponent(parsed.host))) {
    throw new ProviderHostError('Placeholders are not allowed in the gateway host');
  }
  return normalizeHost(parsed.hostname);
}
