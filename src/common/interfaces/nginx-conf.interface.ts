/** What Dev Pulse shows about one nginx file. */
export interface NginxConfSummary {
  serverNames: string[];
  listen: string[];
  proxyPass: string[];
  root: string | null;
  /** `return 301 https://…` style redirects. */
  redirect: string | null;
  sslCertificate: string | null;
}

export interface ScannedFile {
  path: string;
  /** Null when the file was too large to read. */
  content: string | null;
  size: number;
  /** sha256 of the file's bytes; null when it was too large to read. */
  sha256: string | null;
}

export interface NginxScan {
  dirs: string[];
  files: ScannedFile[];
  links: { path: string; target: string }[];
}

/** Changes Dev Pulse makes to nginx files. */
export type NginxChange = 'write' | 'delete' | 'link' | 'unlink' | 'rename';
