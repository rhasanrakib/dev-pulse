import { afterAll, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WG_FW_APPLY_SCRIPT, WG_FW_CONFIRM_SCRIPT, WG_FW_REVERT_NOW_SCRIPT } from '../constants/wireguard.constants';
import { firewallRules, parseFirewallScan } from './wireguard-firewall';

/**
 * Runs the real firewall scripts in a throwaway directory, with stand-ins
 * for iptables, iptables-save/restore, systemd-run and systemctl that record
 * what they were asked to do (safety rules 1, 3 and 5).
 */
const box = realpathSync(mkdtempSync(join(tmpdir(), 'devpulse-fw-')));
const bin = join(box, 'bin');
const tools = join(box, 'tools');
const state = join(box, 'state');
const log = join(box, 'log');
const devpulse = join(box, 'etc-devpulse');
const backups = join(box, 'backups');
const systemd = join(box, 'systemd');
const TOKEN = 'a1b2c3d4e5f6';

const inBox = (script: string) =>
  script
    .split('/etc/devpulse').join(devpulse)
    .split('/var/backups/devpulse-wireguard').join(backups)
    .split('/etc/systemd/system').join(systemd);

function run(script: string, args: string[], stdin = '') {
  const r = spawnSync('/bin/sh', ['-c', inBox(script), 'sh', ...args], { input: stdin, encoding: 'utf8', env: { PATH: `${bin}:${tools}`, BOX: box } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
const exe = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};

const scan = parseFirewallScan('== ss\ntcp LISTEN 0 1 0.0.0.0:9100 0.0.0.0:*\n== docker\napi-1\t0.0.0.0:6100->3000/tcp\n');
const RULES = firewallRules({
  ports: scan.ports, wgPort: 51820, sshPort: 22, sshLockdown: false,
  wanted: [{ proto: 'tcp', port: 6100, exposure: 'private' }, { proto: 'tcp', port: 9100, exposure: 'localhost' }],
}).join('\n') + '\n';

beforeEach(() => {
  for (const d of [bin, tools, state, devpulse, backups, systemd]) rmSync(d, { recursive: true, force: true });
  rmSync(log, { force: true });
  for (const d of [bin, tools, state, systemd]) mkdirSync(d, { recursive: true });
  for (const t of ['sh', 'grep', 'cat', 'mv', 'rm', 'mkdir', 'chmod', 'mktemp', 'date', 'printf']) {
    const found = ['/bin', '/usr/bin'].map((d) => join(d, t)).find((p) => existsSync(p));
    if (found) symlinkSync(found, join(tools, t));
  }
  exe('id', 'echo 0');
  exe('iptables', [
    'echo "iptables $*" >> "$BOX/log"',
    'case "$*" in',
    '  "-L DOCKER-USER -n") [ -e "$BOX/state/docker" ] ;;',
    '  -C*) exit 1 ;;',
    '  *9100*) [ -e "$BOX/state/rule-fails" ] && exit 2; exit 0 ;;',
    'esac',
  ].join('\n'));
  exe('iptables-save', 'echo "*filter # the rules before"');
  exe('iptables-restore', 'echo "iptables-restore $(cat)" >> "$BOX/log"');
  exe('systemd-run', '[ -e "$BOX/state/no-systemd-run" ] && exit 1; echo "systemd-run $*" >> "$BOX/log"');
  exe('systemctl', [
    'echo "systemctl $*" >> "$BOX/log"',
    'case "$1" in',
    '  stop) [ -e "$BOX/state/stop-fails" ] && exit 1; exit 0 ;;',
    '  is-active) exit 3 ;;',
    'esac',
    'exit 0',
  ].join('\n'));
  writeFileSync(join(state, 'docker'), '');
});

afterAll(() => rmSync(box, { recursive: true, force: true }));

describe('WG_FW_APPLY_SCRIPT', () => {
  it('backs up, schedules the undo before changing anything, then loads our chains only', () => {
    const r = run(WG_FW_APPLY_SCRIPT, [TOKEN, '120'], RULES);
    expect(r.out).toContain('DEVPULSE_FW applied=1');
    expect(r.code).toBe(0);
    const c = calls();
    const backup = readdirSync(backups).find((f) => f.startsWith('iptables.'))!;
    expect(readFileSync(join(backups, backup), 'utf8')).toContain('the rules before');
    // The undo is scheduled before the first rule changes
    expect(c.indexOf(`systemd-run --unit=devpulse-fw-revert-${TOKEN} --on-active=120`)).toBeLessThan(c.indexOf('iptables -N DEVPULSE-INPUT'));
    expect(c).toContain('iptables -I INPUT 1 -j DEVPULSE-INPUT');
    expect(c).toContain('iptables -I DOCKER-USER 1 -j DEVPULSE-DOCKER');
    expect(c).toContain('iptables -A DEVPULSE-DOCKER -p tcp -m conntrack --ctorigdstport 6100 ! -i wg0');
    expect(c).not.toMatch(/iptables -F INPUT|iptables -P|ufw/);
    // Kept as pending until Dev Pulse confirms: nothing loads it at boot yet
    expect(readFileSync(join(devpulse, 'firewall.rules.pending'), 'utf8')).toBe(RULES);
    expect(existsSync(join(devpulse, 'firewall.rules'))).toBe(false);
  });

  it('refuses rules outside our chains, and changes nothing without systemd-run', () => {
    const bad = run(WG_FW_APPLY_SCRIPT, [TOKEN, '120'], '-A INPUT -j DROP\n');
    expect(bad.code).toBe(94);
    expect(calls()).not.toContain('systemd-run');
    expect(calls()).not.toContain('iptables -N');

    writeFileSync(join(state, 'no-systemd-run'), '');
    const none = run(WG_FW_APPLY_SCRIPT, [TOKEN, '120'], RULES);
    expect(none.code).toBe(93);
    expect(none.out).toContain('nothing was changed');
    expect(calls()).not.toContain('iptables -N');
  });

  it('restores the backup at once when a rule fails', () => {
    writeFileSync(join(state, 'rule-fails'), '');
    const r = run(WG_FW_APPLY_SCRIPT, [TOKEN, '120'], RULES);
    expect(r.code).toBe(94);
    expect(r.out).toContain('the previous rules were restored');
    expect(calls()).toContain('iptables-restore *filter # the rules before');
    expect(existsSync(join(devpulse, 'firewall.rules.pending'))).toBe(false);
  });

  it('skips container rules on a server without Docker', () => {
    rmSync(join(state, 'docker'));
    const r = run(WG_FW_APPLY_SCRIPT, [TOKEN, '120'], RULES);
    expect(r.code).toBe(0);
    expect(calls()).not.toContain('DEVPULSE-DOCKER');
    expect(calls()).toContain('--dport 9100 ! -i lo');
  });
});

describe('WG_FW_CONFIRM_SCRIPT and WG_FW_REVERT_NOW_SCRIPT', () => {
  it('cancels the undo, then makes the rules load at boot after Docker and wg0', () => {
    run(WG_FW_APPLY_SCRIPT, [TOKEN, '120'], RULES);
    const r = run(WG_FW_CONFIRM_SCRIPT, [TOKEN]);
    expect(r.out).toContain('DEVPULSE_FW confirmed=1');
    expect(calls()).toContain(`systemctl stop devpulse-fw-revert-${TOKEN}.timer`);
    expect(readFileSync(join(devpulse, 'firewall.rules'), 'utf8')).toBe(RULES);
    expect(readFileSync(join(systemd, 'devpulse-firewall.service'), 'utf8')).toContain('After=network-online.target docker.service wg-quick@wg0.service');
    expect(readFileSync(join(systemd, 'docker.service.d', 'devpulse-wg.conf'), 'utf8')).toBe('[Unit]\nAfter=wg-quick@wg0.service\nWants=wg-quick@wg0.service\n');
    expect(calls()).toContain('systemctl enable devpulse-firewall.service');
  });

  it('keeps nothing when the undo cannot be cancelled, or already ran', () => {
    run(WG_FW_APPLY_SCRIPT, [TOKEN, '120'], RULES);
    writeFileSync(join(state, 'stop-fails'), '');
    expect(run(WG_FW_CONFIRM_SCRIPT, [TOKEN]).code).toBe(95);
    expect(existsSync(join(devpulse, 'firewall.rules'))).toBe(false);
    rmSync(join(devpulse, 'firewall.rules.pending'));
    expect(run(WG_FW_CONFIRM_SCRIPT, [TOKEN]).out).toContain('already undone');
  });

  it('runs the undo now on request, and refuses a strange token', () => {
    expect(run(WG_FW_REVERT_NOW_SCRIPT, [TOKEN]).out).toContain('DEVPULSE_FW reverted=1');
    expect(calls()).toContain(`systemctl start devpulse-fw-revert-${TOKEN}.service`);
    expect(run(WG_FW_REVERT_NOW_SCRIPT, ['x; reboot']).code).toBe(94);
  });
});
