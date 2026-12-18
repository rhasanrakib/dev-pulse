/** Flash shown once on the next admin page. */
export interface Flash {
  success?: string;
  error?: string;
  warning?: string;
  apiKey?: string;
  /** Extra one-time values a page may show (e.g. a webhook secret). */
  [key: string]: string | undefined;
}
