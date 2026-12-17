/** What a change to an nginx file did. */
export interface NginxChangeResult {
  /** The change is in place (nginx -t passed). */
  ok: boolean;
  /** Output of the change and of `nginx -t`. */
  output: string;
  /** nginx reloaded with the new config. */
  reloaded: boolean;
  /** `nginx -t` failed and the previous files were put back. */
  restored?: boolean;
}

export interface NewSiteInput {
  serverId: string;
  /** /etc/nginx/sites-available or /etc/nginx/conf.d */
  dir: string;
  fileName: string;
  content: string;
  /** For sites-available: link it from sites-enabled. */
  enable: boolean;
}

export interface ScanResult {
  server: string;
  ok: boolean;
  error: string | null;
  sites: number;
  certificates: number;
}
