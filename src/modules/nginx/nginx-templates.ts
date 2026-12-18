import { renderTemplate } from '../../common/methods/render-template';
import { isAbsoluteDir, isDomain, isPort, splitList } from '../../common/methods/deploy-validators';
import type { NginxTemplate, NginxTemplateKey, NginxTemplateValues } from './interfaces/nginx-template.interface';
import { NGINX_TEMPLATES } from '../../common/constants/nginx.constants';

const HEADER = '# Created by Dev Pulse from the "{template}" template. Safe to edit.\n';

export function findTemplate(key: string): NginxTemplate | undefined {
  return NGINX_TEMPLATES.find((t) => t.key === key);
}

/** Checks the values a template needs; returns the first problem, or null. */
export function templateValuesError(template: NginxTemplate, values: NginxTemplateValues): string | null {
  const domains = splitList(values.domains ?? '');
  if (domains.length === 0) return 'Enter at least one domain';
  const bad = domains.find((d) => !isDomain(d));
  if (bad) return `"${bad}" is not a domain name`;
  if (template.fields.includes('port') && !isPort(Number(values.port))) return 'Port must be between 1 and 65535';
  if (template.fields.includes('root') && !isAbsoluteDir(values.root ?? '')) return 'Folder must be an absolute path such as /var/www/site';
  if (template.fields.includes('target') && !/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/.test(values.target ?? '')) {
    return 'Redirect to must be a URL such as https://example.com';
  }
  if (template.fields.includes('maxBodySize') && !/^\d{1,4}[kKmMgG]?$/.test(values.maxBodySize ?? '')) {
    return 'Max upload size must look like 10m';
  }
  return null;
}

/** Renders a template from values already checked with `templateValuesError`. */
export function renderNginxTemplate(key: NginxTemplateKey, values: NginxTemplateValues): string {
  const template = findTemplate(key);
  if (!template) throw new Error('Unknown template');
  const error = templateValuesError(template, values);
  if (error) throw new Error(error);
  const vars = {
    template: template.label,
    domains: splitList(values.domains ?? '').join(' '),
    port: String(Number(values.port)),
    root: (values.root ?? '').replace(/\/+$/, ''),
    target: (values.target ?? '').replace(/\/+$/, ''),
    maxBodySize: values.maxBodySize || '10m',
  };
  return renderTemplate(HEADER, vars) + renderTemplate(template.body, vars);
}
