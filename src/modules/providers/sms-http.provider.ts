import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import {
  assertPublicHost,
  ProviderHostError,
  smsGatewayUrlHost,
} from '../../common/methods/provider-host.validator';
import { renderTemplate } from '../../common/methods/render-template';
import type { TemplateVars } from '../../common/interfaces/render-template.interface';
import type {
  SmsGatewayConfig,
  SmsGatewayCredentials,
} from '../integrations/interfaces/sms-gateway-config.interface';
import type {
  MessageSendResult,
  SmsPayload,
} from './interfaces/message-provider.interface';
import { classifyHttpStatus, networkFailure } from './utils/http-client.util';
import type { SmsGatewayRequest } from './interfaces/sms-http.interface';

/** Most of a gateway reply we read, to look for `successContains`. */
const MAX_RESPONSE_BYTES = 8192;

/** Template variables for one SMS. */
export function smsTemplateVars(
  config: SmsGatewayConfig,
  credentials: SmsGatewayCredentials,
  sms: SmsPayload,
): TemplateVars {
  const vars: TemplateVars = {
    to: sms.to,
    to_digits: sms.to.replace(/^\+/, ''),
    message: sms.message,
    senderId: config.senderId,
  };
  for (const [name, value] of Object.entries(credentials.secrets ?? {})) {
    vars[`secret.${name}`] = value;
  }
  return vars;
}

/**
 * Builds the HTTP request for one SMS from the gateway templates. Values are
 * encoded for where they land (URL, form or JSON), never the template text.
 * Throws ProviderHostError if rendering changed the host or a header value
 * contains a line break.
 */
export function buildSmsGatewayRequest(
  config: SmsGatewayConfig,
  credentials: SmsGatewayCredentials,
  sms: SmsPayload,
): SmsGatewayRequest {
  const vars = smsTemplateVars(config, credentials, sms);
  const target = new URL(renderTemplate(config.url, vars, encodeURIComponent));
  if (target.host !== new URL(config.url).host) {
    throw new ProviderHostError('Gateway URL host changed while rendering');
  }

  const params: Record<string, string> = {};
  for (const [name, template] of Object.entries(config.params ?? {})) {
    params[name] = renderTemplate(template, vars);
  }

  const headers: Record<string, string> = { Accept: 'application/json, text/plain, */*' };
  for (const [name, template] of Object.entries(config.headers ?? {})) {
    const value = renderTemplate(template, vars);
    if (/[\r\n]/.test(value)) throw new ProviderHostError(`Header "${name}" would contain a line break`);
    headers[name] = value;
  }

  if (config.method === 'GET') {
    for (const [name, value] of Object.entries(params)) {
      target.searchParams.append(name, value);
    }
    return { url: target.toString(), method: 'GET', headers };
  }

  if (config.bodyType === 'form') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    return { url: target.toString(), method: 'POST', headers, body: new URLSearchParams(params).toString() };
  }
  headers['Content-Type'] = 'application/json';
  return { url: target.toString(), method: 'POST', headers, body: JSON.stringify(params) };
}

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < MAX_RESPONSE_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      size += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, MAX_RESPONSE_BYTES);
}

/**
 * Sends one SMS through an admin-configured HTTP gateway. Same outcome
 * classification as chat webhooks, plus: a 2xx whose body lacks
 * `successContains` is a permanent failure (gateways often report errors with
 * HTTP 200). Never throws; errors never include the URL, secrets or message.
 */
@Injectable()
export class SmsHttpProvider {
  constructor(private readonly appConfig: AppConfigService) {}

  async send(
    config: SmsGatewayConfig,
    credentials: SmsGatewayCredentials,
    sms: SmsPayload,
  ): Promise<MessageSendResult> {
    const hostOptions = {
      allowPrivate: this.appConfig.allowCustomWebhookHosts && !this.appConfig.isProduction,
    };
    let request: SmsGatewayRequest;
    try {
      await assertPublicHost(smsGatewayUrlHost(config.url, hostOptions), hostOptions);
      request = buildSmsGatewayRequest(config, credentials, sms);
    } catch (err) {
      return {
        outcome: 'permanent', success: false, retryable: false,
        error: err instanceof ProviderHostError ? err.message : 'Gateway request could not be built',
      };
    }

    const timeoutMs = this.appConfig.providerTimeoutMs;
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: 'manual',
        signal,
      });
    } catch (err) {
      return networkFailure(err, signal, timeoutMs);
    }

    const classified = classifyHttpStatus(response.status, response.headers);
    if (!classified.success || !config.successContains) {
      await response.body?.cancel().catch(() => undefined);
      return classified;
    }
    const text = await readLimited(response).catch(() => '');
    if (!text.includes(config.successContains)) {
      return {
        outcome: 'permanent', success: false, retryable: false, statusCode: response.status,
        error: `Gateway replied HTTP ${response.status} without "${config.successContains}"`,
      };
    }
    return classified;
  }
}
