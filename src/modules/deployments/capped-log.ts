/**
 * A text log capped at `maxBytes`: it keeps the first quarter and the most
 * recent three quarters, and notes how much of the middle was cut. Both
 * the start (clone, setup) and the end (the error) of a build matter.
 */
export class CappedLog {
  private head = '';
  private tail = '';
  private cut = 0;
  private readonly headMax: number;
  private readonly tailMax: number;

  constructor(maxBytes: number) {
    this.headMax = Math.floor(maxBytes / 4);
    this.tailMax = maxBytes - this.headMax;
  }

  get truncated(): boolean {
    return this.cut > 0;
  }

  append(text: string) {
    if (this.cut === 0 && this.head.length + text.length <= this.headMax) {
      this.head += text;
      return;
    }
    if (this.cut === 0 && this.head.length < this.headMax) {
      const room = this.headMax - this.head.length;
      this.head += text.slice(0, room);
      text = text.slice(room);
    }
    this.tail += text;
    if (this.tail.length > this.tailMax) {
      // Cut at a line break so the tail starts with a whole line
      let drop = this.tail.length - this.tailMax;
      const nl = this.tail.indexOf('\n', drop);
      if (nl !== -1 && nl - drop < 4096) drop = nl + 1;
      this.cut += drop;
      this.tail = this.tail.slice(drop);
    }
  }

  toString(): string {
    if (this.cut === 0) return this.head + this.tail;
    return `${this.head}\n… ${this.cut.toLocaleString('en-US')} characters cut …\n${this.tail}`;
  }
}
