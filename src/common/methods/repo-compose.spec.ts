import { afterAll, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { composeDir, isComposePath, isComposeServiceName, parseReadCompose, planRepoCompose } from './repo-compose';
import { READ_COMPOSE_SCRIPT } from '../../modules/deployments/remote-commands';

const TAG = 'devpulse/school-api:abc1234-a1b2c3';
const LABELS = { 'devpulse.service': 's1', 'devpulse.commit': 'abc' };
const plan = (text: string, service: string | null = null) =>
  planRepoCompose(text, { file: 'docker-compose.yml', service, imageTag: TAG, labels: LABELS });

// Like this repo's own docker-compose.yml
const DEV_PULSE = `name: devrelay

services:
  devrelay:
    build:
      context: .
      target: runtime
      args:
        DOCKER_PORT: \${DOCKER_PORT:-3000}
    image: devrelay:latest
    init: true
    restart: unless-stopped
    env_file:
      - .env
    ports:
      - '\${HOST_PORT:-3000}:\${DOCKER_PORT:-3000}'
    environment:
      # keep in sync with DOCKER_PORT
      PORT: \${DOCKER_PORT:-3000}
`;

describe('planRepoCompose', () => {
  it('runs the one service with build: from the built image, keeping everything else as written', () => {
    const p = plan(DEV_PULSE);
    expect(p.app).toBe('devrelay');
    const run = parse(p.runFile);
    expect(run.services.devrelay.build).toBeUndefined();
    expect(run.services.devrelay.image).toBe('${DEVPULSE_IMAGE}');
    expect(run.services.devrelay.pull_policy).toBe('never');
    expect(p.runFile).toContain("- '${HOST_PORT:-3000}:${DOCKER_PORT:-3000}'");
    expect(p.runFile).toContain('# keep in sync with DOCKER_PORT');
    expect(p.runFile).toContain('init: true');

    const build = parse(p.buildFile!);
    expect(build.services.devrelay.image).toBe(TAG);
    expect(build.services.devrelay.build).toEqual({
      context: '.',
      target: 'runtime',
      args: { DOCKER_PORT: '${DOCKER_PORT:-3000}' },
      labels: LABELS,
    });
  });

  it('keeps scalars exactly as written (no YAML 1.1/1.2 surprises)', () => {
    const p = plan('services:\n  app:\n    build: .\n    ports: [3000:3000]\n    environment:\n      DEBUG: on\n    configs:\n      - source: c\n        mode: 0444\n');
    expect(p.runFile).toContain('3000:3000');
    expect(p.runFile).toContain('DEBUG: on');
    expect(p.runFile).toContain('mode: 0444');
    // A plain build: context becomes a mapping so labels can be added
    expect(parse(p.buildFile!).services.app.build).toEqual({ context: '.', labels: LABELS });
  });

  it('runs services that share the image (a worker) from the built image too, and skips profiled ones', () => {
    const p = plan(`services:
  api:
    build: .
    image: school/api
  worker:
    image: school/api
    command: node worker.js
  test:
    build: .
    profiles: [test]
  redis:
    image: redis:7
`);
    expect(p.app).toBe('api');
    expect(p.sharing).toEqual(['worker']);
    expect(p.dropped).toEqual(['test']);
    const run = parse(p.runFile);
    expect(run.services.worker.image).toBe('${DEVPULSE_IMAGE}');
    expect(run.services.redis.image).toBe('redis:7');
    expect(run.services.test).toBeUndefined();
    // Only the app is in the build copy
    expect(Object.keys(parse(p.buildFile!).services)).toEqual(['api']);
  });

  it('asks which service to deploy when several build images, and leaves the others out', () => {
    const nx = `services:
  api:
    build: { context: ., dockerfile: apps/api/Dockerfile }
    depends_on: [redis, web]
  web:
    build: { context: ., dockerfile: apps/web/Dockerfile }
    links: ["api:backend"]
  redis:
    image: redis:7
`;
    expect(() => plan(nx)).toThrow(/api, web in docker-compose\.yml each build an image/);
    const p = plan(nx, 'api');
    expect(p.dropped).toEqual(['web']);
    const run = parse(p.runFile);
    expect(Object.keys(run.services)).toEqual(['api', 'redis']);
    expect(run.services.api.depends_on).toEqual(['redis']);
    const build = parse(p.buildFile!);
    expect(Object.keys(build.services)).toEqual(['api']);
    expect(build.services.api.depends_on).toBeUndefined();
    expect(build.services.api.build.labels).toEqual(LABELS);
  });

  it('handles depends_on maps and label lists', () => {
    const p = plan(`services:
  api:
    build:
      context: .
      labels: ["team=core"]
    depends_on:
      db: { condition: service_healthy }
      web: { condition: service_started }
  web:
    build: ./web
  db:
    image: postgres:16
`, 'api');
    expect(parse(p.runFile).services.api.depends_on).toEqual({ db: { condition: 'service_healthy' } });
    expect(parse(p.buildFile!).services.api.build.labels).toEqual(['team=core', 'devpulse.service=s1', 'devpulse.commit=abc']);
  });

  it('runs a named service that has no build: from the image built with the Dockerfile setting', () => {
    const p = plan('services:\n  app:\n    image: school/app\n  redis:\n    image: redis\n', 'app');
    expect(p.buildFile).toBeNull();
    expect(parse(p.runFile).services.app.image).toBe('${DEVPULSE_IMAGE}');
  });

  it('explains files it cannot use', () => {
    expect(() => plan('')).toThrow(/is empty/);
    expect(() => plan('services: [')).toThrow(/not valid YAML/);
    expect(() => plan('version: "3"\n')).toThrow(/has no services/);
    expect(() => plan('services:\n  redis:\n    image: redis\n')).toThrow(/No service in docker-compose\.yml has a build: section/);
    expect(() => plan('services:\n  app:\n    build: .\n', 'api')).toThrow(/has no service "api" \(it has app\)/);
    expect(() => plan('x-b: &b\n  build: .\nservices:\n  app:\n    <<: *b\n')).toThrow(/through a YAML merge/);
    expect(() => plan(`services:\n  app:\n    build: .\n    command: "${'x'.repeat(70000)}"\n`)).toThrow(/larger than 64 KB/);
  });

  it('follows merge keys for everything but build:', () => {
    const p = plan('x-common: &common\n  restart: always\nservices:\n  app:\n    <<: *common\n    build: .\n');
    expect(parse(p.runFile, { merge: true }).services.app.restart).toBe('always');
  });
});

describe('compose file settings', () => {
  it('accepts compose paths and service names', () => {
    for (const ok of ['docker-compose.yml', 'compose.yaml', 'apps/api/docker-compose.prod.yml']) expect(isComposePath(ok)).toBe(true);
    for (const bad of ['', '.', '../compose.yml', '/etc/compose.yml', 'compose.json', 'a b.yml', '-x.yml']) expect(isComposePath(bad)).toBe(false);
    for (const ok of ['api', 'web_1', 'app.v2']) expect(isComposeServiceName(ok)).toBe(true);
    for (const bad of ['', '-api', 'a b', 'a;b', 'x'.repeat(64)]) expect(isComposeServiceName(bad)).toBe(false);
  });

  it('reads the marker line', () => {
    expect(parseReadCompose('DEVPULSE_COMPOSE apps/api/compose.yaml\nservices: {}\n')).toEqual({ file: 'apps/api/compose.yaml', text: 'services: {}\n' });
    expect(parseReadCompose('DEVPULSE_COMPOSE ../x.yml\n')).toBeNull();
    expect(parseReadCompose('services: {}')).toBeNull();
    expect(composeDir('docker-compose.yml')).toBe('.');
    expect(composeDir('apps/api/compose.yaml')).toBe('apps/api');
  });
});

describe('read compose script', () => {
  const box = realpathSync(mkdtempSync(join(tmpdir(), 'devpulse-compose-')));
  const repo = join(box, 'src');
  const read = (path = '') => {
    const r = spawnSync('sh', ['-c', READ_COMPOSE_SCRIPT, 'sh', repo, path], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  beforeEach(() => {
    rmSync(repo, { recursive: true, force: true });
    mkdirSync(join(repo, 'apps/api'), { recursive: true });
  });
  afterAll(() => rmSync(box, { recursive: true, force: true }));

  it("finds Docker's file names in Docker's order", () => {
    expect(read().err).toMatch(/No compose\.yaml or docker-compose\.yml/);
    writeFileSync(join(repo, 'docker-compose.yml'), 'services: {a: {}}\n');
    expect(parseReadCompose(read().out)).toEqual({ file: 'docker-compose.yml', text: 'services: {a: {}}\n' });
    writeFileSync(join(repo, 'compose.yaml'), 'services: {b: {}}\n');
    expect(parseReadCompose(read().out)!.file).toBe('compose.yaml');
  });

  it('reads a set path, and only a regular file inside the repo', () => {
    writeFileSync(join(repo, 'apps/api/compose.yml'), 'services: {api: {}}\n');
    expect(parseReadCompose(read('apps/api/compose.yml').out)!.text).toBe('services: {api: {}}\n');
    expect(read('apps/web/compose.yml')).toMatchObject({ code: 3 });

    writeFileSync(join(box, 'secret.yml'), 'password: x\n');
    symlinkSync(join(box, 'secret.yml'), join(repo, 'link.yml'));
    expect(read('link.yml')).toMatchObject({ code: 4, out: '' });
    symlinkSync(box, join(repo, 'up'));
    expect(read('up/secret.yml')).toMatchObject({ code: 4, out: '' });

    writeFileSync(join(repo, 'big.yml'), 'x'.repeat(70000));
    expect(read('big.yml')).toMatchObject({ code: 4, out: '' });
  });
});
