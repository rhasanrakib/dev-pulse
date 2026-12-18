import { describe, expect, it } from '@jest/globals';
import {
  accessSummary,
  allows,
  grantViolation,
  levelForRequest,
  normalizeAccess,
  roleFor,
} from './access';
import { ROLE_PRESETS } from '../constants/access.constants';

describe('access', () => {
  it('reads need view and changes need manage', () => {
    expect(levelForRequest('GET')).toBe('view');
    expect(levelForRequest('head')).toBe('view');
    expect(levelForRequest('POST')).toBe('manage');
    expect(levelForRequest('GET', 'manage')).toBe('manage');
  });

  it('compares levels', () => {
    const deployer = ROLE_PRESETS.deployer;
    expect(allows(deployer, 'deploy', 'manage')).toBe(true);
    expect(allows(deployer, 'servers', 'view')).toBe(true);
    expect(allows(deployer, 'servers', 'manage')).toBe(false);
    expect(allows(deployer, 'admin', 'view')).toBe(false);
    expect(allows(null, 'notify', 'view')).toBe(false);
  });

  it('treats missing or unknown levels as none', () => {
    expect(normalizeAccess({ deploy: 'manage', notify: 'root', extra: 'manage' })).toEqual({
      notify: 'none', deploy: 'manage', servers: 'none', network: 'none', admin: 'none',
    });
    expect(normalizeAccess(null).admin).toBe('none');
  });

  it('names the preset that matches, else custom', () => {
    expect(roleFor(ROLE_PRESETS.viewer)).toBe('viewer');
    expect(roleFor(ROLE_PRESETS.owner)).toBe('custom');
    expect(roleFor(ROLE_PRESETS.owner, 'owner')).toBe('owner');
    expect(roleFor({ ...ROLE_PRESETS.viewer, deploy: 'manage' }, 'viewer')).toBe('deployer');
    expect(roleFor({ ...ROLE_PRESETS.viewer, network: 'manage' }, 'viewer')).toBe('custom');
  });

  it('never lets someone grant more than they have', () => {
    const admin = { role: 'admin' as const, access: ROLE_PRESETS.admin };
    expect(grantViolation(admin, 'deployer', ROLE_PRESETS.deployer)).toBeNull();
    expect(grantViolation(admin, 'owner', ROLE_PRESETS.owner)).toMatch(/Only an Owner/);
    expect(grantViolation(admin, 'custom', ROLE_PRESETS.owner)).toMatch(/Users & Settings/);
    const owner = { role: 'owner' as const, access: ROLE_PRESETS.owner };
    expect(grantViolation(owner, 'owner', ROLE_PRESETS.owner)).toBeNull();
  });

  it('summarises access', () => {
    expect(accessSummary(ROLE_PRESETS.deployer)).toBe('Manage: Deploy · View: Notify, Servers & Terminal, Nginx & DNS');
    expect(accessSummary(ROLE_PRESETS.owner)).toBe('Everything');
    expect(accessSummary(normalizeAccess({}))).toBe('No access');
  });
});
