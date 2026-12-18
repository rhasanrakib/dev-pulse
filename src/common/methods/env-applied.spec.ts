import { describe, expect, it } from '@jest/globals';
import { envApplyState } from './env-applied';

const at = (iso: string) => new Date(iso);
const running = { startedAt: at('2026-12-01T10:00:00Z'), createdAt: at('2026-12-01T09:59:00Z') };

describe('envApplyState', () => {
  it('reports nothing when no deployment is running', () => {
    const files = [{ name: '.env', updatedAt: at('2026-12-02T00:00:00Z') }];
    expect(envApplyState(files, at('2026-12-02T00:00:00Z'), null)).toEqual({ pending: [], changed: false });
  });

  it('lists files saved after the running deployment started', () => {
    const files = [
      { name: '.env', updatedAt: at('2026-12-01T09:00:00Z') },
      { name: 'app.env', updatedAt: at('2026-12-01T10:05:00Z') },
    ];
    expect(envApplyState(files, at('2026-12-01T10:05:00Z'), running)).toEqual({ pending: ['app.env'], changed: true });
  });

  it('treats a save during the run as applied only if it came before the start', () => {
    const files = [{ name: '.env', updatedAt: at('2026-12-01T09:59:30Z') }];
    expect(envApplyState(files, at('2026-12-01T09:59:30Z'), running).changed).toBe(false);
  });

  it('flags a deletion after the start through envChangedAt alone', () => {
    const files = [{ name: '.env', updatedAt: at('2026-11-30T00:00:00Z') }];
    expect(envApplyState(files, at('2026-12-01T11:00:00Z'), running)).toEqual({ pending: [], changed: true });
  });

  it('falls back to createdAt when the run has no start time', () => {
    const files = [{ name: '.env', updatedAt: at('2026-12-01T09:59:30Z') }];
    expect(envApplyState(files, null, { startedAt: null, createdAt: at('2026-12-01T09:59:00Z') }).pending).toEqual(['.env']);
  });

  it('ignores apps that never recorded envChangedAt', () => {
    expect(envApplyState([], undefined, running)).toEqual({ pending: [], changed: false });
  });
});
