import { afterAll, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WG_APPLY_SCRIPT, WG_PREFLIGHT_SCRIPT, WG_STATUS_SCRIPT } from '../constants/wireguard.constants';
import { hubConfig, parseApplyResult, parsePreflight, parseStatus } from './wireguard-config';

/**
 * Runs the real WireGuard scripts against a throwaway directory standing in
 * for /etc, with stand-ins for wg, wg-quick, systemctl, ip, apt-get, ufw and
 * id that record what they were asked to do. PATH holds only the stand-ins
 * and the plain utilities the scripts use, so the machine's own tools never
 * leak in.
 */
const box = realpathSync(mkdtempSync(join(tmpdir(), 'devpulse-wg-')));
const etc = join(box, 'etc');
const wgDir = join(etc, 'wireguard');
const backups = join(box, 'backups');
const bin = join(box, 'bin');
const tools = join(box, 'tools');
const opt = join(box, 'opt');
const state = join(box, 'state');
const log = join(box, 'log');

const PRIV = 'kG5wbkx0ZXN0LXByaXZhdGUta2V5LXNhbmRib3gtMDE=';
const PUB = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';

const inBox = (script: string) =>
  script
    .split('/etc/wireguard').join(wgDir)
    .split('/etc/os-release').join(join(etc, 'os-release'))
    .split('/var/backups/devpulse-wireguard').join(backups)
    .split('/sys/module/wireguard').join(join(box, 'sys-module-wireguard'));

function run(script: string, args: string[] = [], stdin = '', env: Record<string, string> = {}) {
  const r = spawnSync('/bin/sh', ['-c', inBox(script), 'sh', ...args], {
    input: stdin,
    encoding: 'utf8',
    env: { PATH: `${bin}:${tools}`, BOX: box, ...env },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const calls = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
const exe = (dir: string, name: string, body: string) => {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};
const config = (port = 51820) => hubConfig({ address: '10.8.0.1', subnet: '10.8.0.0/24', listenPort: port, firewall: 'iptables' });
const apply = (stdin = config(), fw = 'iptables', env: Record<string, string> = {}) => run(WG_APPLY_SCRIPT, ['51820', fw], stdin, env);

beforeEach(() => {
  for (const d of [etc, backups, bin, tools, opt, state]) rmSync(d, { recursive: true, force: true });
  rmSync(log, { force: true });
  for (const d of [etc, bin, tools, opt, state]) mkdirSync(d, { recursive: true });
  for (const t of ['sh', 'awk', 'grep', 'cat', 'cp', 'mv', 'rm', 'mkdir', 'chmod', 'mktemp', 'cmp', 'date', 'sed', 'tr', 'head', 'cut', 'wc', 'touch', 'printf']) {
    const found = ['/bin', '/usr/bin'].map((d) => join(d, t)).find((p) => existsSync(p));
    if (found) symlinkSync(found, join(tools, t));
  }
  writeFileSync(join(etc, 'os-release'), 'ID=ubuntu\nID_LIKE=debian\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\n');
  mkdirSync(join(box, 'sys-module-wireguard'), { recursive: true });

  exe(bin, 'id', 'echo "${FAKE_UID:-0}"');
  exe(bin, 'modprobe', 'exit 0');
  exe(bin, 'journalctl', 'echo "journal: wg-quick failed"');
  exe(bin, 'iptables', 'echo "iptables $*" >> "$BOX/log"');
  exe(bin, 'systemctl', [
    'echo "systemctl $*" >> "$BOX/log"',
    'case "$1" in',
    '  start) [ -e "$BOX/state/start-fails" ] && exit 1; touch "$BOX/state/up" ;;',
    '  is-enabled) echo enabled ;;',
    'esac',
  ].join('\n'));
  exe(bin, 'ip', [
    'case "$*" in',
    '  "link show wg0") [ -e "$BOX/state/up" ] ;;',
    '  "-o -4 addr show") printf "1: lo    inet 127.0.0.1/8 scope host lo\\n2: eth0    inet 148.51.20.7/24 brd 148.51.20.255 scope global eth0\\n"; [ -e "$BOX/state/up" ] && printf "5: wg0    inet 10.8.0.1/24 scope global wg0\\n"; exit 0 ;;',
    '  "-4 route show") printf "default via 148.51.20.1 dev eth0\\n148.51.20.0/24 dev eth0 proto kernel scope link\\n"; [ -e "$BOX/state/up" ] && printf "10.8.0.0/24 dev wg0 proto kernel scope link\\n"; exit 0 ;;',
    '  "-o -4 addr show dev wg0") [ -e "$BOX/state/up" ] && printf "5: wg0    inet 10.8.0.1/24 scope global wg0\\n" ;;',
    'esac',
  ].join('\n'));
  // wg is "installed" by apt-get, which copies it into bin
  exe(opt, 'wg', [
    'case "$1" in',
    `  genkey) echo "wg genkey" >> "$BOX/log"; echo "${PRIV}" ;;`,
    `  pubkey) read k; [ "$k" = "${PRIV}" ] && echo "${PUB}" || exit 1 ;;`,
    '  show) case "$3" in listen-port) echo 51820 ;; public-key) [ -e "$BOX/state/up" ] && echo "' + PUB + '" || exit 1 ;; esac ;;',
    '  syncconf) echo "wg syncconf $2" >> "$BOX/log"; cp "$3" "$BOX/state/synced" ;;',
    'esac',
  ].join('\n'));
  exe(opt, 'wg-quick', 'grep -v -e "^Address" -e "^PostUp" -e "^PostDown" -e "^SaveConfig" "$BOX/etc/wireguard/$2.conf"');
  exe(bin, 'apt-get', `echo "apt-get $*" >> "$BOX/log"; case "$*" in *install*) cp "${opt}/wg" "${opt}/wg-quick" "${bin}/" ;; esac`);
});

const installed = () => {
  exe(bin, 'wg', readFileSync(join(opt, 'wg'), 'utf8').replace('#!/bin/sh\n', ''));
  exe(bin, 'wg-quick', readFileSync(join(opt, 'wg-quick'), 'utf8').replace('#!/bin/sh\n', ''));
};

afterAll(() => rmSync(box, { recursive: true, force: true }));

describe('WG_APPLY_SCRIPT', () => {
  it('installs, creates the key on the server, writes wg0.conf with it and starts wg0', () => {
    const r = apply();
    expect(r.code).toBe(0);
    expect(calls()).toMatch(/apt-get install -y -qq wireguard-tools/);
    expect(calls()).toMatch(/wg genkey/);
    expect(calls()).toMatch(/systemctl enable wg-quick@wg0/);
    expect(calls()).toMatch(/systemctl start wg-quick@wg0/);
    const conf = readFileSync(join(wgDir, 'wg0.conf'), 'utf8');
    expect(conf).toContain(`PrivateKey = ${PRIV}`);
    expect(conf).not.toContain('__DEVPULSE_PRIVATE_KEY__');
    expect(statSync(join(wgDir, 'wg0.conf')).mode & 0o777).toBe(0o600);
    expect(statSync(join(wgDir, 'wg0.key')).mode & 0o777).toBe(0o600);
    // Only the public key comes back
    expect(r.out).not.toContain(PRIV);
    expect(parseApplyResult(r.out)).toEqual({ publicKey: PUB, listenPort: 51820 });
  });

  it('is safe to run again: same key, no rewrite, no backup, no restart', () => {
    apply();
    rmSync(log);
    const again = apply();
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/Keeping the existing server key/);
    expect(again.out).toMatch(/already up to date/);
    expect(calls()).not.toMatch(/genkey|apt-get|systemctl start|syncconf/);
    expect(existsSync(backups)).toBe(false);
    expect(readFileSync(join(wgDir, 'wg0.key'), 'utf8').trim()).toBe(PRIV);
  });

  it('backs up a changed wg0.conf and applies it live with wg syncconf', () => {
    apply();
    rmSync(log);
    const changed = config().replace('SaveConfig = false', 'SaveConfig = false\n# extra');
    const r = apply(changed);
    expect(r.code).toBe(0);
    expect(calls()).toMatch(/wg syncconf wg0/);
    expect(calls()).not.toMatch(/systemctl start/);
    const saved = readdirSync(backups);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(/^wg0\.conf\.\d{8}-\d{6}$/);
    expect(statSync(join(backups, saved[0])).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(box, 'state/synced'), 'utf8')).toContain('# extra');
  });

  it('opens the port in ufw when asked', () => {
    exe(bin, 'ufw', 'echo "ufw $*" >> "$BOX/log"');
    expect(apply(config(), 'ufw').code).toBe(0);
    expect(calls()).toMatch(/ufw allow 51820\/udp comment devpulse-wireguard/);
  });

  it("leaves a wg0.conf it didn't write alone", () => {
    installed();
    mkdirSync(wgDir, { recursive: true });
    writeFileSync(join(wgDir, 'wg0.conf'), '[Interface]\nPrivateKey = theirs\n');
    const r = apply();
    expect(r.code).toBe(97);
    expect(r.out).toMatch(/DEVPULSE_ERROR .*not written by Dev Pulse/);
    expect(readFileSync(join(wgDir, 'wg0.conf'), 'utf8')).toBe('[Interface]\nPrivateKey = theirs\n');
    expect(existsSync(join(wgDir, 'wg0.key'))).toBe(false);
  });

  it('refuses other operating systems and non-root users', () => {
    writeFileSync(join(etc, 'os-release'), 'ID=rocky\nID_LIKE="rhel centos fedora"\nPRETTY_NAME="Rocky Linux 9.4"\n');
    const os = apply();
    expect(os.code).toBe(95);
    expect(os.out).toMatch(/Rocky Linux 9\.4 is not supported yet/);
    writeFileSync(join(etc, 'os-release'), 'ID=debian\nPRETTY_NAME="Debian 12"\n');
    expect(apply(config(), 'iptables', { FAKE_UID: '1000' }).code).toBe(90);
    expect(calls()).toBe('');
  });

  it('refuses a config without the key placeholder, and reports a failed start', () => {
    installed();
    expect(apply('[Interface]\nPrivateKey = literal\n').code).toBe(90);
    expect(existsSync(join(wgDir, 'wg0.conf'))).toBe(false);
    writeFileSync(join(state, 'start-fails'), '');
    const r = apply();
    expect(r.code).toBe(98);
    expect(r.out).toMatch(/journal: wg-quick failed/);
  });
});

describe('WG_PREFLIGHT_SCRIPT and WG_STATUS_SCRIPT', () => {
  it('describes a fresh server, leaving out wg0 and the default route', () => {
    const pre = parsePreflight(run(WG_PREFLIGHT_SCRIPT).out);
    expect(pre).toMatchObject({ osId: 'ubuntu', osPretty: 'Ubuntu 24.04.1 LTS', root: true, wgTools: false, kernelWg: true, conf: 'none', keyExists: false, up: false, ufw: 'absent', iptables: true });
    expect(pre.addrs).toEqual([{ cidr: '127.0.0.1/8', dev: 'lo' }, { cidr: '148.51.20.7/24', dev: 'eth0' }]);
    expect(pre.routes).toEqual(['148.51.20.0/24']);
  });

  it('sees its own config and key after enabling, still without wg0 in the overlap lists', () => {
    apply();
    exe(bin, 'ufw', 'echo "Status: active"');
    const pre = parsePreflight(run(WG_PREFLIGHT_SCRIPT).out);
    expect(pre).toMatchObject({ wgTools: true, conf: 'devpulse', keyExists: true, up: true, ufw: 'active' });
    expect(pre.addrs.map((a) => a.dev)).not.toContain('wg0');
    expect(pre.routes).not.toContain('10.8.0.0/24');
  });

  it('reports status with the public key only', () => {
    expect(parseStatus(run(WG_STATUS_SCRIPT).out)).toMatchObject({ installed: false });
    apply();
    const out = run(WG_STATUS_SCRIPT).out;
    expect(out).not.toContain(PRIV);
    expect(parseStatus(out)).toEqual({ installed: true, up: true, enabled: true, publicKey: PUB, listenPort: 51820, address: '10.8.0.1/24' });
  });
});
