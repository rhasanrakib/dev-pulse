import { formatIpv4, hostAt, parseCidr, parseIpv4, size } from './ipv4';
import { isWgKey } from './wireguard-config';
import type { WgClientConfigInput, WgPeerStat } from '../interfaces/wireguard.interface';
import { WG_DNS_FULL_TUNNEL, WG_IP_COOLDOWN_MS, WG_KEEPALIVE, WG_KEY_PLACEHOLDER, WG_MANAGED_MARKER } from '../constants/wireguard.constants';

/** A peer as the allocator sees it: its address, and when it was removed if it was. */
export interface AllocatedIp {
  wgIp: string;
  revokedAt?: Date | null;
}

/**
 * The next free address for a peer. The hub has the first address; an
 * address removed less than 24 hours ago is not handed out again, so a
 * stale config on a lost device can't reach whoever gets it next. Returns
 * null when the subnet is full.
 */
export function allocatePeerIp(subnet: string, taken: AllocatedIp[], now = new Date()): string | null {
  const net = parseCidr(subnet);
  if (!net) throw new Error(`Invalid subnet ${subnet}`);
  const blocked = new Set<number>();
  for (const p of taken) {
    const ip = parseIpv4(p.wgIp);
    if (ip === null) continue;
    if (!p.revokedAt || now.getTime() - new Date(p.revokedAt).getTime() < WG_IP_COOLDOWN_MS) blocked.add(ip);
  }
  // 1 is the hub
  for (let n = 2; n < size(net) - 1; n++) {
    const ip = hostAt(net, n)!;
    if (!blocked.has(ip)) return formatIpv4(ip);
  }
  return null;
}

/**
 * A device's wg-quick config without its private key: the browser that made
 * the key puts it in. Split tunnel sends only the network through WireGuard;
 * full tunnel sends everything, so it also sets DNS.
 */
export function clientConfigTemplate(input: WgClientConfigInput): string {
  if (!isWgKey(input.hubPublicKey)) throw new Error('The hub has no public key yet');
  const prefixless = input.address.split('/')[0];
  const lines = ['[Interface]', 'PrivateKey = __PRIVATE_KEY__', `Address = ${prefixless}/32`];
  if (input.tunnel === 'full') lines.push(`DNS = ${WG_DNS_FULL_TUNNEL.join(', ')}`);
  lines.push(
    '',
    '[Peer]',
    `PublicKey = ${input.hubPublicKey}`,
    `Endpoint = ${endpointOf(input.endpoint, input.listenPort)}`,
    `AllowedIPs = ${input.tunnel === 'full' ? '0.0.0.0/0' : input.subnet}`,
    `PersistentKeepalive = ${WG_KEEPALIVE}`,
  );
  return lines.join('\n') + '\n';
}

/**
 * Peer lines from WG_DUMP_SCRIPT: `<public key> <endpoint> <allowed ips>
 * <latest handshake> <rx> <tx>`. The script drops the interface line and
 * the preshared key on the server, so neither ever reaches Dev Pulse.
 */
export function parsePeerDump(output: string): WgPeerStat[] {
  const out: WgPeerStat[] = [];
  for (const line of output.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 6 || !isWgKey(f[0])) continue;
    const hs = Number(f[3]);
    out.push({
      publicKey: f[0],
      endpoint: f[1] === '(none)' ? null : f[1],
      latestHandshake: Number.isFinite(hs) && hs > 0 ? new Date(hs * 1000) : null,
      rxBytes: Number(f[4]) || 0,
      txBytes: Number(f[5]) || 0,
    });
  }
  return out;
}

/** A peer name: printable, trimmed, at most 64 characters. */
export function peerNameError(name: string): string | null {
  const n = name.trim();
  if (!n) return 'Give it a name, e.g. "Office laptop"';
  if (n.length > 64) return 'At most 64 characters';
  if (/[\x00-\x1f\x7f]/.test(n)) return 'Use letters, numbers, spaces and punctuation only';
  return null;
}

/** host:port, with brackets around an IPv6 host. */
function endpointOf(host: string, port: number): string {
  return `${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
}

/**
 * wg0.conf for a Server or for Dev Pulse's sidecar joining the network. It
 * connects out to the hub (no port is opened) and routes only the subnet.
 * `managed` adds the Dev Pulse marker and SaveConfig for a Server's
 * wg-quick; the sidecar accepts only plain settings, so it gets neither.
 */
export function peerConfigTemplate(input: { address: string; subnet: string; hubPublicKey: string; endpoint: string; listenPort: number; managed: boolean }): string {
  if (!isWgKey(input.hubPublicKey)) throw new Error('The hub has no public key yet');
  const lines = input.managed ? [WG_MANAGED_MARKER] : ['# Dev Pulse platform peer'];
  lines.push('[Interface]', `Address = ${input.address}/32`, `PrivateKey = ${WG_KEY_PLACEHOLDER}`);
  if (input.managed) lines.push('SaveConfig = false');
  lines.push(
    '',
    '[Peer]',
    `PublicKey = ${input.hubPublicKey}`,
    `Endpoint = ${endpointOf(input.endpoint, input.listenPort)}`,
    `AllowedIPs = ${input.subnet}`,
    `PersistentKeepalive = ${WG_KEEPALIVE}`,
  );
  return lines.join('\n') + '\n';
}

/** key=value lines of the sidecar's status file. */
export function parseSidecarStatus(text: string): { up: boolean; handshake: Date | null; error: string | null; at: Date | null } {
  const kv: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const hs = Number(kv.handshake);
  const at = Number(kv.at);
  return {
    up: kv.up === '1',
    handshake: Number.isFinite(hs) && hs > 0 ? new Date(hs * 1000) : null,
    error: kv.error ? kv.error : null,
    at: Number.isFinite(at) && at > 0 ? new Date(at * 1000) : null,
  };
}
