import { isE164, isEmailAddress, normalizePhone, parseAddressList } from './address-list';

describe('parseAddressList', () => {
  it('splits on commas, semicolons and newlines, trimming and de-duplicating', () => {
    expect(parseAddressList('a@x.io, b@x.io;\nc@x.io,,a@x.io')).toEqual(['a@x.io', 'b@x.io', 'c@x.io']);
    expect(parseAddressList(['a@x.io', 'b@x.io, c@x.io'])).toEqual(['a@x.io', 'b@x.io', 'c@x.io']);
    expect(parseAddressList(undefined)).toEqual([]);
  });
});

describe('phone numbers', () => {
  it('accepts E.164 after removing typing separators', () => {
    expect(isE164(normalizePhone('+880 1711-000 000'))).toBe(true);
    expect(isE164('01711000000')).toBe(false);
    expect(isE164('+0123456789')).toBe(false);
  });
});

describe('isEmailAddress', () => {
  it('accepts ordinary addresses and rejects header-injection shapes', () => {
    expect(isEmailAddress('ops.team+alerts@school-a.edu.bd')).toBe(true);
    expect(isEmailAddress('a@b')).toBe(false);
    expect(isEmailAddress('a@b.com\r\nBcc: x@y.com')).toBe(false);
    expect(isEmailAddress('"Name" <a@b.com>')).toBe(false);
  });
});
