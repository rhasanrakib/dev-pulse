const MAX_PARTIAL = 8192;

/**
 * Collects streamed output into whole lines before handing them on, so a
 * secret split across two chunks is still masked. A very long line without
 * a newline is passed on once it reaches 8 KB.
 */
export class LineBuffer {
  private partial = '';

  constructor(private readonly emit: (text: string) => void) {}

  push(chunk: string) {
    const text = this.partial + chunk.replace(/\r(?!\n)/g, '\n');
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
  }
}
