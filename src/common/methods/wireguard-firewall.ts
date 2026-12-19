import type { WgExposure, WgFwPlan, WgFwPort, WgFwScan, WgFwWanted } from '../interfaces/wireguard.interface';

/** `addr:port` from ss, e.g. `0.0.0.0:22`, `[::]:22`, `*:22`, `127.0.0.53%lo:53`. */
function splitAddr(text: string): { addr: string; port: number } | null {
  const i = text.lastIndexOf(':');
  if (i < 0) return null;
  const port = Number(text.slice(i + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { addr: text.slice(0, i).replace(/^\[|\]$/g, '').replace(/%.*$/, ''), port };
}

const isLoopback = (addr: string) => addr.startsWith('127.') || addr === '::1';

/** What WG_FW_SCAN_SCRIPT found: listening ports, published container ports, and tools. */
export function parseFirewallScan(output: string): WgFwScan {
  const ports = new Map<string, WgFwPort>();
  const tools: Record<string, boolean> = {};
  let section = '';
  const add = (proto: 'tcp' | 'udp', port: number, addr: string, container: string | null) => {
    const key = `${proto}/${port}`;
    const p = ports.get(key) ?? { proto, port, binds: [], containers: [], kind: 'host' as const };
    if (!p.binds.includes(addr)) p.binds.push(addr);
    if (container) {
      p.kind = 'docker';
      if (!p.containers.includes(container)) p.containers.push(container);
    }
    ports.set(key, p);
  };
  for (const raw of output.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('== ')) {
      section = line.slice(3);
      continue;
    }
    if (!line) continue;
    if (section === 'ss') {
      const f = line.split(/\s+/);
      const proto = f[0] === 'tcp' ? 'tcp' : f[0] === 'udp' ? 'udp' : null;
      const local = f[4] ? splitAddr(f[4]) : null;
      if (proto && local) add(proto, local.port, local.addr, null);
    } else if (section === 'docker') {
      const m = /^(\S+)\s*(.*)$/.exec(line);
      if (!m) continue;
      for (const part of m[2].split(',')) {
        const pm = /^\s*(.+):(\d+)->\d+(?:-\d+)?\/(tcp|udp)\s*$/.exec(part);
        if (pm) add(pm[3] as 'tcp' | 'udp', Number(pm[2]), pm[1].replace(/^\[|\]$/g, ''), m[1]);
      }
    } else if (section === 'tools') {
      const tm = /^tool (\S+)=(\d)$/.exec(line);
      if (tm) tools[tm[1]] = tm[2] === '1';
    }
  }
  const list = [...ports.values()].sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto));
  return {
    ports: list,
    tools: {
      iptables: !!tools.iptables && !!tools['iptables-save'] && !!tools['iptables-restore'],
      systemdRun: !!tools['systemd-run'],
      dockerUser: !!tools.docker_user,
    },
  };
}

/** Bound only to loopback: already reachable only from the server itself. */
export function onlyLoopback(p: WgFwPort): boolean {
  return p.binds.length > 0 && p.binds.every(isLoopback);
}

/**
 * The rules for our own chains. They only ever drop: anything not dropped
 * goes on to the server's own rules (ufw included). Connections already
 * open are never cut, and the WireGuard port and the SSH port are never
 * touched, except SSH when `sshLockdown` limits it to wg0 (safety rules 2, 3).
 */
export function firewallRules(input: { wanted: WgFwWanted[]; ports: WgFwPort[]; wgPort: number; sshPort: number; sshLockdown: boolean }): string[] {
  const tag = '-m comment --comment devpulse';
  const host = [`-A DEVPULSE-INPUT -m conntrack --ctstate ESTABLISHED,RELATED ${tag} -j RETURN`];
  const docker = [
    `-A DEVPULSE-DOCKER -m conntrack --ctstate ESTABLISHED,RELATED ${tag} -j RETURN`,
    `-A DEVPULSE-DOCKER -i docker0 ${tag} -j RETURN`,
    `-A DEVPULSE-DOCKER -i br-+ ${tag} -j RETURN`,
  ];
  for (const w of [...input.wanted].sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto))) {
    if (w.exposure === 'public') continue;
    if (protectedPort(w, input.wgPort, input.sshPort)) throw new Error(`${w.proto.toUpperCase()} ${w.port} is how WireGuard or Dev Pulse reaches this server; it can't be closed`);
    const p = input.ports.find((x) => x.proto === w.proto && x.port === w.port);
    if (p?.kind === 'docker') {
      docker.push(w.exposure === 'private'
        ? `-A DEVPULSE-DOCKER -p ${w.proto} -m conntrack --ctorigdstport ${w.port} ! -i wg0 ${tag} -j DROP`
        : `-A DEVPULSE-DOCKER -p ${w.proto} -m conntrack --ctorigdstport ${w.port} ${tag} -j DROP`);
    } else {
      host.push(`-A DEVPULSE-INPUT -p ${w.proto} --dport ${w.port} ! -i ${w.exposure === 'private' ? 'wg0' : 'lo'} ${tag} -j DROP`);
    }
  }
  if (input.sshLockdown) host.push(`-A DEVPULSE-INPUT -p tcp --dport ${input.sshPort} ! -i wg0 ${tag} -j DROP`);
  return [...host, ...docker];
}

/** The WireGuard port and the port Dev Pulse uses for SSH. */
export function protectedPort(p: { proto: string; port: number }, wgPort: number, sshPort: number): boolean {
  return (p.proto === 'udp' && p.port === wgPort) || (p.proto === 'tcp' && p.port === sshPort);
}

const label: Record<WgExposure, string> = { public: 'public', private: 'private network only', localhost: 'this server only' };

/**
 * The preview of a firewall change (safety rule 6): one plain line per port
 * that changes, saying exactly where it stops or starts being reachable.
 */
export function planFirewall(input: {
  scan: WgFwScan;
  current: WgFwWanted[];
  wanted: WgFwWanted[];
  host: string;
  wgIp: string;
  wgPort: number;
  sshPort: number;
  sshLockdown: { current: boolean; wanted: boolean; blockedBecause: string | null };
}): WgFwPlan {
  const problems: string[] = [];
  if (!input.scan.tools.iptables) problems.push('iptables, iptables-save and iptables-restore are needed on the server.');
  if (!input.scan.tools.systemdRun) problems.push('systemd-run is needed for the automatic undo, so nothing is changed without it.');
  const steps: string[] = [];
  const exposureOf = (list: WgFwWanted[], p: { proto: string; port: number }) => list.find((w) => w.proto === p.proto && w.port === p.port)?.exposure ?? 'public';
  for (const w of input.wanted) {
    const before = exposureOf(input.current, w);
    if (before === w.exposure) continue;
    if (protectedPort(w, input.wgPort, input.sshPort)) {
      problems.push(`${w.proto.toUpperCase()} ${w.port} is how WireGuard or Dev Pulse reaches this server; it can't be closed.`);
      continue;
    }
    const p = input.scan.ports.find((x) => x.proto === w.proto && x.port === w.port);
    const what = `${w.proto === 'udp' ? 'UDP port' : 'Port'} ${w.port}${p?.containers.length ? ` (${p.containers.join(', ')})` : ''}`;
    if (w.exposure === 'private') steps.push(`${what} will no longer be reachable at ${input.host}:${w.port}. It stays reachable at ${input.wgIp}:${w.port} on the private network.`);
    else if (w.exposure === 'localhost') steps.push(`${what} will no longer be reachable from outside this server: not at ${input.host}:${w.port}, not on the private network.`);
    else steps.push(`${what} will be reachable again at ${input.host}:${w.port} (was ${label[before]}).`);
  }
  const l = input.sshLockdown;
  if (l.wanted && !l.current) {
    if (l.blockedBecause) problems.push(l.blockedBecause);
    else steps.push(`SSH (port ${input.sshPort}) will no longer be reachable at ${input.host}:${input.sshPort}. Only devices and Dev Pulse on the private network can sign in, at ${input.wgIp}:${input.sshPort}.`);
  } else if (!l.wanted && l.current) {
    steps.push(`SSH (port ${input.sshPort}) will be reachable again at ${input.host}:${input.sshPort}.`);
  }
  if (steps.length === 0 && problems.length === 0) problems.push('Nothing changes.');
  return { ok: problems.length === 0, problems, steps };
}
