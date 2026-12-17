import { describe, expect, it } from '@jest/globals';
import { containersReady, parseComposePs, remote } from './remote-commands';

describe('remote commands', () => {
  it('quotes every value and passes the image through env', () => {
    expect(remote.composeUp(true, 'devpulse/a-b:abc1234-0f0f0f', 'devpulse-a-b', '/opt/devpulse/a/b')).toBe(
      'sudo -n env DEVPULSE_IMAGE=devpulse/a-b:abc1234-0f0f0f docker compose --project-directory /opt/devpulse/a/b -f /opt/devpulse/a/b/compose.yaml -p devpulse-a-b up --detach --remove-orphans',
    );
    expect(remote.build(false, '/tmp/w/src/apps/api/Dockerfile', '/tmp/w/src', 'devpulse/a-b:x', { 'devpulse.service': '1' })).toBe(
      'env DOCKER_BUILDKIT=1 docker build --progress=plain -f /tmp/w/src/apps/api/Dockerfile -t devpulse/a-b:x --label devpulse.service=1 -- /tmp/w/src',
    );
    expect(remote.save(false, 'devpulse/a-b:x')).toContain('docker save devpulse/a-b:x | gzip -1');
  });

  it('parses compose ps in both output formats', () => {
    const lines = '{"Service":"app","State":"running","Health":""}\n{"Service":"redis","State":"running","Health":"healthy"}\n';
    expect(parseComposePs(lines)).toHaveLength(2);
    expect(parseComposePs('[{"Service":"app","State":"running"}]')).toHaveLength(1);
    expect(parseComposePs('')).toEqual([]);
  });

  it('decides when containers are ready or have failed', () => {
    expect(containersReady([{ Service: 'app', State: 'running', Health: '' }]).ready).toBe(true);
    expect(containersReady([{ Service: 'app', State: 'running', Health: 'starting' }])).toMatchObject({ ready: false, failed: false });
    expect(containersReady([{ Service: 'migrate', State: 'exited', ExitCode: 0 }, { Service: 'app', State: 'running' }]).ready).toBe(true);
    expect(containersReady([{ Service: 'app', State: 'exited', ExitCode: 1 }])).toMatchObject({ ready: false, failed: true });
    expect(containersReady([{ Service: 'app', State: 'running', Health: 'unhealthy' }]).failed).toBe(true);
    expect(containersReady([]).ready).toBe(false);
  });
});
