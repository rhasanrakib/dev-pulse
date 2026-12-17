import { afterAll, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deployDirCommand, deployDirFix } from './deploy-dir';

const box = mkdtempSync(join(tmpdir(), 'devpulse-dir-'));
const run = (command: string) => spawnSync('sh', ['-c', command], { encoding: 'utf8' });

afterAll(() => {
  chmodSync(join(box, 'locked'), 0o755);
  rmSync(box, { recursive: true, force: true });
});

describe('deploy directory', () => {
  it('creates a missing folder and passes when it can be written', () => {
    const dir = join(box, 'opt/devpulse/school/api');
    expect(run(deployDirCommand(dir, false)).status).toBe(0);
    expect(existsSync(dir)).toBe(true);
  });

  it("fails when the user can't create it (like /opt for a non-root user)", () => {
    mkdirSync(join(box, 'locked'));
    chmodSync(join(box, 'locked'), 0o555);
    const r = run(deployDirCommand(join(box, 'locked/devpulse/school/api'), false));
    expect(r.status).not.toBe(0);
  });

  it('runs through sudo when the Server uses it, and says how to fix it', () => {
    expect(deployDirCommand('/opt/devpulse/school/api', true)).toBe(`sudo -n sh -c 'mkdir -p -- "$1" && test -w "$1"' sh /opt/devpulse/school/api`);
    expect(deployDirFix('ubuntu', '/opt/devpulse', false)).toContain('run: sudo mkdir -p /opt/devpulse && sudo chown -R ubuntu /opt/devpulse');
    expect(deployDirFix('ubuntu', '/opt/devpulse', false)).toContain('turn on sudo for this Server');
    expect(deployDirFix('ubuntu', '/opt/devpulse', true)).toMatch(/^sudo could not create/);
  });
});
