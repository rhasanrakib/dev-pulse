import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse } from 'dotenv';
import { envFlag, validateEnvironment } from './env.validation';

describe('envFlag', () => {
  it.each([
    ['true', true], ['TRUE', true], ['1', true], ['on', true], ['yes', true],
    ['false', false], ['False', false], ['0', false], ['off', false], [' no ', false],
  ])('reads %p as %p', (raw, want) => {
    expect(envFlag(raw, !want)).toBe(want);
  });

  it('falls back when unset or blank', () => {
    expect(envFlag(undefined, true)).toBe(true);
    expect(envFlag('', false)).toBe(false);
    expect(envFlag('  ', true)).toBe(true);
  });

  it('leaves anything else as text, for @IsBoolean to refuse', () => {
    expect(envFlag('maybe', false)).toBe('maybe');
  });
});

describe('validateEnvironment boolean flags', () => {
  // A complete, valid environment: the example file, with a real key
  const base = {
    ...parse(fs.readFileSync(path.join(__dirname, '../../../.env.example'))),
    ENCRYPTION_KEY: 'a'.repeat(64),
  };
  const env = (extra: Record<string, string | undefined>) => {
    const out: Record<string, string> = { ...base };
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) delete out[k];
      else out[k] = v;
    }
    return out;
  };

  it('reads ALLOW_CUSTOM_WEBHOOK_HOSTS=false as false, so production starts', () => {
    const config = validateEnvironment(env({ NODE_ENV: 'production', ALLOW_CUSTOM_WEBHOOK_HOSTS: 'false' }));
    expect(config.ALLOW_CUSTOM_WEBHOOK_HOSTS).toBe(false);
  });

  it('still refuses ALLOW_CUSTOM_WEBHOOK_HOSTS=true in production', () => {
    expect(() => validateEnvironment(env({ NODE_ENV: 'production', ALLOW_CUSTOM_WEBHOOK_HOSTS: 'true' }))).toThrow(
      'ALLOW_CUSTOM_WEBHOOK_HOSTS cannot be set to true in production',
    );
  });

  it('allows ALLOW_CUSTOM_WEBHOOK_HOSTS=true outside production, and defaults it to false', () => {
    expect(validateEnvironment(env({ NODE_ENV: 'development', ALLOW_CUSTOM_WEBHOOK_HOSTS: 'true' })).ALLOW_CUSTOM_WEBHOOK_HOSTS).toBe(true);
    expect(validateEnvironment(env({ ALLOW_CUSTOM_WEBHOOK_HOSTS: undefined })).ALLOW_CUSTOM_WEBHOOK_HOSTS).toBe(false);
  });

  it('reads TWO_FACTOR_ENABLED, on unless turned off', () => {
    expect(validateEnvironment(env({ TWO_FACTOR_ENABLED: 'false' })).TWO_FACTOR_ENABLED).toBe(false);
    expect(validateEnvironment(env({ TWO_FACTOR_ENABLED: 'true' })).TWO_FACTOR_ENABLED).toBe(true);
    expect(validateEnvironment(env({ TWO_FACTOR_ENABLED: undefined })).TWO_FACTOR_ENABLED).toBe(true);
  });

  it('refuses a flag that is neither true nor false', () => {
    expect(() => validateEnvironment(env({ TWO_FACTOR_ENABLED: 'maybe' }))).toThrow('TWO_FACTOR_ENABLED must be a boolean value');
  });
});
