/** The private network (WireGuard). See ADR 0011. */

export const WG_DEFAULT_SUBNET = '10.8.0.0/24';
export const WG_DEFAULT_PORT = 51820;
export const WG_DEFAULT_NETWORK_NAME = 'Private network';
export const WG_INTERFACE = 'wg0';
/** Stands in for the server's private key in the config Dev Pulse sends; the server fills it in from its key file. */
export const WG_KEY_PLACEHOLDER = '__DEVPULSE_PRIVATE_KEY__';
/** First line of every wg0.conf Dev Pulse writes. A wg0.conf without it is never touched. */
export const WG_MANAGED_MARKER = '# Managed by Dev Pulse. Changes made here are overwritten.';
export const WG_HUB_STATUSES = ['enabling', 'up', 'down', 'error'] as const;
export const WG_FIREWALL_MODES = ['ufw', 'iptables', 'none'] as const;

/**
 * Reads what the enable step needs to know. Read-only; prints key=value
 * lines and `addr`/`route` lines for the subnet overlap check. Never prints
 * a private key.
 */
export const WG_PREFLIGHT_SCRIPT = String.raw`
ID=unknown; ID_LIKE=; PRETTY_NAME=unknown
. /etc/os-release 2>/dev/null
echo "os_id=$ID"
echo "os_like=$ID_LIKE"
echo "os_pretty=$PRETTY_NAME"
if [ "$(id -u)" = 0 ]; then echo root=1; else echo root=0; fi
if command -v wg >/dev/null 2>&1; then echo wg_tools=1; else echo wg_tools=0; fi
if [ -d /sys/module/wireguard ] || modprobe -n wireguard >/dev/null 2>&1; then echo kernel_wg=1; else echo kernel_wg=0; fi
conf=/etc/wireguard/wg0.conf
if [ ! -f "$conf" ]; then echo conf=none
elif grep -qxF '# Managed by Dev Pulse. Changes made here are overwritten.' "$conf"; then echo conf=devpulse
else echo conf=foreign; fi
if [ -s /etc/wireguard/wg0.key ]; then echo key=1; else echo key=0; fi
if ip link show wg0 >/dev/null 2>&1; then echo up=1; else echo up=0; fi
if command -v ufw >/dev/null 2>&1; then
  if ufw status 2>/dev/null | grep -qi '^Status: active'; then echo ufw=active; else echo ufw=inactive; fi
else echo ufw=absent; fi
if command -v iptables >/dev/null 2>&1; then echo iptables=1; else echo iptables=0; fi
ip -o -4 addr show 2>/dev/null | awk '$2 != "wg0" { print "addr " $4 " " $2 }'
ip -4 route show 2>/dev/null | awk '$1 != "default" && $0 !~ / dev wg0( |$)/ { print "route " $1 }'
`;

/**
 * Turns the server into the network's hub. Safe to run again: it installs
 * only what is missing, never replaces an existing key, backs up wg0.conf
 * before changing it, and applies a changed config without restarting wg0.
 * Args: $1 listen port, $2 firewall mode (ufw|iptables|none).
 * Stdin: the config, with the placeholder where the private key goes.
 */
export const WG_APPLY_SCRIPT = String.raw`
port="$1"; fw="$2"
fail() { echo "DEVPULSE_ERROR $1"; exit "$2"; }
[ "$(id -u)" = 0 ] || fail "Dev Pulse needs root here: connect as root or turn on sudo for this server" 90
ID=; ID_LIKE=; PRETTY_NAME="This OS"
. /etc/os-release 2>/dev/null
case " $ID $ID_LIKE " in
  *" ubuntu "*|*" debian "*) ;;
  *) fail "$PRETTY_NAME is not supported yet: Ubuntu and Debian only" 95 ;;
esac
if command -v wg >/dev/null 2>&1; then
  echo "wireguard-tools is already installed"
else
  echo "$ apt-get install wireguard-tools"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq && apt-get install -y -qq wireguard-tools || fail "Could not install wireguard-tools" 96
fi
d=/etc/wireguard; conf="$d/wg0.conf"; keyf="$d/wg0.key"; bdir=/var/backups/devpulse-wireguard
umask 077
mkdir -p "$d" && chmod 700 "$d" || fail "Could not create $d" 90
if [ -f "$conf" ] && ! grep -qxF '# Managed by Dev Pulse. Changes made here are overwritten.' "$conf"; then
  fail "$conf was not written by Dev Pulse, so it is left alone. Move it away to let Dev Pulse manage wg0." 97
fi
if [ -s "$keyf" ]; then
  echo "Keeping the existing server key"
else
  wg genkey > "$keyf" || fail "Could not create the server key" 90
  echo "Created the server key; it never leaves this server"
fi
chmod 600 "$keyf"
pub=$(wg pubkey < "$keyf") || fail "Could not read the server's public key" 90
tmp=$(mktemp "$d/.wg0.XXXXXX") || fail "mktemp failed" 90
cat > "$tmp.in" || fail "Could not read the new config" 90
grep -qF '__DEVPULSE_PRIVATE_KEY__' "$tmp.in" || { rm -f "$tmp" "$tmp.in"; fail "The config has no key placeholder" 90; }
awk -v kf="$keyf" 'BEGIN { if ((getline k < kf) <= 0) exit 2 } { sub(/__DEVPULSE_PRIVATE_KEY__/, k); print }' "$tmp.in" > "$tmp" || { rm -f "$tmp" "$tmp.in"; fail "Could not fill in the key" 90; }
rm -f "$tmp.in"
changed=1
if [ -f "$conf" ] && cmp -s "$tmp" "$conf"; then
  changed=0; rm -f "$tmp"; echo "$conf is already up to date"
else
  if [ -f "$conf" ]; then
    mkdir -p "$bdir" && chmod 700 "$bdir"
    bak="$bdir/wg0.conf.$(date +%Y%m%d-%H%M%S)"
    cp -p "$conf" "$bak" || { rm -f "$tmp"; fail "Could not back up $conf" 90; }
    echo "Backed up $conf to $bak"
  fi
  chmod 600 "$tmp" && mv "$tmp" "$conf" || fail "Could not write $conf" 90
  echo "Wrote $conf"
fi
if [ "$fw" = ufw ]; then
  ufw allow "$port/udp" comment devpulse-wireguard >/dev/null || fail "Could not open UDP $port in ufw" 99
  echo "ufw allows UDP $port"
fi
systemctl enable wg-quick@wg0 >/dev/null 2>&1 || fail "Could not enable wg-quick@wg0" 98
if ip link show wg0 >/dev/null 2>&1; then
  if [ "$changed" = 1 ]; then
    s=$(mktemp) || fail "mktemp failed" 90
    if wg-quick strip wg0 > "$s" && wg syncconf wg0 "$s"; then rm -f "$s"; echo "Applied the new config live (wg syncconf)"
    else rm -f "$s"; fail "wg syncconf failed; the previous config is still running" 98; fi
  else
    echo "wg0 is up"
  fi
else
  echo "$ systemctl start wg-quick@wg0"
  systemctl start wg-quick@wg0 || { journalctl -u wg-quick@wg0 -n 20 --no-pager 2>/dev/null; fail "wg-quick@wg0 did not start" 98; }
fi
echo "DEVPULSE_WG public_key=$pub"
echo "DEVPULSE_WG listen_port=$(wg show wg0 listen-port 2>/dev/null)"
`;

/** The hub's state, read-only. Prints key=value lines; never a private key. */
export const WG_STATUS_SCRIPT = String.raw`
if ! command -v wg >/dev/null 2>&1; then echo installed=0; exit 0; fi
echo installed=1
if ip link show wg0 >/dev/null 2>&1; then echo up=1; else echo up=0; fi
echo "enabled=$(systemctl is-enabled wg-quick@wg0 2>/dev/null || true)"
echo "public_key=$(wg show wg0 public-key 2>/dev/null || { [ -s /etc/wireguard/wg0.key ] && wg pubkey < /etc/wireguard/wg0.key; })"
echo "listen_port=$(wg show wg0 listen-port 2>/dev/null)"
echo "address=$(ip -o -4 addr show dev wg0 2>/dev/null | awk '{ print $4; exit }')"
`;

// ---- Peers (Phase 2) ----

export const WG_PEER_KINDS = ['device', 'server', 'platform'] as const;
export const WG_TUNNELS = ['split', 'full'] as const;
/** An address removed less than this long ago is not given to another peer. */
export const WG_IP_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const WG_KEEPALIVE = 25;
export const WG_DNS_FULL_TUNNEL = ['1.1.1.1', '1.0.0.1'];
/** A peer counts as online when its last handshake is this recent. */
export const WG_ONLINE_MS = 3 * 60 * 1000;
/** How long peer stats read from the hub are reused, so many open pages don't each hit SSH. */
export const WG_STATS_CACHE_SECONDS = 20;

/**
 * Peer stats from the hub, read-only. Drops the interface line (it holds the
 * private key) and the preshared key column on the server, so neither is
 * ever sent: prints `<public key> <endpoint> <allowed ips> <handshake> <rx> <tx>`.
 */
export const WG_DUMP_SCRIPT = String.raw`
wg show wg0 dump 2>/dev/null | awk 'NR > 1 { print $1, $3, $4, $5, $6, $7 }'
`;

// ---- Servers and Dev Pulse on the network (Phase 3) ----

/** Dev Pulse counts as connected when the sidecar's last handshake is this recent. */
export const WG_PLATFORM_FRESH_MS = 3 * 60 * 1000;

/**
 * Takes a Server off the network: stops wg0, turns it off at boot, and moves
 * Dev Pulse's wg0.conf to the backups. The key file stays. Refuses a wg0.conf
 * Dev Pulse did not write.
 */
export const WG_LEAVE_SCRIPT = String.raw`
conf=/etc/wireguard/wg0.conf; bdir=/var/backups/devpulse-wireguard
[ "$(id -u)" = 0 ] || { echo "DEVPULSE_ERROR Dev Pulse needs root here"; exit 90; }
if [ -f "$conf" ] && ! grep -qxF '# Managed by Dev Pulse. Changes made here are overwritten.' "$conf"; then
  echo "DEVPULSE_ERROR $conf was not written by Dev Pulse, so it is left alone"; exit 97
fi
systemctl disable --now wg-quick@wg0 >/dev/null 2>&1 || true
ip link show wg0 >/dev/null 2>&1 && ip link delete wg0
if [ -f "$conf" ]; then
  mkdir -p "$bdir" && chmod 700 "$bdir"
  mv "$conf" "$bdir/wg0.conf.$(date +%Y%m%d-%H%M%S).removed" && echo "Moved $conf to $bdir"
fi
echo "wg0 is stopped and off at boot"
`;

// ---- Firewall (Phase 4, ADR 0013) ----

export const WG_EXPOSURES = ['public', 'private', 'localhost'] as const;
/** Seconds until the server undoes a firewall change by itself unless Dev Pulse confirms it. */
export const WG_FW_REVERT_SECONDS = 120;
/** A device counts for "SSH only via the private network" when it had a handshake this recently. */
export const WG_LOCKDOWN_DEVICE_MS = 5 * 60 * 1000;

/** Lists what listens on the server, read-only. */
export const WG_FW_SCAN_SCRIPT = String.raw`
echo "== ss"
ss -H -tuln 2>/dev/null
echo "== docker"
docker ps --format '{{.Names}}	{{.Ports}}' 2>/dev/null
echo "== tools"
for t in iptables iptables-save iptables-restore systemd-run; do
  if command -v "$t" >/dev/null 2>&1; then echo "tool $t=1"; else echo "tool $t=0"; fi
done
if iptables -L DOCKER-USER -n >/dev/null 2>&1; then echo "tool docker_user=1"; else echo "tool docker_user=0"; fi
`;

/**
 * Applies firewall rules with an automatic undo (safety rule 1): backs up
 * the current rules, schedules their restore in $2 seconds with
 * systemd-run, then loads our chains. Dev Pulse confirms with
 * WG_FW_CONFIRM_SCRIPT after a new connection works; otherwise the restore
 * runs. Only rules in our own chains are accepted.
 * Args: $1 token, $2 seconds. Stdin: rule lines (`-A DEVPULSE-INPUT ...`).
 */
export const WG_FW_APPLY_SCRIPT = String.raw`
set -u
token="$1"; secs="$2"
fail() { echo "DEVPULSE_ERROR $1"; exit "$2"; }
[ "$(id -u)" = 0 ] || fail "Dev Pulse needs root here" 90
for t in iptables iptables-save iptables-restore systemd-run; do command -v "$t" >/dev/null 2>&1 || fail "$t is missing" 93; done
case "$token" in *[!a-f0-9]*|"") fail "bad token" 94 ;; esac
rules=$(mktemp) || fail "mktemp failed" 90
cat > "$rules"
if grep -vE '^-A DEVPULSE-(INPUT|DOCKER) [-A-Za-z0-9 ,!+/._]+$' "$rules" | grep -q .; then rm -f "$rules"; fail "Refused: a rule is outside Dev Pulse's chains" 94; fi
bdir=/var/backups/devpulse-wireguard; mkdir -p "$bdir" && chmod 700 "$bdir"
bak="$bdir/iptables.$(date +%Y%m%d-%H%M%S).rules"
iptables-save > "$bak" || fail "Could not back up the current rules" 90
echo "Backed up the current rules to $bak"
mkdir -p /etc/devpulse && chmod 700 /etc/devpulse
systemd-run --unit="devpulse-fw-revert-$token" --on-active="$secs" /bin/sh -c "iptables-restore < '$bak'; rm -f /etc/devpulse/firewall.rules.pending" >/dev/null 2>&1 \
  || fail "Could not schedule the automatic undo, so nothing was changed" 93
echo "The change undoes itself in $secs seconds unless Dev Pulse can still connect"
iptables -N DEVPULSE-INPUT 2>/dev/null; iptables -F DEVPULSE-INPUT
iptables -C INPUT -j DEVPULSE-INPUT 2>/dev/null || iptables -I INPUT 1 -j DEVPULSE-INPUT
docker_user=0
if iptables -L DOCKER-USER -n >/dev/null 2>&1; then
  docker_user=1
  iptables -N DEVPULSE-DOCKER 2>/dev/null; iptables -F DEVPULSE-DOCKER
  iptables -C DOCKER-USER -j DEVPULSE-DOCKER 2>/dev/null || iptables -I DOCKER-USER 1 -j DEVPULSE-DOCKER
fi
while IFS= read -r line; do
  [ -n "$line" ] || continue
  case "$line" in "-A DEVPULSE-DOCKER"*) [ "$docker_user" = 1 ] || continue ;; esac
  # shellcheck disable=SC2086
  iptables $line || { iptables-restore < "$bak"; systemctl stop "devpulse-fw-revert-$token.timer" 2>/dev/null; rm -f "$rules"; fail "A rule failed, so the previous rules were restored: $line" 94; }
done < "$rules"
mv "$rules" /etc/devpulse/firewall.rules.pending
echo "DEVPULSE_FW applied=1"
`;

/**
 * Keeps a firewall change after Dev Pulse connected again: cancels the undo,
 * and makes the rules survive a reboot (a unit that loads them after Docker
 * and wg0, and Docker starting after wg0). Arg: $1 token.
 */
export const WG_FW_CONFIRM_SCRIPT = String.raw`
set -u
token="$1"
fail() { echo "DEVPULSE_ERROR $1"; exit "$2"; }
case "$token" in *[!a-f0-9]*|"") fail "bad token" 94 ;; esac
[ -f /etc/devpulse/firewall.rules.pending ] || fail "The change was already undone" 95
systemctl stop "devpulse-fw-revert-$token.timer" || fail "Could not cancel the automatic undo" 95
if systemctl is-active --quiet "devpulse-fw-revert-$token.timer"; then fail "The automatic undo is still scheduled" 95; fi
mv /etc/devpulse/firewall.rules.pending /etc/devpulse/firewall.rules
cat > /etc/devpulse/firewall-load.sh <<'LOAD'
#!/bin/sh
iptables -N DEVPULSE-INPUT 2>/dev/null; iptables -F DEVPULSE-INPUT
iptables -C INPUT -j DEVPULSE-INPUT 2>/dev/null || iptables -I INPUT 1 -j DEVPULSE-INPUT
if iptables -L DOCKER-USER -n >/dev/null 2>&1; then
  iptables -N DEVPULSE-DOCKER 2>/dev/null; iptables -F DEVPULSE-DOCKER
  iptables -C DOCKER-USER -j DEVPULSE-DOCKER 2>/dev/null || iptables -I DOCKER-USER 1 -j DEVPULSE-DOCKER
fi
while IFS= read -r line; do
  [ -n "$line" ] || continue
  case "$line" in "-A DEVPULSE-DOCKER"*) iptables -L DEVPULSE-DOCKER -n >/dev/null 2>&1 || continue ;; esac
  iptables $line
done < /etc/devpulse/firewall.rules
exit 0
LOAD
chmod 700 /etc/devpulse/firewall-load.sh
cat > /etc/systemd/system/devpulse-firewall.service <<'UNIT'
[Unit]
Description=Dev Pulse firewall rules
After=network-online.target docker.service wg-quick@wg0.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/etc/devpulse/firewall-load.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
UNIT
if [ -d /etc/systemd/system ] && systemctl list-unit-files docker.service >/dev/null 2>&1; then
  mkdir -p /etc/systemd/system/docker.service.d
  printf '[Unit]\nAfter=wg-quick@wg0.service\nWants=wg-quick@wg0.service\n' > /etc/systemd/system/docker.service.d/devpulse-wg.conf
fi
systemctl daemon-reload
systemctl enable devpulse-firewall.service >/dev/null 2>&1 || fail "Could not turn on the rules at boot" 95
echo "DEVPULSE_FW confirmed=1"
`;

/** Runs the scheduled undo now. Arg: $1 token. */
export const WG_FW_REVERT_NOW_SCRIPT = String.raw`
token="$1"
case "$token" in *[!a-f0-9]*|"") exit 94 ;; esac
systemctl start "devpulse-fw-revert-$token.service" && echo "DEVPULSE_FW reverted=1"
`;
