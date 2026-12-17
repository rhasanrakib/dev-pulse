import { describe, expect, it } from '@jest/globals';
import {
  isAbsoluteDir,
  isBranchName,
  isCommitSha,
  isDomain,
  isEnvKey,
  isHostname,
  isImageTag,
  isNginxFileName,
  isNginxPath,
  isRelativePath,
  isSlug,
  isSshRepoUrl,
  isUnixUser,
  repoHost,
} from './deploy-validators';

describe('deploy validators', () => {
  it('slugs', () => {
    expect(isSlug('school-api')).toBe(true);
    for (const bad of ['School', '-a', 'a-', 'a_b', 'a--b', '', 'a b']) expect(isSlug(bad)).toBe(false);
  });

  it('branch names', () => {
    for (const ok of ['main', 'release/1.2', 'feature/JIRA-12_x']) expect(isBranchName(ok)).toBe(true);
    for (const bad of ['-main', '--upload-pack=x', 'a..b', 'a//b', 'x.lock', '.hidden', 'a/.b', 'a b', 'a;b', '$(x)', '', 'a/'])
      expect(isBranchName(bad)).toBe(false);
  });

  it('commit ids', () => {
    expect(isCommitSha('a'.repeat(40))).toBe(true);
    expect(isCommitSha('abc123')).toBe(false);
    expect(isCommitSha('A'.repeat(40))).toBe(false);
  });

  it('SSH repo URLs', () => {
    for (const ok of [
      'git@github.com:jatri/school-api.git',
      'git@gitlab.example.com:group/sub/app',
      'ssh://git@git.example.com:2222/team/app.git',
      'ssh://github.com/org/repo.git',
    ])
      expect(isSshRepoUrl(ok)).toBe(true);
    for (const bad of [
      'https://github.com/org/repo.git',
      'git@github.com:../etc/passwd',
      'git@-oProxyCommand=x:repo',
      'git@github.com:org/repo.git; rm -rf /',
      'ext::sh -c touch',
      '--upload-pack=touch',
      'ssh://github.com:99999/org/repo',
    ])
      expect(isSshRepoUrl(bad)).toBe(false);
    expect(repoHost('git@github.com:org/repo.git')).toBe('github.com');
    expect(repoHost('ssh://git@git.example.com:2222/a/b')).toBe('git.example.com');
  });

  it('relative and absolute paths', () => {
    for (const ok of ['.', 'apps/web', 'Dockerfile', 'apps/web/.env.production', 'libs/@scope/x']) expect(isRelativePath(ok)).toBe(true);
    for (const bad of ['/etc', '../x', 'a/../b', 'a//b', '-x', 'a b', 'a\nb', '']) expect(isRelativePath(bad)).toBe(false);
    expect(isAbsoluteDir('/opt/devpulse')).toBe(true);
    expect(isAbsoluteDir('/')).toBe(false);
    expect(isAbsoluteDir('/opt/../etc')).toBe(false);
  });

  it('hosts and domains', () => {
    expect(isHostname('10.0.0.5')).toBe(true);
    expect(isHostname('build-1.internal')).toBe(true);
    expect(isHostname('-bad.com')).toBe(false);
    expect(isHostname('999.1.1.1')).toBe(false);
    expect(isDomain('api.school.com')).toBe(true);
    expect(isDomain('*.school.com')).toBe(true);
    for (const bad of ['localhost', '10.0.0.1', 'a.com;', 'a.com\nreturn 301', 'a .com']) expect(isDomain(bad)).toBe(false);
  });

  it('nginx file names and paths', () => {
    expect(isNginxFileName('api.school.com.conf')).toBe(true);
    for (const bad of ['../nginx.conf', 'a/b', '.hidden', 'x.bak', '']) expect(isNginxFileName(bad)).toBe(false);
    expect(isNginxPath('/etc/nginx/sites-available/api.conf')).toBe(true);
    expect(isNginxPath('/etc/nginx/nginx.conf')).toBe(false);
    expect(isNginxPath('/etc/nginx/sites-available/../nginx.conf')).toBe(false);
  });

  it('users, env keys and images', () => {
    expect(isUnixUser('deploy')).toBe(true);
    expect(isUnixUser('-oProxy')).toBe(false);
    expect(isEnvKey('NEXT_PUBLIC_API')).toBe(true);
    expect(isEnvKey('1BAD')).toBe(false);
    expect(isImageTag('devpulse/school-api:a1b2c3d-4e5f6a')).toBe(true);
    expect(isImageTag('nginx:latest')).toBe(false);
    expect(isImageTag('devpulse/x:tag;rm')).toBe(false);
  });
});
