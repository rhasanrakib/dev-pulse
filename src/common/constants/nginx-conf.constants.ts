import { NGINX_DIRS } from './deploy-validators.constants';

/** Largest nginx file the scan reads, in bytes. */
export const NGINX_SCAN_MAX_BYTES = 256 * 1024;

/**
 * Lists the nginx directories and prints every file, base64-encoded, in a
 * line-based format `parseNginxScan` reads. Read only; fixed text with no
 * user input.
 *   D <dir>                    the directory exists
 *   F <path>                   followed by one line of base64 content
 *   B <path> <bytes>           a file too large to read
 *   L <path> <resolved target> a symbolic link
 */
export const NGINX_SCAN_SCRIPT = [
  `max=${NGINX_SCAN_MAX_BYTES}`,
  `for d in ${NGINX_DIRS.join(' ')}; do`,
  '  [ -d "$d" ] || continue',
  `  printf 'D\\t%s\\n' "$d"`,
  '  for f in "$d"/*; do',
  '    if [ -L "$f" ]; then',
  `      printf 'L\\t%s\\t%s\\n' "$f" "$(readlink -f "$f" 2>/dev/null)"`,
  '    elif [ -f "$f" ]; then',
  '      n=$(wc -c < "$f" | tr -d " ")',
  '      if [ "$n" -gt "$max" ]; then',
  `        printf 'B\\t%s\\t%s\\n' "$f" "$n"`,
  '      else',
  `        printf 'F\\t%s\\n' "$f"; base64 < "$f" | tr -d '\\n'; printf '\\n'`,
  '      fi',
  '    fi',
  '  done',
  'done',
].join('\n');

/**
 * Applies one change to an nginx file, then tests the whole config:
 *   1. refuse if the file is not the version Dev Pulse last read (sha256, or "none")
 *   2. back it up to /var/backups/devpulse-nginx
 *   3. make the change (new content comes on stdin)
 *   4. `nginx -t`; on failure undo the change and exit 92
 *   5. reload nginx (systemctl, else `nginx -s reload`); a failed reload exits 94
 * Arguments: change, path, expected sha256, extra (link path, or new path for rename).
 */
export const NGINX_APPLY_SCRIPT = String.raw`
change="$1"; f="$2"; want="$3"; x="$4"
fail() { echo "DEVPULSE_ERROR $1"; exit "$2"; }
command -v nginx >/dev/null 2>&1 || fail "nginx is not installed on this server" 93
if [ -f "$f" ]; then have=$(sha256sum < "$f" | cut -d" " -f1); else have=none; fi
[ "$have" = "$want" ] || { echo "DEVPULSE_DRIFT $have"; exit 91; }
links_to() { for l in /etc/nginx/sites-enabled/*; do [ -L "$l" ] && [ "$(readlink -f "$l")" = "$1" ] && echo "$l"; done; }
bak=""
if [ -f "$f" ]; then
  mkdir -p /var/backups/devpulse-nginx && chmod 700 /var/backups/devpulse-nginx
  bak="/var/backups/devpulse-nginx/$(basename "$f").$(date +%Y%m%d-%H%M%S)"
  cp -p "$f" "$bak" || fail "Could not back up $f" 90
  echo "Backed up to $bak"
fi
tmp=""; made=""; removed=""
case "$change" in
  write)
    tmp=$(mktemp) || fail "mktemp failed" 90
    cat > "$tmp" || fail "Could not read the new content" 90
    mkdir -p "$(dirname "$f")"
    if [ -n "$bak" ]; then cat "$tmp" > "$f"; else cp "$tmp" "$f" && chmod 644 "$f"; fi || fail "Could not write $f" 90
    if [ -n "$x" ] && [ ! -e "$x" ] && [ ! -L "$x" ]; then ln -s "$f" "$x" && made="$x"; fi
    echo "Wrote $f" ;;
  delete)
    removed=$(links_to "$(readlink -f "$f")")
    for l in $removed; do rm -f "$l"; done
    rm -f "$f" || fail "Could not delete $f" 90
    echo "Deleted $f" ;;
  link)
    [ -e "$x" ] || [ -L "$x" ] && fail "$x already exists" 90
    ln -s "$f" "$x" || fail "Could not create $x" 90
    made="$x"; echo "Linked $x" ;;
  unlink)
    removed=$(links_to "$(readlink -f "$f")")
    for l in $removed; do rm -f "$l"; echo "Removed $l"; done ;;
  rename)
    [ -e "$x" ] && fail "$x already exists" 90
    mv "$f" "$x" || fail "Could not rename $f" 90
    echo "Renamed to $x" ;;
  *) fail "Unknown change" 90 ;;
esac
undo() {
  case "$change" in
    write) if [ -n "$bak" ]; then cat "$bak" > "$f"; else rm -f "$f"; fi; [ -n "$made" ] && rm -f "$made" ;;
    delete) cp -p "$bak" "$f"; for l in $removed; do ln -s "$f" "$l"; done ;;
    link) rm -f "$made" ;;
    unlink) for l in $removed; do ln -s "$f" "$l"; done ;;
    rename) mv "$x" "$f" ;;
  esac
}
[ -n "$tmp" ] && rm -f "$tmp"
echo "$ nginx -t"
if ! nginx -t 2>&1; then
  undo
  echo "DEVPULSE_RESTORED"
  exit 92
fi
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nginx 2>/dev/null; then
  systemctl reload nginx || nginx -s reload || exit 94
else
  nginx -s reload || exit 94
fi
echo "Reloaded nginx"
`;

/** Exit codes of the apply script. */
export const NGINX_APPLY_EXIT = { drift: 91, testFailed: 92, noNginx: 93, reloadFailed: 94 } as const;
