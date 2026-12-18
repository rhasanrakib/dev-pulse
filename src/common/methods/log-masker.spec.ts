import { describe, expect, it } from '@jest/globals';
import { envKeys, envValues, LogMasker } from './log-masker';
import { MASK } from '../constants/log-masker.constants';

describe('LogMasker', () => {
  const env = `# comment\nDB_PASSWORD="s3cret-pass"\nexport API=abcdef123\nSHORT=abc\nEMPTY=\n`;

  it('reads env values and keys', () => {
    expect(envValues(env)).toEqual(['s3cret-pass', 'abcdef123', 'abc']);
    expect(envKeys(env)).toEqual(['DB_PASSWORD', 'API', 'SHORT', 'EMPTY']);
  });

  it('masks values of 6+ characters and private keys', () => {
    const m = new LogMasker(envValues(env));
    expect(m.mask('connecting with s3cret-pass and abcdef123 and abc')).toBe(`connecting with ${MASK} and ${MASK} and abc`);
    expect(m.mask('a -----BEGIN OPENSSH PRIVATE KEY-----\nxyz\n-----END OPENSSH PRIVATE KEY----- b')).toBe(`a ${MASK} b`);
  });

  it('masks the longer secret first', () => {
    const m = new LogMasker(['secret', 'secret-long']);
    expect(m.mask('x secret-long y secret')).toBe(`x ${MASK} y ${MASK}`);
  });
});
