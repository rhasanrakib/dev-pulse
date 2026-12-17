import { describe, expect, it } from '@jest/globals';
import { composeError, defaultCompose } from './compose-file';

describe('compose file', () => {
  it('the default file is valid and binds to localhost', () => {
    const text = defaultCompose(3001, 3000);
    expect(composeError(text)).toBeNull();
    expect(text).toContain('"127.0.0.1:3001:3000"');
    expect(composeError(defaultCompose(null, null))).toBeNull();
  });

  it('accepts sidecars next to the built image', () => {
    expect(
      composeError('services:\n  app:\n    image: $DEVPULSE_IMAGE\n  redis:\n    image: redis:7-alpine\n'),
    ).toBeNull();
  });

  it('explains what is wrong', () => {
    expect(composeError('')).toMatch(/empty/);
    expect(composeError('services: [')).toMatch(/Not valid YAML/);
    expect(composeError('- a\n- b')).toMatch(/mapping/);
    expect(composeError('version: "3"\n')).toMatch(/services/);
    expect(composeError('services:\n  app:\n    image: nginx\n')).toMatch(/DEVPULSE_IMAGE/);
    expect(composeError('services:\n  app:\n    image: ${DEVPULSE_IMAGE}\n    build: .\n')).toMatch(/build server/);
  });
});
