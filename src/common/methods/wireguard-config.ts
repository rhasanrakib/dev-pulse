import { WG_KEY_PLACEHOLDER, WG_MANAGED_MARKER } from '../constants/wireguard.constants';
import { formatCidr, formatIpv4, hostAt, overlaps, parseCidr, type Ipv4Subnet } from './ipv4';
import type { WgApplyResult, WgFirewallMode, WgHubPlan, WgPeerLine, WgPreflight, WgStatus } from '../interfaces/wireguard.interface';

/** A WireGuard key: 32 bytes in base64, 44 characters ending in `=`. */
const KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/;
/** Anything shaped like a key inside longer text. */
const KEY_IN_TEXT = /[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=/g;

export function isWgKey(text: unknown): text is string {
  return typeof text === 'string' && KEY_RE.test(text);
}

/**
 * Hides every key-shaped value in text bound for a log or a page, except
 * the public keys in `allow`. Scripts never print a private key; this makes
 * sure a surprise never reaches storage either (ADR 0011).
 */
export function maskWgKeys(text: string, allow: string[] = []): string {
  return text.replace(KEY_IN_TEXT, (k) => (allow.includes(k) ? k : '••••(key hidden)'));
}

/** `key=value` lines into a map; later lines win. Lines without `=` are ignored. */
export function parseKv(output: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of output.split('\n')) {
    let line = raw.trim();
    if (prefix) {
      if (!line.startsWith(prefix)) continue;
      line = line.slice(prefix.length).trim();
    }
    const eq = line.indexOf('=');
    if (eq <= 0 || /\s/.test(line.slice(0, eq))) continue;
    out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

export function isSupportedOs(osId: string, osLike: string): boolean {
  return ` ${osId} ${osLike} `.split(/\s+/).some((w) => w === 'ubuntu' || w === 'debian');
}

export function parsePreflight(output: string): WgPreflight {
  const kv = parseKv(output);
  const addrs: WgPreflight['addrs'] = [];
  const routes: string[] = [];
  for (const line of output.split('\n')) {
    const a = /^addr (\S+) (\S+)$/.exec(line.trim());
    if (a) addrs.push({ cidr: a[1], dev: a[2] });
    const r = /^route (\S+)$/.exec(line.trim());
    if (r) routes.push(r[1]);
  }
  const conf = kv.conf === 'devpulse' || kv.conf === 'foreign' ? kv.conf : 'none';
  const ufw = kv.ufw === 'active' || kv.ufw === 'inactive' ? kv.ufw : 'absent';
  return {
    osId: kv.os_id || 'unknown',
    osLike: kv.os_like || '',
    osPretty: kv.os_pretty || 'unknown',
    root: kv.root === '1',
    wgTools: kv.wg_tools === '1',
    kernelWg: kv.kernel_wg === '1',
    conf,
    keyExists: kv.key === '1',
    up: kv.up === '1',
    ufw,
    iptables: kv.iptables === '1',
    addrs,
    routes,
  };
}

/** The subnets on the server that clash with `subnet` (ignoring wg0, which the scripts already leave out). */
export function clashes(subnet: Ipv4Subnet, pre: WgPreflight): string[] {
  const found = new Set<string>();
  for (const a of pre.addrs) {
    const s = parseCidr(a.cidr, false);
    if (s && a.dev !== 'lo' && overlaps(s, subnet)) found.add(`${formatCidr(s)} on ${a.dev}`);
  }
  for (const r of pre.routes) {
    const s = parseCidr(r.includes('/') ? r : `${r}/32`, false);
    if (s && overlaps(s, subnet)) found.add(`route ${formatCidr(s)}`);
  }
  return [...found];
}

/** How the UDP port gets opened: ufw when it is active, otherwise iptables rules in wg0's PostUp. */
export function firewallModeFor(pre: WgPreflight): WgFirewallMode {
  if (pre.ufw === 'active') return 'ufw';
  return pre.iptables ? 'iptables' : 'none';
}

/** The hub's address on the network: the subnet's first host, e.g. 10.8.0.1. */
export function hubAddress(subnetText: string): string {
  const s = parseCidr(subnetText)!;
  return formatIpv4(hostAt(s, 1)!);
}

/**
 * What enabling the hub on this server will do, for the preview (safety
 * rule 6). `problems` block the change; `steps` describe it exactly.
 */
export function planHub(input: { pre: WgPreflight; subnet: string; listenPort: number; host: string; reapply: boolean }): WgHubPlan {
  const { pre, subnet, listenPort, host } = input;
  const problems: string[] = [];
  if (!isSupportedOs(pre.osId, pre.osLike)) problems.push(`${pre.osPretty} is not supported yet. The private network runs on Ubuntu and Debian.`);
  if (!pre.root) problems.push('Dev Pulse is not root here. Connect as root, or turn on "Use sudo" for this server with passwordless sudo.');
  if (pre.conf === 'foreign') problems.push('/etc/wireguard/wg0.conf already exists and was not written by Dev Pulse. Move it away first; Dev Pulse never overwrites it.');
  if (!pre.kernelWg && !pre.wgTools) problems.push('This kernel has no WireGuard module (it is built in from Linux 5.6). Upgrade the kernel first.');
  const net = parseCidr(subnet)!;
  const clash = clashes(net, pre);
  if (clash.length) problems.push(`The network ${subnet} overlaps ${clash.join(', ')} on this server. Pick another subnet in the network settings.`);

  const firewall = firewallModeFor(pre);
  const address = hubAddress(subnet);
  const steps: string[] = [];
  steps.push(pre.wgTools ? 'wireguard-tools is already installed.' : 'Installs wireguard-tools with apt-get.');
  steps.push(pre.keyExists ? 'Keeps the server key already in /etc/wireguard/wg0.key.' : 'Creates the server key in /etc/wireguard/wg0.key. It never leaves the server; Dev Pulse stores only the public key.');
  steps.push(pre.conf === 'devpulse' ? 'Backs up /etc/wireguard/wg0.conf, then rewrites it.' : 'Writes /etc/wireguard/wg0.conf.');
  steps.push(`Gives this server the address ${address} on ${subnet} and listens on UDP ${listenPort}.`);
  if (firewall === 'ufw') steps.push(`Allows UDP ${listenPort} in ufw (rule "devpulse-wireguard"). Nothing else in ufw changes.`);
  else if (firewall === 'iptables') steps.push(`Accepts UDP ${listenPort} with an iptables rule added when wg0 starts and removed when it stops.`);
  else steps.push('No host firewall was found, so nothing is opened on the server itself.');
  const forward = pre.iptables;
  if (forward) steps.push(`Lets peers reach each other through this server, and lets full-tunnel devices reach the internet through it (IP forwarding, plus NAT for ${subnet} only).`);
  else steps.push('iptables is missing, so peers reach only this server, and full-tunnel devices are not possible.');
  steps.push(pre.up ? 'Applies the config to the running wg0 without restarting it.' : 'Starts wg-quick@wg0 and turns it on at boot.');
  steps.push(`Devices will connect to ${host}:${listenPort}. If your cloud provider has a firewall, allow UDP ${listenPort} there too.`);
  return { ok: problems.length === 0, problems, steps, firewall, forward, address, listenPort, subnet };
}

/**
 * What joining the network as a Server peer will do, for the preview. The
 * address is chosen when the change runs, so it is not part of the plan.
 */
export function planPeer(input: { pre: WgPreflight; subnet: string; hubName: string; hubEndpoint: string; listenPort: number }): WgHubPlan {
  const { pre, subnet } = input;
  const problems: string[] = [];
  if (!isSupportedOs(pre.osId, pre.osLike)) problems.push(`${pre.osPretty} is not supported yet. The private network runs on Ubuntu and Debian.`);
  if (!pre.root) problems.push('Dev Pulse is not root here. Connect as root, or turn on "Use sudo" for this server with passwordless sudo.');
  if (pre.conf === 'foreign') problems.push('/etc/wireguard/wg0.conf already exists and was not written by Dev Pulse. Move it away first; Dev Pulse never overwrites it.');
  if (!pre.kernelWg && !pre.wgTools) problems.push('This kernel has no WireGuard module (it is built in from Linux 5.6). Upgrade the kernel first.');
  const clash = clashes(parseCidr(subnet)!, pre);
  if (clash.length) problems.push(`The network ${subnet} overlaps ${clash.join(', ')} on this server.`);
  const steps: string[] = [];
  steps.push(pre.wgTools ? 'wireguard-tools is already installed.' : 'Installs wireguard-tools with apt-get.');
  steps.push(pre.keyExists ? 'Keeps the server key already in /etc/wireguard/wg0.key.' : 'Creates the server key in /etc/wireguard/wg0.key. It never leaves the server; Dev Pulse stores only the public key.');
  steps.push(pre.conf === 'devpulse' ? 'Backs up /etc/wireguard/wg0.conf, then rewrites it.' : 'Writes /etc/wireguard/wg0.conf.');
  steps.push(`Gives this server the next free address on ${subnet}.`);
  steps.push(`Connects out to the hub ${input.hubName} at ${input.hubEndpoint}:${input.listenPort} and keeps the tunnel alive every 25 seconds. No port is opened on this server.`);
  steps.push(`Adds this server to the hub, so devices and other servers reach it on its new address.`);
  steps.push(pre.up ? 'Applies the config to the running wg0 without restarting it.' : 'Starts wg-quick@wg0 and turns it on at boot.');
  return { ok: problems.length === 0, problems, steps, firewall: 'none', forward: false, address: '', listenPort: input.listenPort, subnet };
}

/** A peer name, safe inside a `#` comment line. */
function commentSafe(name: string): string {
  return name.replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7e\u00a0-\uffff]/g, '').slice(0, 80);
}

/**
 * The hub's wg0.conf, with the placeholder where the private key goes; the
 * server fills it in from its own key file (WG_APPLY_SCRIPT).
 */
export function hubConfig(input: {
  address: string;
  subnet: string;
  listenPort: number;
  firewall: WgFirewallMode;
  /** Route between peers and NAT full-tunnel traffic out (needs iptables). */
  forward?: boolean;
  peers?: WgPeerLine[];
}): string {
  const net = parseCidr(input.subnet)!;
  const port = input.listenPort;
  const lines = [WG_MANAGED_MARKER, '[Interface]', `Address = ${input.address}/${net.prefix}`, `ListenPort = ${port}`, `PrivateKey = ${WG_KEY_PLACEHOLDER}`, 'SaveConfig = false'];
  // Each rule is added once when wg0 starts and removed when it stops
  const rule = (table: string, spec: string) => {
    const t = table ? `-t ${table} ` : '';
    lines.push(`PostUp = iptables ${t}-C ${spec} 2>/dev/null || iptables ${t}-I ${spec}`);
    lines.push(`PostDown = iptables ${t}-D ${spec} 2>/dev/null || true`);
  };
  const tag = '-m comment --comment devpulse-wireguard';
  if (input.firewall === 'iptables') rule('', `INPUT -p udp --dport ${port} ${tag} -j ACCEPT`);
  if (input.forward) {
    // ip_forward stays on when wg0 stops: Docker needs it too
    lines.push('PostUp = sysctl -q -w net.ipv4.ip_forward=1');
    rule('', `FORWARD -i wg0 ${tag} -j ACCEPT`);
    rule('', `FORWARD -o wg0 -m conntrack --ctstate RELATED,ESTABLISHED ${tag} -j ACCEPT`);
    rule('nat', `POSTROUTING -s ${formatCidr(net)} ! -o wg0 ${tag} -j MASQUERADE`);
  }
  for (const p of input.peers ?? []) {
    if (!isWgKey(p.publicKey)) throw new Error(`Peer "${p.name}" has an invalid public key`);
    lines.push('', '[Peer]', `# ${commentSafe(p.name)}`, `PublicKey = ${p.publicKey}`, `AllowedIPs = ${p.allowedIps.join(', ')}`);
    if (p.keepalive) lines.push(`PersistentKeepalive = ${p.keepalive}`);
  }
  return lines.join('\n') + '\n';
}

/** The public key and port the apply script reports at the end. Throws when they are missing or malformed. */
export function parseApplyResult(output: string): WgApplyResult {
  const kv = parseKv(output, 'DEVPULSE_WG');
  if (!isWgKey(kv.public_key)) throw new Error('The server did not report a valid public key');
  const listenPort = Number(kv.listen_port);
  if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) throw new Error('The server did not report its listen port');
  return { publicKey: kv.public_key, listenPort };
}

export function parseStatus(output: string): WgStatus {
  const kv = parseKv(output);
  const port = Number(kv.listen_port);
  return {
    installed: kv.installed === '1',
    up: kv.up === '1',
    enabled: kv.enabled === 'enabled',
    publicKey: isWgKey(kv.public_key) ? kv.public_key : null,
    listenPort: Number.isInteger(port) && port > 0 ? port : null,
    address: kv.address ? kv.address : null,
  };
}

/** The first `DEVPULSE_ERROR` message in script output, if any. */
export function scriptError(output: string): string | null {
  const m = /^DEVPULSE_ERROR (.+)$/m.exec(output);
  return m ? m[1].trim() : null;
}
