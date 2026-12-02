import type { NetworkInterfaceInfo } from 'node:os';
import { describe, it, expect } from 'vitest';
import { pairingUrl, pageUrl, pickLanAddresses } from '../../src/main/services/remote/network';
import { isAllowedOrigin, maskAddress, normalizeAddress, validHost } from '../../src/main/services/remote/httpRoutes';

function v4(address: string, internal = false): NetworkInterfaceInfo {
  return { address, netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal, cidr: null };
}

describe('pickLanAddresses', () => {
  it('prefers Wi-Fi, then Ethernet, and drops virtual, link-local and loopback adapters', () => {
    const picked = pickLanAddresses({
      'vEthernet (Default Switch)': [v4('172.25.160.1')],
      'VirtualBox Host-Only Network': [v4('192.168.56.1')],
      'Loopback Pseudo-Interface 1': [v4('127.0.0.1', true)],
      Ethernet: [v4('169.254.10.20'), v4('10.0.0.15')],
      'Wi-Fi': [v4('192.168.1.34')],
      'Conexión de área local* 10': [v4('192.168.137.1')]
    });
    expect(picked.map((a) => a.ip)).toEqual(['192.168.1.34', '10.0.0.15', '192.168.137.1']);
    expect(picked[0]?.iface).toBe('Wi-Fi');
  });

  it('returns nothing without a usable adapter', () => {
    expect(pickLanAddresses({ 'vEthernet (WSL)': [v4('172.20.0.1')] })).toEqual([]);
    expect(pickLanAddresses({})).toEqual([]);
  });

  it('builds the http page URL and the pairing URL with the PIN in the fragment', () => {
    expect(pageUrl('192.168.1.34', 41890)).toBe('http://192.168.1.34:41890/');
    expect(pairingUrl('192.168.1.34', 41890, '012345')).toBe('http://192.168.1.34:41890/#pin=012345');
  });
});

describe('Host / Origin validation', () => {
  it('accepts IP literals and localhost on our port only', () => {
    expect(validHost('192.168.1.34:41890', 41890)).toBe('192.168.1.34:41890');
    expect(validHost('127.0.0.1:41890', 41890)).toBe('127.0.0.1:41890');
    expect(validHost('LOCALHOST:41890', 41890)).toBe('localhost:41890');
    expect(validHost('[::1]:41890', 41890)).toBe('[::1]:41890');
  });

  it('rejects DNS names (rebinding), other ports and malformed hosts', () => {
    for (const host of [
      'evil.example:41890',
      'photobooth.local:41890',
      '192.168.1.34:80',
      '192.168.1.34',
      '999.1.1.1:41890',
      '1.2.3:41890',
      '',
      undefined
    ]) {
      expect(validHost(host, 41890)).toBeNull();
    }
  });

  it('lets only our own page open the WebSocket from a browser', () => {
    expect(isAllowedOrigin('http://192.168.1.34:41890', '192.168.1.34:41890')).toBe(true);
    expect(isAllowedOrigin(undefined, '192.168.1.34:41890')).toBe(true);
    expect(isAllowedOrigin('http://evil.example', '192.168.1.34:41890')).toBe(false);
    expect(isAllowedOrigin('https://192.168.1.34:41890', '192.168.1.34:41890')).toBe(false);
    expect(isAllowedOrigin('null', '192.168.1.34:41890')).toBe(false);
  });

  it('normalizes and masks client addresses for logs', () => {
    expect(normalizeAddress('::ffff:192.168.1.20')).toBe('192.168.1.20');
    expect(normalizeAddress(undefined)).toBe('unknown');
    expect(maskAddress('192.168.1.20')).toBe('192.168.1.*');
    expect(maskAddress('::1')).toBe('LAN');
  });
});
