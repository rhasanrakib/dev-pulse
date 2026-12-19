#!/bin/sh
# Dev Pulse WireGuard sidecar (ADR 0011).
#
# - Makes the platform's key once, in /etc/wireguard (the private `wg-key`
#   volume), and publishes only the public key to the shared directory.
# - Waits for Dev Pulse to write a config template to the shared directory,
#   checks it allows nothing but plain WireGuard settings, fills in the key
#   and brings wg0 up (or applies changes live).
# - Reports state (up, last handshake) to the shared directory.
set -u
KEYDIR=/etc/wireguard
SHARED=${WG_SHARED_DIR:-/run/devpulse-wg}
KEY=$KEYDIR/wg0.key
CONF=$KEYDIR/wg0.conf
TMPL=$SHARED/wg0.conf.tmpl
STATUS=$SHARED/status
PLACEHOLDER=__DEVPULSE_PRIVATE_KEY__

umask 077
mkdir -p "$KEYDIR" "$SHARED"
chmod 700 "$KEYDIR"
if [ ! -s "$KEY" ]; then
  wg genkey > "$KEY" || { echo "devpulse-wg: could not make a key" >&2; exit 1; }
  echo "devpulse-wg: made the platform key"
fi
umask 022
wg pubkey < "$KEY" > "$SHARED/public_key.tmp" && mv "$SHARED/public_key.tmp" "$SHARED/public_key"

# Only these settings may appear: no PostUp/PreUp hooks, no Table or SaveConfig
valid() {
  grep -vE '^[[:space:]]*(#.*)?$' "$1" | grep -vE '^\[(Interface|Peer)\]$' \
    | grep -vE '^(Address|PrivateKey|PublicKey|Endpoint|AllowedIPs|PersistentKeepalive) = [A-Za-z0-9.:/+=_, \[\]-]+$' | grep -q . && return 1
  grep -qxF "PrivateKey = $PLACEHOLDER" "$1"
}

last=""
error=""
while :; do
  if [ -f "$TMPL" ]; then
    sum=$(cksum < "$TMPL")
    if [ "$sum" != "$last" ]; then
      error=""
      if valid "$TMPL"; then
        tmp=$(mktemp "$KEYDIR/.wg0.XXXXXX")
        awk -v kf="$KEY" 'BEGIN { if ((getline k < kf) <= 0) exit 2 } { sub(/__DEVPULSE_PRIVATE_KEY__/, k); print }' "$TMPL" > "$tmp" && chmod 600 "$tmp" && mv "$tmp" "$CONF"
        if ip link show wg0 >/dev/null 2>&1; then
          s=$(mktemp) && wg-quick strip wg0 > "$s" && wg syncconf wg0 "$s"; rm -f "$s"
        else
          wg-quick up wg0 || error="wg-quick up failed"
        fi
        [ -z "$error" ] && echo "devpulse-wg: applied the config"
        last="$sum"
      else
        error="The config Dev Pulse wrote has settings the sidecar does not allow"
        echo "devpulse-wg: $error" >&2
        last="$sum"
      fi
    fi
  elif ip link show wg0 >/dev/null 2>&1; then
    wg-quick down wg0 && echo "devpulse-wg: removed from the network"
    last=""
  fi
  {
    if ip link show wg0 >/dev/null 2>&1; then echo "up=1"; else echo "up=0"; fi
    echo "handshake=$(wg show wg0 latest-handshakes 2>/dev/null | awk '{ if ($2 > m) m = $2 } END { print m + 0 }')"
    echo "error=$error"
    echo "at=$(date +%s)"
  } > "$STATUS.tmp" && mv "$STATUS.tmp" "$STATUS"
  sleep 5
done
