import { afterAll, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseNginxScan, sha256 } from './nginx-conf';
import { NGINX_APPLY_SCRIPT, NGINX_SCAN_SCRIPT } from '../constants/nginx-conf.constants';

/**
 * Runs the real shell scripts against a throwaway directory standing in for
 * /etc/nginx, with a fake `nginx` whose config test fails on demand.
 */
const box = realpathSync(mkdtempSync(join(tmpdir(), 'devpulse-nginx-')));
const etc = join(box, 'etc/nginx');
const backups = join(box, 'backups');
const bin = join(box, 'bin');
const failFlag = join(box, 'nginx-test-fails');
const avail = `${etc}/sites-available`;
const enabled = `${etc}/sites-enabled`;
const confd = `${etc}/conf.d`;

const inBox = (script: string) => script.split('/etc/nginx').join(etc).split('/var/backups/devpulse-nginx').join(backups);

function run(script: string, args: string[] = [], stdin = '') {
  const r = spawnSync('sh', ['-c', inBox(script), 'sh', ...args], {
    input: stdin,
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const apply = (change: string, path: string, want: string, extra = '', stdin = '') => run(NGINX_APPLY_SCRIPT, [change, path, want, extra], stdin);
const shaOf = (path: string) => sha256(readFileSync(path));

beforeEach(() => {
  rmSync(etc, { recursive: true, force: true });
  rmSync(backups, { recursive: true, force: true });
  rmSync(failFlag, { force: true });
  mkdirSync(avail, { recursive: true });
  mkdirSync(enabled, { recursive: true });
  mkdirSync(confd, { recursive: true });
  mkdirSync(bin, { recursive: true });
  // A stand-in nginx: `-t` fails while the flag file exists
  writeFileSync(join(bin, 'nginx'), `#!/bin/sh\nif [ "$1" = "-t" ] && [ -e '${failFlag}' ]; then echo "nginx: [emerg] unexpected end of file"; exit 1; fi\necho "nginx: ok $*"\n`);
  chmodSync(join(bin, 'nginx'), 0o755);
});

afterAll(() => rmSync(box, { recursive: true, force: true }));

describe('nginx apply script', () => {
  it('writes a new site, links it, tests and reloads', () => {
    const r = apply('write', `${avail}/api`, 'none', `${enabled}/api`, 'server { listen 80; }\n');
    expect(r.code).toBe(0);
    expect(readFileSync(`${avail}/api`, 'utf8')).toBe('server { listen 80; }\n');
    expect(readlinkSync(`${enabled}/api`)).toBe(`${avail}/api`);
    expect(r.out).toContain('nginx: ok -s reload');
  });

  it('refuses a new file that already exists, and an edit of a file that changed', () => {
    writeFileSync(`${avail}/api`, 'old\n');
    expect(apply('write', `${avail}/api`, 'none', '', 'new\n').code).toBe(91);
    expect(apply('write', `${avail}/api`, sha256('something else\n'), '', 'new\n').code).toBe(91);
    expect(readFileSync(`${avail}/api`, 'utf8')).toBe('old\n');
  });

  it('puts the old file back when nginx -t fails, and keeps a backup', () => {
    writeFileSync(`${avail}/api`, 'good\n');
    writeFileSync(failFlag, '');
    const r = apply('write', `${avail}/api`, shaOf(`${avail}/api`), '', 'broken {\n');
    expect(r.code).toBe(92);
    expect(r.out).toContain('unexpected end of file');
    expect(readFileSync(`${avail}/api`, 'utf8')).toBe('good\n');
    expect(readdirSync(backups).some((f) => f.startsWith('api.'))).toBe(true);
  });

  it('removes a new file and its link when nginx -t fails', () => {
    writeFileSync(failFlag, '');
    expect(apply('write', `${avail}/new`, 'none', `${enabled}/new`, 'x\n').code).toBe(92);
    expect(existsSync(`${avail}/new`)).toBe(false);
    expect(() => lstatSync(`${enabled}/new`)).toThrow();
  });

  it('enables and disables a sites-available file', () => {
    writeFileSync(`${avail}/api`, 'a\n');
    const sha = shaOf(`${avail}/api`);
    expect(apply('link', `${avail}/api`, sha, `${enabled}/api`).code).toBe(0);
    expect(lstatSync(`${enabled}/api`).isSymbolicLink()).toBe(true);
    expect(apply('unlink', `${avail}/api`, sha).code).toBe(0);
    expect(() => lstatSync(`${enabled}/api`)).toThrow();
    // A failed test brings the link back
    expect(apply('link', `${avail}/api`, sha, `${enabled}/api`).code).toBe(0);
    writeFileSync(failFlag, '');
    expect(apply('unlink', `${avail}/api`, sha).code).toBe(92);
    expect(lstatSync(`${enabled}/api`).isSymbolicLink()).toBe(true);
  });

  it('renames conf.d files to switch them off, and undoes it on failure', () => {
    writeFileSync(`${confd}/a.conf`, 'a\n');
    const sha = shaOf(`${confd}/a.conf`);
    expect(apply('rename', `${confd}/a.conf`, sha, `${confd}/a.conf.disabled`).code).toBe(0);
    expect(existsSync(`${confd}/a.conf.disabled`)).toBe(true);
    writeFileSync(failFlag, '');
    expect(apply('rename', `${confd}/a.conf.disabled`, sha, `${confd}/a.conf`).code).toBe(92);
    expect(existsSync(`${confd}/a.conf.disabled`)).toBe(true);
    expect(existsSync(`${confd}/a.conf`)).toBe(false);
  });

  it('deletes a file with its links, and restores both on failure', () => {
    writeFileSync(`${avail}/api`, 'a\n');
    symlinkSync(`${avail}/api`, `${enabled}/api`);
    const sha = shaOf(`${avail}/api`);
    writeFileSync(failFlag, '');
    expect(apply('delete', `${avail}/api`, sha).code).toBe(92);
    expect(readFileSync(`${avail}/api`, 'utf8')).toBe('a\n');
    expect(lstatSync(`${enabled}/api`).isSymbolicLink()).toBe(true);
    rmSync(failFlag);
    expect(apply('delete', `${avail}/api`, sha).code).toBe(0);
    expect(existsSync(`${avail}/api`)).toBe(false);
    expect(() => lstatSync(`${enabled}/api`)).toThrow();
  });

  it('exits 93 when nginx is missing', () => {
    rmSync(join(bin, 'nginx'));
    expect(apply('write', `${avail}/x`, 'none', '', 'x\n').code).toBe(93);
  });
});

describe('nginx scan script', () => {
  it('lists files, links and directories in the format the parser reads', () => {
    writeFileSync(`${avail}/api`, 'server { server_name api.example.com; }\n');
    writeFileSync(`${confd}/empty.conf`, '');
    symlinkSync(`${avail}/api`, `${enabled}/api`);
    const r = run(NGINX_SCAN_SCRIPT);
    expect(r.code).toBe(0);
    const scan = parseNginxScan(r.out.split(etc).join('/etc/nginx'));
    expect(scan.dirs).toEqual(['/etc/nginx/sites-available', '/etc/nginx/sites-enabled', '/etc/nginx/conf.d']);
    expect(scan.files.map((f) => [f.path, f.content])).toEqual([
      ['/etc/nginx/sites-available/api', 'server { server_name api.example.com; }\n'],
      ['/etc/nginx/conf.d/empty.conf', ''],
    ]);
    expect(scan.links).toEqual([{ path: '/etc/nginx/sites-enabled/api', target: '/etc/nginx/sites-available/api' }]);
  });
});
