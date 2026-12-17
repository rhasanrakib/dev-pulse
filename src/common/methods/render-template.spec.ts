import {
  renderTemplate,
  templatePlaceholders,
  unknownPlaceholders,
} from './render-template';

describe('renderTemplate', () => {
  const vars = { to: '+8801711000000', message: 'Hi & bye', 'secret.API_KEY': 'k=1' };

  it('replaces known placeholders, leaving literal braces and unknown names', () => {
    expect(renderTemplate('{to}|{secret.API_KEY}|{nope}|{ x }', vars)).toBe(
      '+8801711000000|k=1|{nope}|{ x }',
    );
  });

  it('encodes values (not the template) with the given encoder', () => {
    expect(
      renderTemplate('https://gw.example/send?to={to}&msg={message}', vars, encodeURIComponent),
    ).toBe('https://gw.example/send?to=%2B8801711000000&msg=Hi%20%26%20bye');
  });

  it('lists placeholders once, in order, and finds unknown ones', () => {
    expect(templatePlaceholders('{to}{message}{to}{secret.X}')).toEqual(['to', 'message', 'secret.X']);
    expect(unknownPlaceholders('{to}{secret.X}{sender}', ['to', 'secret.Y'])).toEqual(['secret.X', 'sender']);
  });
});
