import { splitUnfinishedEscape, stripAnsi } from '../../common/methods/strip-ansi';

const MAX_PARTIAL = 8192;

/**
 * Collects streamed output into whole lines before handing them on, so a
 * secret split across two chunks is still masked. A very long line without
 * a newline is passed on once it reaches 8 KB. Terminal escape sequences
 * (colours, cursor moves) are removed first, even when one is split across
 * chunks, so they neither show as stray characters nor hide a secret from
 * the mask.
 */
export class LineBuffer {
  private partial = '';
  private unfinishedEscape = '';

  constructor(private readonly emit: (text: string) => void) {}

  push(chunk: string) {
    const [complete, unfinished] = splitUnfinishedEscape(this.unfinishedEscape + chunk);
    this.unfinishedEscape = unfinished;
    const text = this.partial + stripAnsi(complete).replace(/\r(?!\n)/g, '\n');
    const lastNl = text.lastIndexOf('\n');
    if (lastNl === -1) {
      this.partial = text;
    } else {
      this.emit(text.slice(0, lastNl + 1));
      this.partial = text.slice(lastNl + 1);
    }
    if (this.partial.length > MAX_PARTIAL) {
      this.emit(this.partial);
      this.partial = '';
    }
  }

  flush() {
    if (this.partial) this.emit(`${this.partial}\n`);
    this.partial = '';
    this.unfinishedEscape = '';
  }
}
