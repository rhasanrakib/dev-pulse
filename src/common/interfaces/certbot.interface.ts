export interface CertbotCertificate {
  name: string;
  domains: string[];
  expiresAt: Date | null;
  certPath: string | null;
  keyPath: string | null;
}

export type CertificateHealth = 'valid' | 'expiring' | 'expired' | 'unknown';
