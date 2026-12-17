export type NginxTemplateKey = 'proxy' | 'static' | 'redirect' | 'blank';

export type NginxTemplateField = 'domains' | 'port' | 'root' | 'target' | 'maxBodySize';

export interface NginxTemplate {
  key: NginxTemplateKey;
  label: string;
  description: string;
  /** Form fields this template uses. */
  fields: NginxTemplateField[];
  /** nginx config with `{field}` placeholders. */
  body: string;
}

export type NginxTemplateValues = Partial<Record<NginxTemplateField, string>>;
