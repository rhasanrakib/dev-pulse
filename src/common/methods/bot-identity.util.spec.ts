import { isHttpUrl, normalizeSlackEmoji } from './bot-identity.util';

describe('isHttpUrl', () => {
  it('accepts http and https URLs only', () => {
    expect(isHttpUrl('https://cdn.example.com/a.png')).toBe(true);
    expect(isHttpUrl('http://cdn.example.com/a.png')).toBe(true);
    expect(isHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpUrl('not a url')).toBe(false);
  });
});

describe('normalizeSlackEmoji', () => {
  it('wraps bare names and keeps colon form', () => {
    expect(normalizeSlackEmoji('rocket')).toBe(':rocket:');
    expect(normalizeSlackEmoji(' :Rocket: ')).toBe(':rocket:');
    expect(normalizeSlackEmoji('+1')).toBe(':+1:');
    expect(normalizeSlackEmoji('white_check_mark')).toBe(':white_check_mark:');
  });

  it('returns empty string for blank input', () => {
    expect(normalizeSlackEmoji(undefined)).toBe('');
    expect(normalizeSlackEmoji('   ')).toBe('');
  });

  it('returns null for invalid names', () => {
    expect(normalizeSlackEmoji('<!channel>')).toBeNull();
    expect(normalizeSlackEmoji('two words')).toBeNull();
    expect(normalizeSlackEmoji('::')).toBeNull();
  });
});
