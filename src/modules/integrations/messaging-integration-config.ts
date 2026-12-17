import { BadRequestException } from '@nestjs/common';
import { isEmailAddress } from '../../common/methods/address-list';
import { unknownPlaceholders } from '../../common/methods/render-template';
import type { MessagingIntegrationInput } from './interfaces/messaging-integration-input.interface';
import type {
  SmsBodyType,
  SmsGatewayConfig,
  SmsGatewayCredentials,
  SmsHttpMethod,
} from './interfaces/sms-gateway-config.interface';
import type {
  SmtpConfig,
  SmtpCredentials,
  SmtpSecurity,
} from './interfaces/smtp-config.interface';

/** Pure validation of Email / SMS Integration form fields (DNS checks live in the service). */

const SMTP_SECURITY: SmtpSecurity[] = ['tls', 'starttls', 'none'];
const SMS_METHODS: SmsHttpMethod[] = ['GET', 'POST'];
const SMS_BODY_TYPES: SmsBodyType[] = ['json', 'form'];
const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,39}$/;
const PARAM_NAME = /^[A-Za-z0-9_.\-[\]]{1,64}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const MAX_LINES = 30;

/** Placeholders every SMS template may use, besides `secret.*`. */
export const SMS_BASE_PLACEHOLDERS = ['to', 'to_digits', 'message', 'senderId'];

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function bad(message: string): never {
  throw new BadRequestException(message);
}

/**
 * Parses `name<sep>value` lines. Blank lines are skipped; the first
 * separator splits, so values may contain it.
 */
export function parseKeyValueLines(
  text: string | undefined,
  separator: '=' | ':',
  label: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > MAX_LINES) bad(`${label}: at most ${MAX_LINES} lines`);
  for (const line of lines) {
    const at = line.indexOf(separator);
    if (at <= 0) bad(`${label}: "${line.slice(0, 40)}" must look like name${separator}value`);
    const name = line.slice(0, at).trim();
    if (Object.prototype.hasOwnProperty.call(out, name)) bad(`${label}: "${name}" appears twice`);
    out[name] = line.slice(at + 1).trim();
  }
  return out;
}

export function buildSmtpConfig(
  input: MessagingIntegrationInput,
  isCreate: boolean,
): { config: SmtpConfig; credentials?: SmtpCredentials } {
  const host = str(input.smtpHost);
  if (!host) bad('SMTP host is required');

  const security = (str(input.smtpSecurity) || 'starttls') as SmtpSecurity;
  if (!SMTP_SECURITY.includes(security)) bad('SMTP security must be TLS, STARTTLS or none');

  const portText = str(input.smtpPort) || (security === 'tls' ? '465' : '587');
  const port = Number(portText);
  if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535) bad('SMTP port must be a number between 1 and 65535');

  const fromEmail = str(input.smtpFromEmail);
  if (!isEmailAddress(fromEmail)) bad('From address must be a valid email address');
  const fromName = str(input.smtpFromName);
  if (fromName.length > 100 || /[\r\n]/.test(fromName)) bad('From name must be one line of at most 100 characters');
  const replyTo = str(input.smtpReplyTo);
  if (replyTo && !isEmailAddress(replyTo)) bad('Reply-To must be a valid email address');

  const username = str(input.smtpUsername);
  if (username.length > 200) bad('SMTP username is too long');
  const password = typeof input.smtpPassword === 'string' ? input.smtpPassword : '';
  if (password.length > 500) bad('SMTP password is too long');

  const config: SmtpConfig = { host, port, security, username, fromEmail, fromName, replyTo };
  // Blank password on edit keeps the stored one; on create it means "no password".
  if (isCreate || password) return { config, credentials: { password } };
  return { config };
}

export function buildSmsGatewayConfig(
  input: MessagingIntegrationInput,
  storedSecretNames: string[] | null,
): { config: SmsGatewayConfig; credentials?: SmsGatewayCredentials } {
  const url = str(input.smsUrl);
  if (!url) bad('Gateway URL is required');
  if (url.length > 2000) bad('Gateway URL is too long');

  const method = (str(input.smsMethod) || 'POST').toUpperCase() as SmsHttpMethod;
  if (!SMS_METHODS.includes(method)) bad('Gateway method must be GET or POST');
  const bodyType = (str(input.smsBodyType) || 'json') as SmsBodyType;
  if (!SMS_BODY_TYPES.includes(bodyType)) bad('Gateway body must be JSON or form');

  const params = parseKeyValueLines(input.smsParams, '=', 'Parameters');
  for (const name of Object.keys(params)) {
    if (!PARAM_NAME.test(name)) bad(`Parameters: "${name}" is not a valid parameter name`);
  }
  const headers = parseKeyValueLines(input.smsHeaders, ':', 'Headers');
  for (const name of Object.keys(headers)) {
    if (!HEADER_NAME.test(name)) bad(`Headers: "${name}" is not a valid header name`);
    if (/^(host|content-length|transfer-encoding|connection)$/i.test(name)) bad(`Headers: "${name}" is set automatically`);
  }

  const secretsText = str(input.smsSecrets);
  let credentials: SmsGatewayCredentials | undefined;
  let secretNames: string[];
  if (secretsText || storedSecretNames === null) {
    const secrets = parseKeyValueLines(secretsText, '=', 'Secrets');
    for (const name of Object.keys(secrets)) {
      if (!SECRET_NAME.test(name)) bad(`Secrets: "${name}" must be UPPER_SNAKE_CASE`);
      if (!secrets[name]) bad(`Secrets: "${name}" has no value`);
    }
    credentials = { secrets };
    secretNames = Object.keys(secrets);
  } else {
    secretNames = storedSecretNames;
  }

  const senderId = str(input.smsSenderId);
  if (senderId.length > 20) bad('Sender ID must be at most 20 characters');
  const successContains = str(input.smsSuccessContains);
  if (successContains.length > 200) bad('Success text must be at most 200 characters');

  const known = [...SMS_BASE_PLACEHOLDERS, ...secretNames.map((n) => `secret.${n}`)];
  const templates = [url, ...Object.values(params), ...Object.values(headers)];
  const unknown = [...new Set(templates.flatMap((t) => unknownPlaceholders(t, known)))];
  if (unknown.length > 0) {
    bad(`Unknown placeholder ${unknown.map((n) => `{${n}}`).join(', ')}. Use {to}, {to_digits}, {message}, {senderId} or {secret.NAME}`);
  }
  const used = templates.join('\n');
  if (!/\{to(_digits)?\}/.test(used)) bad('The gateway request must include {to} or {to_digits}');
  if (!used.includes('{message}')) bad('The gateway request must include {message}');

  return {
    config: { url, method, bodyType, params, headers, senderId, successContains, secretNames },
    credentials,
  };
}
