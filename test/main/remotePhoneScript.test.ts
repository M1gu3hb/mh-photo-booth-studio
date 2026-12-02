import { Script, createContext } from 'node:vm';
import { describe, it, expect } from 'vitest';
import { renderPhonePage } from '../../src/main/services/remote/phonePage';
import { PHONE_JS } from '../../src/main/services/remote/phoneScript';

/**
 * PHONE_JS is a string constant, so typecheck and lint never see it as code.
 * These tests parse it and run it against a tiny fake DOM built from the real
 * page markup, with a fake WebSocket and timers that never fire on their own.
 */

const PIN_KEY = 'pbs-remote-pin';
const QR = 'data:image/png;base64,QUFB';

type Listener = (ev: Record<string, unknown>) => void;

class FakeElement {
  className = '';
  textContent = '';
  disabled: boolean;
  hidden: boolean;
  value = '';
  readonly classes = new Set<string>();
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();
  readonly classList = {
    add: (name: string): void => {
      this.classes.add(name);
    },
    remove: (name: string): void => {
      this.classes.delete(name);
    },
    toggle: (name: string, force?: boolean): boolean => {
      const on = force ?? !this.classes.has(name);
      if (on) this.classes.add(name);
      else this.classes.delete(name);
      return on;
    },
    contains: (name: string): boolean => this.classes.has(name)
  };

  constructor(attrs: Map<string, string>) {
    for (const [name, value] of attrs) this.attrs.set(name, value);
    this.hidden = attrs.has('hidden');
    this.disabled = attrs.has('disabled');
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }

  fire(type: string, ev: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn({ preventDefault: () => undefined, ...ev });
  }
}

class FakeSocket {
  readyState = 0;
  readonly sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;

  constructor(
    readonly url: string,
    registry: FakeSocket[]
  ) {
    registry.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  deliver(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }

  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }

  lastSent(): Record<string, unknown> {
    return JSON.parse(this.sent[this.sent.length - 1] ?? 'null') as Record<string, unknown>;
  }
}

/** Every element of the real page that has an id, plus the [data-cmd] buttons in order. */
function parsePage(): { byId: Map<string, FakeElement>; buttons: FakeElement[] } {
  const byId = new Map<string, FakeElement>();
  const buttons: FakeElement[] = [];
  for (const tag of renderPhonePage().matchAll(/<([a-z][a-z0-9]*)\s([^>]*)>/g)) {
    const attrs = new Map<string, string>();
    for (const attr of (tag[2] ?? '').matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs.set(attr[1] ?? '', attr[2] ?? '');
    const id = attrs.get('id');
    if (!id && !attrs.has('data-cmd')) continue;
    const el = new FakeElement(attrs);
    if (id) byId.set(id, el);
    if (attrs.has('data-cmd')) buttons.push(el);
  }
  return { byId, buttons };
}

interface Page {
  el: (id: string) => FakeElement;
  sockets: FakeSocket[];
  storage: Map<string, string>;
  replaced: string[];
}

function loadPage(hash: string): Page {
  const { byId, buttons } = parsePage();
  const sockets: FakeSocket[] = [];
  const storage = new Map<string, string>();
  const replaced: string[] = [];
  const location = { hash, host: '192.168.1.10:41890', pathname: '/' };
  let timerId = 0;
  const timer = (): number => (timerId += 1);
  const sandbox: Record<string, unknown> = {
    document: {
      visibilityState: 'visible',
      getElementById: (id: string) => byId.get(id) ?? null,
      querySelectorAll: (selector: string) => (selector === '[data-cmd]' ? buttons : []),
      addEventListener: () => undefined
    },
    location,
    history: {
      replaceState: (_state: unknown, _title: string, url: string) => {
        replaced.push(url);
        location.hash = '';
      }
    },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, String(value)),
      removeItem: (key: string) => storage.delete(key)
    },
    navigator: {},
    addEventListener: () => undefined,
    WebSocket: class extends FakeSocket {
      constructor(url: string) {
        super(url, sockets);
      }
    },
    setTimeout: timer,
    setInterval: timer,
    clearTimeout: () => undefined,
    clearInterval: () => undefined
  };
  sandbox['window'] = sandbox;
  new Script(PHONE_JS, { filename: 'phoneScript.js' }).runInContext(createContext(sandbox));
  return {
    el: (id) => {
      const found = byId.get(id);
      if (!found) throw new Error(`no #${id} in the page`);
      return found;
    },
    sockets,
    storage,
    replaced
  };
}

function idlePhoto(): Record<string, unknown> {
  return {
    phase: 'idle',
    photoIndex: 0,
    photoCount: 3,
    countdown: null,
    poseText: '',
    autoMode: false,
    eventName: 'Boda',
    folio: null,
    publishStatus: 'idle',
    printStatus: 'idle'
  };
}

/** Loads the page from a pairing QR and completes the PIN handshake. */
function pairedPage(): { page: Page; ws: FakeSocket } {
  const page = loadPage('#pin=123456');
  const ws = page.sockets[0];
  if (!ws) throw new Error('the page opened no WebSocket');
  ws.open();
  ws.deliver({ type: 'hello', ok: true, protocol: 1, venue: 'Jardines' });
  ws.deliver({ type: 'state', snapshot: { photo: idlePhoto(), video: null, screens: { photo: true, video: false } } });
  return { page, ws };
}

describe('phone remote script', () => {
  it('is valid JavaScript', () => {
    expect(() => new Script(PHONE_JS, { filename: 'phoneScript.js' })).not.toThrow();
  });

  it('keeps the PIN from #pin=, cleans the address bar and authenticates over /ws', () => {
    const page = loadPage('#pin=123456');
    expect(page.storage.get(PIN_KEY)).toBe('123456');
    expect(page.replaced).toEqual(['/']);
    expect(page.sockets).toHaveLength(1);
    const ws = page.sockets[0] as FakeSocket;
    expect(ws.url).toBe('ws://192.168.1.10:41890/ws');
    ws.open();
    expect(ws.lastSent()).toEqual({ type: 'auth', pin: '123456', protocol: 1 });
  });

  it('asks for the PIN and opens no socket when the page has none', () => {
    const page = loadPage('');
    expect(page.sockets).toHaveLength(0);
    expect(page.el('pinCard').hidden).toBe(false);
  });

  it('enables Tomar foto in idle and sends the command with an id until the PC acks', () => {
    const { page, ws } = pairedPage();
    expect(page.el('conn').textContent).toBe('Conectado');
    expect(page.el('venue').textContent).toBe('Jardines');
    expect(page.el('btnStart').disabled).toBe(false);
    expect(page.el('btnPrint').disabled).toBe(true);

    page.el('btnStart').fire('click');
    const command = ws.lastSent();
    expect(command['type']).toBe('command');
    expect(command['command']).toBe('photo.start');
    expect(String(command['id'])).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(page.el('btnStart').disabled).toBe(true); // locked until the ack
    ws.deliver({ type: 'ack', id: command['id'], ok: true });
    expect(page.el('btnStart').disabled).toBe(false);
  });

  it('shows the last guest only while connected and forgets it when the PC stops the server', () => {
    const { page, ws } = pairedPage();
    ws.deliver({ type: 'guest', guest: { kind: 'photo', folio: 'A-001', qrDataUrl: QR } });
    expect(page.el('guestCard').hidden).toBe(false);
    expect(page.el('guestQr').getAttribute('src')).toBe(QR);
    expect(page.el('btnQrBig').hidden).toBe(false);

    ws.drop(4010);
    expect(page.el('guestCard').hidden).toBe(true);
    expect(page.el('conn').textContent).toBe('Control remoto desactivado en la PC');
  });

  it('hides the guest during a connection blip (the PC re-sends the current one)', () => {
    const { page, ws } = pairedPage();
    ws.deliver({ type: 'guest', guest: { kind: 'photo', folio: 'A-001', qrDataUrl: QR } });
    ws.drop(1006);
    expect(page.el('guestCard').hidden).toBe(true);
  });

  it('asks for the new PIN when a PIN that worked is rejected after a reactivation', () => {
    const { page, ws } = pairedPage();
    ws.drop(4001);
    expect(page.el('pinCard').hidden).toBe(false);
    expect(page.el('pinError').textContent).toMatch(/El PIN cambió/);
    expect(page.storage.has(PIN_KEY)).toBe(false);
  });
});
