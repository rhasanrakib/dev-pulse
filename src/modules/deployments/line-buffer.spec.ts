import { describe, expect, it } from '@jest/globals';
import { LineBuffer } from './line-buffer';
import { stripAnsi } from '../../common/methods/strip-ansi';

function collect() {
  const out: string[] = [];
  return { out, buffer: new LineBuffer((t) => out.push(t)) };
}

describe('stripAnsi', () => {
  it('removes colours, cursor moves, titles and stray control bytes', () => {
    expect(stripAnsi('\x1b[1;32m#5 DONE\x1b[0m')).toBe('#5 DONE');
    expect(stripAnsi('\x1b[?25l\x1b[2K\x1b[1Gpulling')).toBe('pulling');
    expect(stripAnsi('\x1b]0;user@host: ~\x07prompt')).toBe('prompt');
    expect(stripAnsi('\x1b(Bplain\x07\x08')).toBe('plain');
  });

  it('keeps text, tabs, newlines and non-ASCII characters', () => {
    expect(stripAnsi('a\tb\r\nc ✔ é 日本')).toBe('a\tb\r\nc ✔ é 日本');
  });
});

describe('LineBuffer', () => {
  it('emits whole lines without escape codes', () => {
    const { out, buffer } = collect();
    buffer.push('\x1b[32mone\x1b[0m\ntw');
    buffer.push('o\n');
    expect(out).toEqual(['one\n', 'two\n']);
  });

  it('removes an escape sequence split across chunks', () => {
    const { out, buffer } = collect();
    buffer.push('start \x1b[3');
    buffer.push('2mgreen\x1b');
    buffer.push('[0m end\n');
    expect(out).toEqual(['start green end\n']);
  });

  it('turns lone carriage returns (progress bars) into new lines', () => {
    const { out, buffer } = collect();
    buffer.push('10%\r50%\r100%\n');
    expect(out).toEqual(['10%\n50%\n100%\n']);
  });

  it('drops an unfinished escape sequence on flush', () => {
    const { out, buffer } = collect();
    buffer.push('last line\x1b[3');
    buffer.flush();
    expect(out).toEqual(['last line\n']);
  });
});
