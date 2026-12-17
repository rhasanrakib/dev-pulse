/**
 * Removes secrets from deployment log lines before they are stored or
 * streamed: every env value of 6+ characters and every private key block.
 */
export const MASK = '••••';

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;

/** Values of `KEY=value` lines in env file content (quotes stripped). */
export function envValues(content: string): string[] {
  const values: string[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value) values.push(value);
  }
  return values;
}

/** Keys of `KEY=value` lines, for showing which variables a file sets. */
export function envKeys(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^export\s+/, ''))
    .filter((l) => l && !l.startsWith('#') && l.indexOf('=') > 0)
    .map((l) => l.slice(0, l.indexOf('=')).trim());
}

export class LogMasker {
  private readonly secrets: string[];

  constructor(secrets: Iterable<string>) {
    // Longest first so a secret containing another is masked whole
    this.secrets = [...new Set([...secrets].filter((s) => s.length >= 6))].sort((a, b) => b.length - a.length);
  }

  mask(text: string): string {
    let out = text.replace(PRIVATE_KEY_BLOCK, MASK);
    for (const secret of this.secrets) {
      if (out.includes(secret)) out = out.split(secret).join(MASK);
    }
    return out;
  }
}
