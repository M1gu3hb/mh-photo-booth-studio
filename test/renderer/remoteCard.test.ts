import { describe, it, expect } from 'vitest';
import {
  fallbackPort,
  phonesLabel,
  pickEndpoint,
  REMOTE_FALLBACK_PORTS,
  remoteStartError,
  remoteWarnings
} from '../../src/renderer/lib/remote/remoteCard';
import { REMOTE_DEFAULT_PORT } from '../../src/shared/constants/remote';
import type { RemoteConnectionInfo, RemoteEndpoint } from '../../src/shared/types/remote';

function endpoint(ip: string, iface = 'Wi-Fi'): RemoteEndpoint {
  return {
    ip,
    iface,
    pageUrl: `http://${ip}:41890/`,
    url: `http://${ip}:41890/#pin=123456`,
    qrDataUrl: 'data:image/png;base64,AA'
  };
}

function info(over: Partial<RemoteConnectionInfo> = {}): RemoteConnectionInfo {
  const endpoints = [endpoint('192.168.1.20')];
  return {
    running: true,
    port: 41890,
    pin: '123456',
    addresses: endpoints.map((e) => e.ip),
    endpoints,
    primaryUrl: endpoints[0]?.url ?? null,
    qrDataUrl: endpoints[0]?.qrDataUrl ?? null,
    clients: 0,
    failedAttempts10min: 0,
    lockedAddresses: 0,
    ...over
  };
}

describe('phonesLabel', () => {
  it('reads naturally in Spanish', () => {
    expect(phonesLabel(0)).toBe('Ningún teléfono conectado');
    expect(phonesLabel(1)).toBe('1 teléfono conectado');
    expect(phonesLabel(3)).toBe('3 teléfonos conectados');
  });
});

describe('pickEndpoint', () => {
  const list = [endpoint('192.168.1.20'), endpoint('192.168.137.1', 'Conexión de área local* 2')];

  it('uses the chosen address while it still exists, else the best one', () => {
    expect(pickEndpoint(list, '192.168.137.1')?.ip).toBe('192.168.137.1');
    expect(pickEndpoint(list, '10.0.0.5')?.ip).toBe('192.168.1.20');
    expect(pickEndpoint(list, null)?.ip).toBe('192.168.1.20');
    expect(pickEndpoint([], '192.168.1.20')).toBeNull();
  });
});

describe('remoteWarnings', () => {
  it('nothing to say on a clean run, and nothing while stopped', () => {
    expect(remoteWarnings(info())).toEqual([]);
    expect(remoteWarnings(info({ running: false, lockedAddresses: 2, addresses: [], endpoints: [] }))).toEqual([]);
  });

  it('no LAN address: the phone cannot reach the PC', () => {
    const warnings = remoteWarnings(info({ addresses: [], endpoints: [], primaryUrl: null, qrDataUrl: null }));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.tone).toBe('danger');
    expect(warnings[0]?.text).toMatch(/misma red/);
  });

  it('locked devices are a danger warning that suggests changing the PIN', () => {
    const [first] = remoteWarnings(info({ lockedAddresses: 1, failedAttempts10min: 6 }));
    expect(first?.tone).toBe('danger');
    expect(first?.text).toMatch(/1 equipo bloqueado/);
    expect(first?.text).toMatch(/6 intentos/);
    expect(first?.text).toMatch(/Desactivar/);
  });

  it('failed PINs without a lockout are a softer warning', () => {
    const [first] = remoteWarnings(info({ failedAttempts10min: 1 }));
    expect(first).toEqual({ tone: 'warning', text: '1 intento de PIN incorrecto en los últimos 10 minutos.' });
  });

  it('warns when the phone limit is reached', () => {
    const warnings = remoteWarnings(info({ clients: 3 }));
    expect(warnings.map((w) => w.text).join(' ')).toMatch(/máximo de 3 teléfonos/);
  });
});

describe('remoteStartError', () => {
  it('keeps the friendly message + action, and offers another port for a busy or reserved port', () => {
    expect(
      remoteStartError({
        code: 'REMOTE_PORT_BUSY',
        userMessage: 'El puerto 41890 está ocupado',
        action: 'Cierra el programa que usa ese puerto.'
      })
    ).toEqual({
      title: 'El puerto 41890 está ocupado',
      action: 'Cierra el programa que usa ese puerto.',
      canTryOtherPort: true
    });
    const denied = remoteStartError({ code: 'REMOTE_PORT_DENIED', userMessage: 'Windows no permite', action: 'Reinicia' });
    expect(denied.canTryOtherPort).toBe(true);
    const other = remoteStartError({ code: 'REMOTE_START_FAILED', userMessage: 'No se pudo', action: 'Reintenta' });
    expect(other.canTryOtherPort).toBe(false);
  });
});

describe('fallbackPort', () => {
  it('never retries the default port and cycles through valid, distinct ports', () => {
    const tried = [0, 1, 2, 3, 4].map(fallbackPort);
    expect(new Set(tried).size).toBe(REMOTE_FALLBACK_PORTS.length);
    for (const port of tried) {
      expect(port).not.toBe(REMOTE_DEFAULT_PORT);
      expect(port).toBeGreaterThanOrEqual(1024);
      expect(port).toBeLessThanOrEqual(65535);
    }
    expect(fallbackPort(REMOTE_FALLBACK_PORTS.length)).toBe(fallbackPort(0));
    expect(fallbackPort(-1)).toBe(REMOTE_FALLBACK_PORTS[REMOTE_FALLBACK_PORTS.length - 1]);
  });
});
