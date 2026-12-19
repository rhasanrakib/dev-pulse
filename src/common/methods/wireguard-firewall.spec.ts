import { firewallRules, onlyLoopback, parseFirewallScan, planFirewall } from './wireguard-firewall';

const SCAN = [
  '== ss',
  'tcp   LISTEN 0 4096 0.0.0.0:22 0.0.0.0:*',
  'tcp   LISTEN 0 4096 [::]:22 [::]:*',
  'tcp   LISTEN 0 511 127.0.0.1:6379 0.0.0.0:*',
  'udp   UNCONN 0 0 0.0.0.0:51820 0.0.0.0:*',
  'udp   UNCONN 0 0 127.0.0.53%lo:53 0.0.0.0:*',
  'tcp   LISTEN 0 4096 *:9100 *:*',
  '== docker',
  'school-api-app-1\t0.0.0.0:6100->3000/tcp, [::]:6100->3000/tcp',
  'db-1\t127.0.0.1:5432->5432/tcp',
  'worker-1\t',
  '== tools',
  'tool iptables=1', 'tool iptables-save=1', 'tool iptables-restore=1', 'tool systemd-run=1', 'tool docker_user=1',
].join('\n');

describe('parseFirewallScan', () => {
  it('merges ss and docker ports and reads the tools', () => {
    const scan = parseFirewallScan(SCAN);
    expect(scan.tools).toEqual({ iptables: true, systemdRun: true, dockerUser: true });
    const by = (k: string) => scan.ports.find((p) => `${p.proto}/${p.port}` === k)!;
    expect(by('tcp/22')).toMatchObject({ binds: ['0.0.0.0', '::'], kind: 'host' });
    expect(by('tcp/6100')).toMatchObject({ kind: 'docker', containers: ['school-api-app-1'], binds: ['0.0.0.0', '::'] });
    expect(by('udp/53').binds).toEqual(['127.0.0.53']);
    expect(onlyLoopback(by('tcp/6379'))).toBe(true);
    expect(onlyLoopback(by('tcp/5432'))).toBe(true);
    expect(onlyLoopback(by('tcp/9100'))).toBe(false);
    expect(scan.ports.map((p) => p.port)).toEqual([22, 53, 5432, 6100, 6379, 9100, 51820]);
  });
});

describe('firewallRules', () => {
  const scan = parseFirewallScan(SCAN);
  const base = { ports: scan.ports, wgPort: 51820, sshPort: 22, sshLockdown: false };

  it('drops only what is not public, never cuts open connections, docker via DOCKER-USER', () => {
    const rules = firewallRules({ ...base, wanted: [
      { proto: 'tcp', port: 6100, exposure: 'private' },
      { proto: 'tcp', port: 9100, exposure: 'localhost' },
      { proto: 'tcp', port: 6379, exposure: 'public' },
    ] });
    expect(rules[0]).toBe('-A DEVPULSE-INPUT -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment devpulse -j RETURN');
    expect(rules).toContain('-A DEVPULSE-INPUT -p tcp --dport 9100 ! -i lo -m comment --comment devpulse -j DROP');
    expect(rules).toContain('-A DEVPULSE-DOCKER -p tcp -m conntrack --ctorigdstport 6100 ! -i wg0 -m comment --comment devpulse -j DROP');
    expect(rules).toContain('-A DEVPULSE-DOCKER -i br-+ -m comment --comment devpulse -j RETURN');
    expect(rules.join('\n')).not.toMatch(/6379|--dport 22 |51820|ACCEPT/);
    for (const r of rules) expect(r).toMatch(/^-A DEVPULSE-(INPUT|DOCKER) [-A-Za-z0-9 ,!+/._]+$/);
  });

  it('never closes the WireGuard or SSH port, except SSH to wg0 when locked down', () => {
    expect(() => firewallRules({ ...base, wanted: [{ proto: 'udp', port: 51820, exposure: 'private' }] })).toThrow(/can't be closed/);
    expect(() => firewallRules({ ...base, wanted: [{ proto: 'tcp', port: 22, exposure: 'localhost' }] })).toThrow(/can't be closed/);
    expect(firewallRules({ ...base, wanted: [], sshLockdown: true })).toContain('-A DEVPULSE-INPUT -p tcp --dport 22 ! -i wg0 -m comment --comment devpulse -j DROP');
  });
});

describe('planFirewall', () => {
  const scan = parseFirewallScan(SCAN);
  const base = { scan, current: [], host: '148.51.100.7', wgIp: '10.8.0.5', wgPort: 51820, sshPort: 22, sshLockdown: { current: false, wanted: false, blockedBecause: null } };

  it('says exactly where each port stops or starts being reachable', () => {
    const plan = planFirewall({ ...base, wanted: [{ proto: 'tcp', port: 6100, exposure: 'private' }, { proto: 'tcp', port: 9100, exposure: 'localhost' }] });
    expect(plan.ok).toBe(true);
    expect(plan.steps).toEqual([
      'Port 6100 (school-api-app-1) will no longer be reachable at 148.51.100.7:6100. It stays reachable at 10.8.0.5:6100 on the private network.',
      'Port 9100 will no longer be reachable from outside this server: not at 148.51.100.7:9100, not on the private network.',
    ]);
    const back = planFirewall({ ...base, current: [{ proto: 'tcp', port: 6100, exposure: 'private' }], wanted: [{ proto: 'tcp', port: 6100, exposure: 'public' }] });
    expect(back.steps[0]).toBe('Port 6100 (school-api-app-1) will be reachable again at 148.51.100.7:6100 (was private network only).');
  });

  it('blocks protected ports, a lockdown that is not allowed, missing tools and no change', () => {
    expect(planFirewall({ ...base, wanted: [{ proto: 'tcp', port: 22, exposure: 'private' }] }).problems[0]).toMatch(/can't be closed/);
    const lock = planFirewall({ ...base, wanted: [], sshLockdown: { current: false, wanted: true, blockedBecause: 'No device had a handshake in the last 5 minutes.' } });
    expect(lock).toMatchObject({ ok: false, problems: ['No device had a handshake in the last 5 minutes.'] });
    const allowed = planFirewall({ ...base, wanted: [], sshLockdown: { current: false, wanted: true, blockedBecause: null } });
    expect(allowed.steps[0]).toBe('SSH (port 22) will no longer be reachable at 148.51.100.7:22. Only devices and Dev Pulse on the private network can sign in, at 10.8.0.5:22.');
    const noTools = planFirewall({ ...base, scan: { ...scan, tools: { iptables: true, systemdRun: false, dockerUser: true } }, wanted: [{ proto: 'tcp', port: 9100, exposure: 'private' }] });
    expect(noTools.problems[0]).toMatch(/systemd-run/);
    expect(planFirewall({ ...base, wanted: [] }).problems).toEqual(['Nothing changes.']);
  });
});
