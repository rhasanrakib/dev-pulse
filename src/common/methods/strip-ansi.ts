/**
 * Terminal control sequences that programs print for colour, cursor moves and
 * window titles (Docker's progress output, coloured app logs). A log view is
 * plain text, so they are removed instead of showing up as stray characters.
 */
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g; // ESC ] … BEL / ESC \  (titles, links)
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g; // ESC [ … final byte  (colours, cursor, erase)
const OTHER_ESC = /\x1b[ -/]*[0-~]/g; // ESC ( B, ESC 7, ESC =, …
// C0 controls and DEL, except tab, newline and carriage return
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;
const LONE_ESC = /\x1b/g;

/** An escape sequence cut off at the end of a chunk, to be finished by the next one. */
const UNFINISHED_AT_END = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[ -/]*)$/;
const MAX_UNFINISHED = 256;

export function stripAnsi(text: string): string {
  if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return text;
  return text
    .replace(OSC, '')
    .replace(CSI, '')
    .replace(OTHER_ESC, '')
    .replace(LONE_ESC, '')
    .replace(CONTROL, '');
}

/**
 * Splits off an escape sequence that is still incomplete at the end of
 * `text`, so a sequence split across two chunks is removed whole.
 */
export function splitUnfinishedEscape(text: string): [complete: string, unfinished: string] {
  const m = UNFINISHED_AT_END.exec(text);
  if (!m || m[0].length > MAX_UNFINISHED) return [text, ''];
  return [text.slice(0, m.index), m[0]];
}
