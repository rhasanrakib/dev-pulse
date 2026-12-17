import { describe, expect, it } from '@jest/globals';
import { CappedLog } from './capped-log';

describe('CappedLog', () => {
  it('keeps everything under the cap', () => {
    const log = new CappedLog(1000);
    log.append('a\n');
    log.append('b\n');
    expect(log.toString()).toBe('a\nb\n');
    expect(log.truncated).toBe(false);
  });

  it('keeps the start and the end and marks the cut', () => {
    const log = new CappedLog(400);
    for (let i = 0; i < 200; i++) log.append(`line ${i}\n`);
    const text = log.toString();
    expect(log.truncated).toBe(true);
    expect(text.startsWith('line 0\nline 1\n')).toBe(true);
    expect(text.endsWith('line 199\n')).toBe(true);
    expect(text).toMatch(/… [\d,]+ characters cut …/);
    expect(text.length).toBeLessThan(400 + 60);
  });
});
