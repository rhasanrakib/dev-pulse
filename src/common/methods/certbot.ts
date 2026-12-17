import { cmd, sudo } from './shell-quote';
import { isDomain } from './deploy-validators';

export interface CertbotCertificate {
  name: string;
  domains: string[];
  expiresAt: Date | null;
  certPath: string | null;
  keyPath: string | null;
}

/** Reads `certbot certificates` output. */
export function parseCertbotCertificates(output: string): CertbotCertificate[] {
  const certs: CertbotCertificate[] = [];
  let current: CertbotCertificate | null = null;
  for (const raw of output.split('\n')) {
    const line = raw.trim();
    const m = /^([A-Za-z ]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, value] = m;
    if (key === 'Certificate Name') {
      current = { name: value.trim(), domains: [], expiresAt: null, certPath: null, keyPath: null };
      certs.push(current);
    } else if (!current) {
      continue;
    } else if (key === 'Domains') {
      current.domains = value.split(/\s+/).filter(Boolean);
    } else if (key === 'Expiry Date') {
      // 2025-03-01 12:00:00+00:00 (VALID: 80 days)
      const date = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})([+-]\d{2}:?\d{2}|Z)?/.exec(value);
      if (date) {
        const parsed = new Date(`${date[1]}T${date[2]}${date[3] ?? 'Z'}`);
        current.expiresAt = Number.isNaN(parsed.getTime()) ? null : parsed;
      }
    } else if (key === 'Certificate Path') {
      current.certPath = value.trim();
    } else if (key === 'Private Key Path') {
      current.keyPath = value.trim();
    }
  }
  return certs;
}

export type CertificateHealth = 'valid' | 'expiring' | 'expired' | 'unknown';

/** Under this many days a certificate counts as expiring. */
export const CERT_EXPIRING_DAYS = 21;

export function certificateHealth(expiresAt: Date | string | null | undefined, now = new Date()): CertificateHealth {
  if (!expiresAt) return 'unknown';
  const ms = new Date(expiresAt).getTime() - now.getTime();
  if (ms <= 0) return 'expired';
  return ms < CERT_EXPIRING_DAYS * 86_400_000 ? 'expiring' : 'valid';
}

/** A certbot certificate name: a domain, sometimes with a `-0001` suffix. */
export function isCertName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(value);
}

/** A plain email address for Let's Encrypt expiry notices. */
export function isEmail(value: string): boolean {
  return /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}$/.test(value);
}

export const certbot = {
  list: (useSudo: boolean) => cmd([...sudo(useSudo), 'certbot', 'certificates']),

  /** Gets a certificate and lets certbot add it (and an HTTP to HTTPS redirect) to the nginx site. */
  issue(useSudo: boolean, domains: string[], email: string, redirect: boolean) {
    if (domains.length === 0 || !domains.every((d) => isDomain(d) && !d.startsWith('*.'))) {
      throw new Error('Certbot needs plain domain names (no wildcards with the nginx plugin)');
    }
    if (!isEmail(email)) throw new Error('A valid email address is needed for expiry notices');
    return cmd([
      ...sudo(useSudo),
      'certbot', '--nginx', '--non-interactive', '--agree-tos', '-m', email,
      '--cert-name', domains[0],
      ...domains.flatMap((d) => ['-d', d]),
      redirect ? '--redirect' : '--no-redirect',
    ]);
  },

  renew(useSudo: boolean, name: string, dryRun: boolean) {
    if (!isCertName(name)) throw new Error('Bad certificate name');
    return cmd([...sudo(useSudo), 'certbot', 'renew', '--cert-name', name, '--non-interactive', ...(dryRun ? ['--dry-run'] : [])]);
  },

  delete(useSudo: boolean, name: string) {
    if (!isCertName(name)) throw new Error('Bad certificate name');
    return cmd([...sudo(useSudo), 'certbot', 'delete', '--cert-name', name, '--non-interactive']);
  },
};
