/**
 * DNS record rules for the Cloudflare pages: which types can be edited here,
 * how names are written (relative to the zone, `@` for the zone itself), and
 * the checks a record passes before it is sent to Cloudflare.
 */

/** Types that can be added and edited here; others are shown read-only. */
export const DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS'] as const;

/** Types Cloudflare can proxy (orange cloud). */
export const PROXIABLE_TYPES: ReadonlyArray<string> = ['A', 'AAAA', 'CNAME'];

/** TTL choices; 1 means Cloudflare's automatic TTL. */
export const TTL_CHOICES: ReadonlyArray<[number, string]> = [
  [1, 'Auto'],
  [60, '1 min'],
  [300, '5 min'],
  [1800, '30 min'],
  [3600, '1 hr'],
  [43200, '12 hr'],
  [86400, '1 day'],
];
