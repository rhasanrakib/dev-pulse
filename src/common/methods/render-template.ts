import type { TemplateVars } from '../interfaces/render-template.interface';
/**
 * Placeholders in SMS gateway templates: `{to}`, `{secret.API_KEY}`, …
 * Names are letters, digits, `_` and `.`; anything else is literal text.
 */
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_.]*)\}/g;

/** Names used in a template, in order of first use. */
export function templatePlaceholders(template: string): string[] {
  const names: string[] = [];
  for (const match of template.matchAll(PLACEHOLDER)) {
    if (!names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

/**
 * Names in `template` that are not in `known`. Used when an Integration is
 * saved, so a typo fails then rather than at send time.
 */
export function unknownPlaceholders(
  template: string,
  known: Iterable<string>,
): string[] {
  const allowed = new Set(known);
  return templatePlaceholders(template).filter((n) => !allowed.has(n));
}

/**
 * Replaces every known placeholder with `encode(value)`. Unknown
 * placeholders are left as written (save-time validation rejects them).
 */
export function renderTemplate(
  template: string,
  vars: TemplateVars,
  encode: (value: string) => string = (v) => v,
): string {
  return template.replace(PLACEHOLDER, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? encode(vars[name]) : whole,
  );
}
