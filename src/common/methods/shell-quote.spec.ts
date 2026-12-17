import { execFileSync } from 'node:child_process';
import { describe, expect, it } from '@jest/globals';
import { cmd, shq, writeFileCmd } from './shell-quote';

/** Runs `printf '%s\n' <quoted args>` in a real sh and returns the args it saw. */
function roundTrip(args: string[]): string[] {
  const out = execFileSync('sh', ['-c', `printf '%s\\n' ${args.map(shq).join(' ')}`], { encoding: 'utf8' });
  return out.split('\n').slice(0, -1);
}

describe('shq / cmd', () => {
  const hostile = [
    "'; echo INJECTED #",
    '$(echo INJECTED)',
    '`echo INJECTED`',
    'a b\tc',
    'line1\nline2',
    '"double" and \'single\'',
    '--flag=$HOME',
    '*',
    '&& echo hi',
    '',
    'plain-safe_value.1',
  ];

  it('passes every hostile string through sh unchanged', () => {
    for (const s of hostile) {
      expect(roundTrip([s]).join('\n')).toBe(s);
    }
  });

  it('keeps arguments separate', () => {
    expect(roundTrip(['a b', 'c'])).toEqual(['a b', 'c']);
  });

  it('leaves simple words unquoted and quotes the rest', () => {
    expect(cmd(['git', 'clone', '--branch', 'feature/x'])).toBe('git clone --branch feature/x');
    expect(shq("it's")).toBe(`'it'\\''s'`);
  });

  it('refuses NUL bytes and empty commands', () => {
    expect(() => shq('a\0b')).toThrow();
    expect(() => cmd([])).toThrow();
  });

  it('writeFileCmd keeps the path as a separate argument', () => {
    const c = writeFileCmd("/tmp/x'; echo INJECTED", '600', true);
    expect(c.startsWith('sudo -n sh -c ')).toBe(true);
    expect(c).toContain(`'/tmp/x'\\''; echo INJECTED'`);
  });
});
