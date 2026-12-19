import { describe, expect, it } from '@jest/globals';
import {
  clashes, firewallModeFor, hubAddress, hubConfig, isSupportedOs, isWgKey, maskWgKeys, parseApplyResult, parseKv, parsePreflight, parseStatus, planHub, scriptError,
} from './wireguard-config';
import { parseCidr } from './ipv4';
import { WG_KEY_PLACEHOLDER, WG_MANAGED_MARKER } from '../constants/wireguard.constants';

const PUB = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
const OTHER = 'TrMvSoP4jYQlY6RIzBgbssQqY3vxI2Pi+y71lOWWXX0=';

const PREFLIGHT = [
  'os_id=ubuntu', 'os_like=debian', 'os_pretty=Ubuntu 24.04.1 LTS', 'root=1', 'wg_tools=0', 'kernel_wg=1', 'conf=none', 'key=0', 'up=0',
  'ufw=inactive', 'iptables=1', 'addr 127.0.0.1/8 lo', 'addr 148.51.20.7/24 eth0', 'addr 172.17.0.1/16 docker0', 'route 148.51.20.0/24', 'route 172.17.0.0/16',
].join('\n');

describe('wireguard-config', () => {
  it('recognises keys and hides key-shaped values except the allowed public keys', () => {
    expect(isWgKey(PUB)).toBe(true);
    expect(isWgKey(PUB.slice(1))).toBe(false);
    expect(isWgKey('xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dh=')).toBe(false); // last char not a valid 32-byte ending
    expect(maskWgKeys(`pub ${PUB} priv ${OTHER}`, [PUB])).toBe(`pub ${PUB} priv ••••(key hidden)`);
  });

  it('reads key=value lines, with an optional prefix', () => {
    expect(parseKv('a=1\nnot a pair\nb=x=y\nbad key=2\n')).toEqual({ a: '1', b: 'x=y' });
    expect(parseKv('noise\nDEVPULSE_WG public_key=abc\nDEVPULSE_WG listen_port=51820\n', 'DEVPULSE_WG')).toEqual({ public_key: 'abc', listen_port: '51820' });
  });

  it('parses the preflight and supports Ubuntu and Debian only', () => {
    const pre = parsePreflight(PREFLIGHT);
    expect(pre).toMatchObject({ osId: 'ubuntu', root: true, wgTools: false, kernelWg: true, conf: 'none', ufw: 'inactive', iptables: true });
    expect(pre.addrs).toContainEqual({ cidr: '172.17.0.1/16', dev: 'docker0' });
    expect(isSupportedOs('ubuntu', 'debian')).toBe(true);
    expect(isSupportedOs('linuxmint', 'ubuntu debian')).toBe(true);
    expect(isSupportedOs('rocky', 'rhel centos fedora')).toBe(false);
  });

  it('finds subnets on the server that clash with the network', () => {
    const pre = parsePreflight(PREFLIGHT);
    expect(clashes(parseCidr('10.8.0.0/24')!, pre)).toEqual([]);
    expect(clashes(parseCidr('172.17.5.0/24')!, pre)).toEqual(['172.17.0.0/16 on docker0', 'route 172.17.0.0/16']);
  });

  it('opens the port with ufw when it is active, else iptables, else nothing', () => {
    const pre = parsePreflight(PREFLIGHT);
    expect(firewallModeFor(pre)).toBe('iptables');
    expect(firewallModeFor({ ...pre, ufw: 'active' })).toBe('ufw');
    expect(firewallModeFor({ ...pre, iptables: false })).toBe('none');
  });

  it('plans the hub with exact steps, and blocks on every problem', () => {
    const pre = parsePreflight(PREFLIGHT);
    const plan = planHub({ pre, subnet: '10.8.0.0/24', listenPort: 51820, host: '148.51.20.7', reapply: false });
    expect(plan.ok).toBe(true);
    expect(plan.address).toBe('10.8.0.1');
    expect(plan.steps.join('\n')).toMatch(/Installs wireguard-tools/);
    expect(plan.steps.join('\n')).toMatch(/148\.51\.20\.7:51820/);
    expect(plan.steps.join('\n')).toMatch(/iptables rule/);

    const bad = planHub({
      pre: { ...pre, osId: 'rocky', osLike: 'rhel', osPretty: 'Rocky Linux 9', root: false, conf: 'foreign' },
      subnet: '172.17.0.0/24', listenPort: 51820, host: 'h', reapply: false,
    });
    expect(bad.ok).toBe(false);
    expect(bad.problems).toHaveLength(4);
    expect(bad.problems.join('\n')).toMatch(/Rocky Linux 9 is not supported/);
    expect(bad.problems.join('\n')).toMatch(/not root/);
    expect(bad.problems.join('\n')).toMatch(/not written by Dev Pulse/);
    expect(bad.problems.join('\n')).toMatch(/overlaps 172\.17\.0\.0\/16 on docker0/);
  });

  it('writes the hub config with the key placeholder, never a key', () => {
    const text = hubConfig({ address: hubAddress('10.8.0.0/24'), subnet: '10.8.0.0/24', listenPort: 51820, firewall: 'iptables' });
    expect(text.split('\n')[0]).toBe(WG_MANAGED_MARKER);
    expect(text).toContain('Address = 10.8.0.1/24');
    expect(text).toContain('ListenPort = 51820');
    expect(text).toContain(`PrivateKey = ${WG_KEY_PLACEHOLDER}`);
    expect(text).toContain('PostUp = iptables -C INPUT -p udp --dport 51820 -m comment --comment devpulse-wireguard -j ACCEPT 2>/dev/null || iptables -I INPUT');
    expect(text).not.toMatch(/[A-Za-z0-9+/]{43}=/);
    expect(hubConfig({ address: '10.8.0.1', subnet: '10.8.0.0/24', listenPort: 51820, firewall: 'ufw' })).not.toContain('PostUp');
  });

  it('routes between peers and NATs only the network when forwarding is on', () => {
    const text = hubConfig({ address: '10.8.0.1', subnet: '10.8.0.0/24', listenPort: 51820, firewall: 'ufw', forward: true });
    expect(text).toContain('PostUp = sysctl -q -w net.ipv4.ip_forward=1');
    expect(text).toContain('PostUp = iptables -C FORWARD -i wg0 -m comment --comment devpulse-wireguard -j ACCEPT 2>/dev/null || iptables -I FORWARD -i wg0');
    expect(text).toContain('PostUp = iptables -t nat -C POSTROUTING -s 10.8.0.0/24 ! -o wg0 -m comment --comment devpulse-wireguard -j MASQUERADE');
    expect(text).toContain('PostDown = iptables -t nat -D POSTROUTING -s 10.8.0.0/24 ! -o wg0');
    expect(text).not.toContain('--dport'); // ufw opens the port, not iptables
    expect(text).not.toMatch(/PostDown = sysctl/);
  });

  it('adds peers with safe comments and refuses invalid keys', () => {
    const text = hubConfig({
      address: '10.8.0.1', subnet: '10.8.0.0/24', listenPort: 51820, firewall: 'none',
      peers: [{ name: "Rakib's laptop\n[Interface]", publicKey: PUB, allowedIps: ['10.8.0.2/32'] }, { name: 'db', publicKey: OTHER, allowedIps: ['10.8.0.3/32'], keepalive: 25 }],
    });
    expect(text).toContain("[Peer]\n# Rakib's laptop [Interface]\nPublicKey = " + PUB + '\nAllowedIPs = 10.8.0.2/32');
    expect(text).toContain('PersistentKeepalive = 25');
    expect(text.match(/^\[Interface\]$/gm)).toHaveLength(1);
    expect(() => hubConfig({ address: '10.8.0.1', subnet: '10.8.0.0/24', listenPort: 1, firewall: 'none', peers: [{ name: 'x', publicKey: 'nope', allowedIps: [] }] })).toThrow(/invalid public key/);
  });

  it('reads the apply result and the status, and finds script errors', () => {
    expect(parseApplyResult(`Wrote it\nDEVPULSE_WG public_key=${PUB}\nDEVPULSE_WG listen_port=51820\n`)).toEqual({ publicKey: PUB, listenPort: 51820 });
    expect(() => parseApplyResult('DEVPULSE_WG public_key=oops\nDEVPULSE_WG listen_port=51820')).toThrow(/valid public key/);
    expect(parseStatus(`installed=1\nup=1\nenabled=enabled\npublic_key=${PUB}\nlisten_port=51820\naddress=10.8.0.1/24\n`))
      .toEqual({ installed: true, up: true, enabled: true, publicKey: PUB, listenPort: 51820, address: '10.8.0.1/24' });
    expect(parseStatus('installed=0\n')).toMatchObject({ installed: false, up: false, publicKey: null, listenPort: null });
    expect(scriptError('a\nDEVPULSE_ERROR Could not install wireguard-tools\n')).toBe('Could not install wireguard-tools');
    expect(scriptError('fine')).toBeNull();
  });
});
