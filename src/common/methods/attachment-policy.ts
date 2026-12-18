import { MAX_FILENAME_LENGTH, BLOCKED_ATTACHMENT_EXTENSIONS, MAX_ATTACHMENTS } from '../constants/attachment-policy.constants';
import type { AttachmentMeta } from '../interfaces/attachment-policy.interface';

/**
 * Strips directories, control and path characters, and collapses
 * whitespace. Returns '' when nothing usable is left.
 */
export function sanitizeFilename(raw: string): string {
  const base = String(raw ?? '').split(/[\\/]/).pop() ?? '';
  return base
    .replace(/[\u0000-\u001f\u007f"<>:|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, MAX_FILENAME_LENGTH);
}

export function attachmentExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot === -1 ? '' : filename.slice(dot + 1).toLowerCase();
}

export function isBlockedAttachment(filename: string): boolean {
  return BLOCKED_ATTACHMENT_EXTENSIONS.includes(attachmentExtension(filename));
}

/** `type/subtype`, else the generic binary type. */
export function normalizeContentType(raw: string | undefined): string {
  const value = String(raw ?? '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(value)
    ? value
    : 'application/octet-stream';
}

/**
 * Returns the first rule an attachment set breaks, or null. Filenames must
 * already be sanitised.
 */
export function attachmentPolicyError(
  attachments: AttachmentMeta[],
  maxTotalBytes: number,
): string | null {
  if (attachments.length > MAX_ATTACHMENTS) {
    return `At most ${MAX_ATTACHMENTS} attachments are allowed`;
  }
  let total = 0;
  for (const a of attachments) {
    if (!a.filename) return 'Every attachment needs a filename';
    if (isBlockedAttachment(a.filename)) {
      return `Attachment "${a.filename}" is not allowed: ".${attachmentExtension(a.filename)}" files can run code`;
    }
    if (a.size <= 0) return `Attachment "${a.filename}" is empty`;
    total += a.size;
  }
  if (total > maxTotalBytes) {
    return `Attachments total ${total} bytes, over the ${maxTotalBytes}-byte limit`;
  }
  return null;
}

/** Strict base64 (standard alphabet, padded or not, whitespace allowed). */
export function decodeBase64Strict(content: string): Buffer | null {
  const compact = String(content ?? '').replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) {
    return null;
  }
  return Buffer.from(compact, 'base64');
}
