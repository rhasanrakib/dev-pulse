import crypto from 'node:crypto';
import { describe, expect, it } from '@jest/globals';
import { hookEvent, hookProvider, parsePush, touchesWatchPaths, verifyHook } from './git-push-event';

const SHA = 'c'.repeat(40);

describe('push webhooks', () => {
  const body = Buffer.from('{"ref":"refs/heads/main"}');

  it('verifies GitHub HMAC signatures and GitLab tokens', () => {
    const sig = 'sha256=' + crypto.createHmac('sha256', 'shh').update(body).digest('hex');
    expect(verifyHook('github', { 'x-hub-signature-256': sig }, body, 'shh')).toBe(true);
    expect(verifyHook('github', { 'x-hub-signature-256': sig }, Buffer.from('{}'), 'shh')).toBe(false);
    expect(verifyHook('github', { 'x-hub-signature-256': sig }, body, 'other')).toBe(false);
    expect(verifyHook('github', {}, body, 'shh')).toBe(false);
    expect(verifyHook('gitlab', { 'x-gitlab-token': 'shh' }, body, 'shh')).toBe(true);
    expect(verifyHook('gitlab', { 'x-gitlab-token': 'sh' }, body, 'shh')).toBe(false);
    expect(verifyHook(null, {}, body, 'shh')).toBe(false);
  });

  it('identifies the host and event', () => {
    expect(hookProvider({ 'x-github-event': 'push' })).toBe('github');
    expect(hookProvider({ 'x-gitlab-event': 'Push Hook' })).toBe('gitlab');
    expect(hookProvider({})).toBeNull();
    expect(hookEvent('gitlab', { 'x-gitlab-event': 'Push Hook' })).toBe('push');
    expect(hookEvent('github', { 'x-github-event': 'ping' })).toBe('ping');
  });

  it('parses GitHub and GitLab pushes', () => {
    const gh = parsePush('github', {
      ref: 'refs/heads/release/1.2', after: SHA, deleted: false,
      head_commit: { message: 'Fix login\n\nlong body', author: { name: 'Ana' } },
      commits: [{ added: ['a.ts'], modified: ['apps/api/x.ts'], removed: [] }],
    });
    expect(gh).toEqual({ provider: 'github', branch: 'release/1.2', sha: SHA, message: 'Fix login', author: 'Ana', deleted: false, files: ['a.ts', 'apps/api/x.ts'] });

    const gl = parsePush('gitlab', {
      ref: 'refs/heads/main', after: SHA, checkout_sha: SHA, total_commits_count: 3,
      commits: [{ id: SHA, message: 'Add', author: { name: 'Bo' }, added: [], modified: ['x'], removed: [] }],
    });
    expect(gl!.files).toBeNull(); // only 1 of 3 commits listed
    expect(gl!.author).toBe('Bo');

    expect(parsePush('github', { ref: 'refs/tags/v1' })).toBeNull();
    expect(parsePush('gitlab', { ref: 'refs/heads/x', after: '0'.repeat(40) })!.deleted).toBe(true);
  });

  it('matches watch paths', () => {
    expect(touchesWatchPaths(['apps/api/src/main.ts'], ['apps/api/**'])).toBe(true);
    expect(touchesWatchPaths(['apps/web/page.tsx'], ['apps/api/**', 'libs/**'])).toBe(false);
    expect(touchesWatchPaths(['libs/shared/a.ts'], ['libs'])).toBe(true);
    expect(touchesWatchPaths(['package.json'], ['*.json'])).toBe(true);
    expect(touchesWatchPaths(['apps/api/README.md'], ['apps/api/**', '!**/*.md'])).toBe(false);
    expect(touchesWatchPaths(['x'], [])).toBe(true);
    expect(touchesWatchPaths(null, ['apps/api/**'])).toBe(true);
  });
});
