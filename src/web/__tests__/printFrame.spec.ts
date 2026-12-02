import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { sheetPageGeometry } from '@main/services/print/sheetHtml';
import { clampCopies } from '@shared/lib/printPlan';
import { AFTERPRINT_TIMEOUT_MS, printFrame, type PrintFrameJob } from '../print/printFrame';

/**
 * printFrame in Node with small DOM fakes: the hidden iframe must be removed and
 * its blob: URL revoked whatever happens (printed, lost 'afterprint', image that
 * does not decode, print() that throws), or a long event piles up frames and Blobs.
 */

type PrintBehaviour = 'afterprint' | 'silent' | 'throws';
type FakeImage = { decode: () => Promise<void> };

class FakeWindow extends EventTarget {
  readonly print: Mock<() => void>;

  constructor(behaviour: PrintBehaviour) {
    super();
    this.print = vi.fn(() => {
      if (behaviour === 'throws') throw new DOMException('blocked', 'NotAllowedError');
      if (behaviour === 'afterprint') this.dispatchEvent(new Event('afterprint'));
    });
  }
}

class FakeFrame extends EventTarget {
  readonly style = { cssText: '' };
  readonly remove = vi.fn();
  readonly setAttribute = vi.fn();
  tabIndex = 0;
  title = '';
  html = '';
  readonly contentWindow: FakeWindow;
  readonly contentDocument: { images: FakeImage[] };

  constructor(behaviour: PrintBehaviour, images: FakeImage[]) {
    super();
    this.contentWindow = new FakeWindow(behaviour);
    this.contentDocument = { images };
  }

  /** Like a real srcdoc: the document loads asynchronously after it is set. */
  set srcdoc(value: string) {
    this.html = value;
    queueMicrotask(() => this.dispatchEvent(new Event('load')));
  }
}

const decoded = () => ({ decode: vi.fn(async () => undefined) });
const pages = (html: string) => html.split('class="page"').length - 1;

describe('printFrame', () => {
  let frame: FakeFrame;
  let appendChild: Mock<(node: unknown) => void>;
  let revoke: Mock<(url: string) => void>;

  function install(behaviour: PrintBehaviour, images: FakeImage[] = [decoded()]) {
    frame = new FakeFrame(behaviour, images);
    appendChild = vi.fn();
    vi.stubGlobal('document', { createElement: vi.fn(() => frame), body: { appendChild } });
  }

  const job = (copies = 1): PrintFrameJob => ({
    sheet: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    geometry: sheetPageGeometry(1200, 1800, 'portrait'),
    copies
  });

  /** The frame was attached, then removed, and its one blob: URL revoked. */
  function expectCleanedUp() {
    expect(appendChild).toHaveBeenCalledWith(frame);
    expect(frame.remove).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:sheet');
  }

  beforeEach(() => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sheet');
    revoke = vi.fn();
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("prints once, resolves on 'afterprint' and cleans up; the document has clamp(copies) 4x6 pages", async () => {
    install('afterprint');
    await printFrame(job(25));
    expect(frame.contentWindow.print).toHaveBeenCalledTimes(1);
    expect(pages(frame.html)).toBe(clampCopies(25));
    expect(pages(frame.html)).toBe(20);
    expect(frame.html).toContain('@page { size: 4in 6in; margin: 0; }');
    expect(frame.html).toContain('<img src="blob:sheet"');
    expectCleanedUp();
  });

  it("resolves after the guard timeout when 'afterprint' never comes, and cleans up", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    install('silent');
    let settled = false;
    const done = printFrame(job()).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(AFTERPRINT_TIMEOUT_MS - 1);
    expect(frame.contentWindow.print).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    expect(frame.remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(settled).toBe(true);
    expectCleanedUp();
  });

  it('an image that does not decode gives PRINT_RENDER_FAILED, never prints, and cleans up', async () => {
    install('afterprint', [decoded(), { decode: () => Promise.reject(new DOMException('bad', 'EncodingError')) }]);
    await expect(printFrame(job(2))).rejects.toMatchObject({
      code: 'PRINT_RENDER_FAILED',
      userMessage: 'No se pudo preparar la hoja de impresión.'
    });
    expect(frame.contentWindow.print).not.toHaveBeenCalled();
    expectCleanedUp();
  });

  it('a document without images gives PRINT_RENDER_FAILED and cleans up', async () => {
    install('afterprint', []);
    await expect(printFrame(job())).rejects.toMatchObject({ code: 'PRINT_RENDER_FAILED' });
    expect(frame.contentWindow.print).not.toHaveBeenCalled();
    expectCleanedUp();
  });

  it('print() throwing gives PRINT_SEND_FAILED and cleans up', async () => {
    install('throws');
    await expect(printFrame(job())).rejects.toMatchObject({
      code: 'PRINT_SEND_FAILED',
      userMessage: 'Chrome no pudo abrir la impresión.'
    });
    expectCleanedUp();
  });
});
