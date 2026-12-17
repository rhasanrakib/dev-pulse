import { formatSlackPayload } from './slack.formatter';

const payload = { title: 'Deploy', message: 'ok' };

describe('formatSlackPayload bot identity', () => {
  it('sends no sender overrides without config', () => {
    const body = formatSlackPayload(payload);
    expect(body).not.toHaveProperty('username');
    expect(body).not.toHaveProperty('icon_url');
    expect(body).not.toHaveProperty('icon_emoji');
  });

  it('sets username and icon_emoji', () => {
    const body = formatSlackPayload(payload, {
      username: 'Deploy Bot',
      iconEmoji: ':rocket:',
    });
    expect(body).toMatchObject({ username: 'Deploy Bot', icon_emoji: ':rocket:' });
  });

  it('prefers icon_url over icon_emoji and truncates long usernames', () => {
    const body = formatSlackPayload(payload, {
      username: 'x'.repeat(100),
      iconUrl: 'https://cdn.example.com/a.png',
      iconEmoji: ':rocket:',
    });
    expect(body.icon_url).toBe('https://cdn.example.com/a.png');
    expect(body).not.toHaveProperty('icon_emoji');
    expect(body.username).toHaveLength(80);
  });

  it('ignores Discord avatarUrl', () => {
    const body = formatSlackPayload(payload, {
      avatarUrl: 'https://cdn.example.com/d.png',
    });
    expect(body).not.toHaveProperty('icon_url');
  });
});
