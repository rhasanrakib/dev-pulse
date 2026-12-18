import { attachmentPolicyError, decodeBase64Strict, isBlockedAttachment, normalizeContentType, sanitizeFilename } from './attachment-policy';
import { MAX_ATTACHMENTS } from '../constants/attachment-policy.constants';

describe('sanitizeFilename', () => {
  it('drops directories, control and reserved characters', () => {
    expect(sanitizeFilename('../../etc/pass\u0000wd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\me\\report<1>.pdf')).toBe('report1.pdf');
    expect(sanitizeFilename('  ..hidden   name.txt ')).toBe('hidden name.txt');
    expect(sanitizeFilename('')).toBe('');
  });
});

describe('attachment rules', () => {
  const ok = { filename: 'a.pdf', contentType: 'application/pdf', size: 10 };

  it('blocks executable and script extensions, case-insensitively', () => {
    expect(isBlockedAttachment('setup.EXE')).toBe(true);
    expect(isBlockedAttachment('run.ps1')).toBe(true);
    expect(isBlockedAttachment('invoice.pdf')).toBe(false);
    expect(attachmentPolicyError([{ ...ok, filename: 'x.bat' }], 100)).toMatch(/\.bat/);
  });

  it('enforces count, total size and non-empty files', () => {
    expect(attachmentPolicyError([ok, ok], 20)).toBeNull();
    expect(attachmentPolicyError([ok, ok], 19)).toMatch(/limit/);
    expect(attachmentPolicyError(Array(MAX_ATTACHMENTS + 1).fill(ok), 1e9)).toMatch(/At most/);
    expect(attachmentPolicyError([{ ...ok, size: 0 }], 100)).toMatch(/empty/);
  });

  it('normalises content types', () => {
    expect(normalizeContentType('Application/PDF')).toBe('application/pdf');
    expect(normalizeContentType('text/html; charset=utf-8')).toBe('application/octet-stream');
    expect(normalizeContentType(undefined)).toBe('application/octet-stream');
  });

  it('decodes strict base64 only', () => {
    expect(decodeBase64Strict('aGVsbG8=')?.toString()).toBe('hello');
    expect(decodeBase64Strict('aGVs\nbG8=')?.toString()).toBe('hello');
    expect(decodeBase64Strict('not base64!')).toBeNull();
    expect(decodeBase64Strict('')).toBeNull();
  });
});
