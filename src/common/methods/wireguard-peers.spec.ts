import { allocatePeerIp, clientConfigTemplate, parsePeerDump, parseSidecarStatus, peerConfigTemplate, peerNameError } from './wireguard-peers';

const HUB = 'hUbPuBlIcKeYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const P1 = 'pEeR1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const P2 = 'pEeR2AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const HOUR = 60 * 60 * 1000;

describe('allocatePeerIp', () => {
  const now = new Date('2026-12-19T12:00:00Z');

  it('starts after the hub and skips addresses in use', () => {
    expect(allocatePeerIp('10.8.0.0/24', [], now)).toBe('10.8.0.2');
    expect(allocatePeerIp('10.8.0.0/24', [{ wgIp: '10.8.0.2' }, { wgIp: '10.8.0.3' }], now)).toBe('10.8.0.4');
    expect(allocatePeerIp('10.8.0.0/24', [{ wgIp: '10.8.0.3' }], now)).toBe('10.8.0.2');
  });

  it('never reuses an address removed less than 24 hours ago', () => {
    const recent = { wgIp: '10.8.0.2', revokedAt: new Date(now.getTime() - 23 * HOUR) };
    expect(allocatePeerIp('10.8.0.0/24', [recent], now)).toBe('10.8.0.3');
    const old = { wgIp: '10.8.0.2', revokedAt: new Date(now.getTime() - 25 * HOUR) };
    expect(allocatePeerIp('10.8.0.0/24', [old], now)).toBe('10.8.0.2');
    // The same address revoked long ago but now in use again stays taken
    expect(allocatePeerIp('10.8.0.0/24', [old, { wgIp: '10.8.0.2' }], now)).toBe('10.8.0.3');
  });

  it('returns null when the subnet is full, never the broadcast address', () => {
    // /29: network .0, hub .1, peers .2-.6, broadcast .7
    const taken = [2, 3, 4, 5].map((n) => ({ wgIp: `10.9.0.${n}` }));
    expect(allocatePeerIp('10.9.0.0/29', taken, now)).toBe('10.9.0.6');
    expect(allocatePeerIp('10.9.0.0/29', [...taken, { wgIp: '10.9.0.6' }], now)).toBeNull();
  });
});

describe('clientConfigTemplate', () => {
  const base = { address: '10.8.0.5', subnet: '10.8.0.0/24', hubPublicKey: HUB, endpoint: '203.0.113.10', listenPort: 51820 };

  it('split tunnel routes only the network, with keepalive and a key placeholder', () => {
    expect(clientConfigTemplate({ ...base, tunnel: 'split' })).toBe(
      '[Interface]\nPrivateKey = __PRIVATE_KEY__\nAddress = 10.8.0.5/32\n\n[Peer]\n' +
        `PublicKey = ${HUB}\nEndpoint = 203.0.113.10:51820\nAllowedIPs = 10.8.0.0/24\nPersistentKeepalive = 25\n`,
    );
  });

  it('full tunnel routes everything and sets DNS', () => {
    const conf = clientConfigTemplate({ ...base, tunnel: 'full' });
    expect(conf).toContain('AllowedIPs = 0.0.0.0/0');
    expect(conf).toContain('DNS = 1.1.1.1, 1.0.0.1');
  });

  it('refuses a hub without a public key', () => {
    expect(() => clientConfigTemplate({ ...base, hubPublicKey: '', tunnel: 'split' })).toThrow('no public key');
  });
});

describe('parsePeerDump', () => {
  it('reads peers and ignores anything that is not a peer line', () => {
    const out = [
      `${P1} 198.51.100.7:40000 10.8.0.2/32 1766145600 1024 2048`,
      `${P2} (none) 10.8.0.3/32 0 0 0`,
      'garbage line',
      '',
    ].join('\n');
    expect(parsePeerDump(out)).toEqual([
      { publicKey: P1, endpoint: '198.51.100.7:40000', latestHandshake: new Date(1766145600 * 1000), rxBytes: 1024, txBytes: 2048 },
      { publicKey: P2, endpoint: null, latestHandshake: null, rxBytes: 0, txBytes: 0 },
    ]);
  });
});

describe('peerNameError', () => {
  it('needs a short printable name', () => {
    expect(peerNameError('Office laptop')).toBeNull();
    expect(peerNameError('  ')).toMatch(/name/);
    expect(peerNameError('x'.repeat(65))).toMatch(/64/);
    expect(peerNameError('bad\nname')).toMatch(/letters/);
  });
});

describe('peerConfigTemplate', () => {
  const base = { address: '10.8.0.7', subnet: '10.8.0.0/24', hubPublicKey: HUB, endpoint: '203.0.113.10', listenPort: 51820 };

  it('a Server peer: managed marker, no listen port, routes only the subnet, keeps alive', () => {
    const conf = peerConfigTemplate({ ...base, managed: true });
    expect(conf.split('\n')[0]).toBe('# Managed by Dev Pulse. Changes made here are overwritten.');
    expect(conf).toContain('Address = 10.8.0.7/32\nPrivateKey = __DEVPULSE_PRIVATE_KEY__\nSaveConfig = false');
    expect(conf).toContain('Endpoint = 203.0.113.10:51820\nAllowedIPs = 10.8.0.0/24\nPersistentKeepalive = 25');
    expect(conf).not.toContain('ListenPort');
  });

  it('the sidecar: only plain settings, nothing the sidecar would refuse', () => {
    const conf = peerConfigTemplate({ ...base, managed: false });
    expect(conf).not.toMatch(/SaveConfig|PostUp|PreUp|Table|ListenPort/);
    for (const line of conf.split('\n').filter((l) => l && !l.startsWith('#') && !l.startsWith('['))) {
      expect(line).toMatch(/^(Address|PrivateKey|PublicKey|Endpoint|AllowedIPs|PersistentKeepalive) = [A-Za-z0-9.:/+=_, [\]-]+$/);
    }
    expect(peerConfigTemplate({ ...base, endpoint: '2001:db8::1', managed: false })).toContain('Endpoint = [2001:db8::1]:51820');
  });
});

describe('parseSidecarStatus', () => {
  it('reads up, handshake and error', () => {
    expect(parseSidecarStatus('up=1\nhandshake=1766145600\nerror=\nat=1766145605\n')).toEqual({
      up: true, handshake: new Date(1766145600 * 1000), error: null, at: new Date(1766145605 * 1000),
    });
    expect(parseSidecarStatus('up=0\nhandshake=0\nerror=wg-quick up failed\n')).toMatchObject({ up: false, handshake: null, error: 'wg-quick up failed' });
  });
});
