import { AppError } from '@shared/errors/appError';
import type { WebConfig, WebConnectionStatus } from '@shared/types/web';
import { FETCH_TIMEOUT_MS } from '../config';

/**
 * Client of the frozen folio website, ALWAYS through the PWA's own origin: every
 * request goes to `/api${path}` (vercel.json rewrites it to the website), never to
 * `${siteUrl}`, so there is no CORS and the key only travels to our origin.
 * siteUrl is still required: it is the public host printed in every QR.
 */

/** Shown when a publish is queued because the device has no network at all. */
export const QUEUED_OFFLINE_MESSAGE = 'Sin internet: la foto quedó en cola y se subirá sola.';

/** The same, for a queued video (stored in its web_uploads row and returned by web.publishVideo). */
export const QUEUED_VIDEO_OFFLINE_MESSAGE = 'Sin internet: el video quedó en cola y se subirá solo.';

/** How a failed request should be treated by the upload queue. */
export type UploadFailureKind = 'offline' | 'network' | 'auth' | 'rejected';

/** Code of the "queued, no network" result: expected while offline, so logged once. */
export const WEB_OFFLINE = 'WEB_OFFLINE';

/** Code of "no key typed yet": expected on a fresh device, so logged once. */
export const WEB_NO_KEY = 'WEB_NO_KEY';

/** A website failure with its kind; still an AppError, so it reaches the renderer as a Result. */
export class WebUploadError extends AppError {
  readonly kind: UploadFailureKind;

  constructor(kind: UploadFailureKind, userMessage: string, action: string, message = userMessage, code?: string) {
    super({
      code: code ?? (kind === 'offline' ? WEB_OFFLINE : 'WEB_UPLOAD_FAILED'),
      message,
      userMessage,
      action,
      severity: kind === 'offline' ? 'low' : 'medium',
      module: 'app'
    });
    this.kind = kind;
  }
}

/** webError() of WebService: an upload error the website did not cause. */
export function webError(userMessage: string, action: string, message = userMessage): WebUploadError {
  return new WebUploadError('rejected', userMessage, action, message);
}

export function offlineError(mediaType: 'photo' | 'video' = 'photo'): WebUploadError {
  return new WebUploadError(
    'offline',
    mediaType === 'video' ? QUEUED_VIDEO_OFFLINE_MESSAGE : QUEUED_OFFLINE_MESSAGE,
    'No hace falta hacer nada: se sube al volver la conexión.',
    'web offline'
  );
}

/** No key saved yet: nothing is sent (the website would answer 401); the row waits for the key. */
export function missingKeyError(): WebUploadError {
  return new WebUploadError(
    'auth',
    'Falta la clave de la página web.',
    'Escríbela en la sección "Página web".',
    'web api key missing',
    WEB_NO_KEY
  );
}

/** The kind of any thrown value ('rejected' for everything that is not a WebUploadError). */
export function failureKind(err: unknown): UploadFailureKind {
  return err instanceof WebUploadError ? err.kind : 'rejected';
}

/** 'offline' or 'network': the website could not be reached at all. */
export const isConnectionFailure = (err: unknown): boolean => {
  const kind = failureKind(err);
  return kind === 'offline' || kind === 'network';
};

/** The HTTP error texts of WebService.fetchJson. */
function statusError(path: string, status: number): WebUploadError {
  const unauthorized = status === 401;
  return new WebUploadError(
    unauthorized ? 'auth' : 'rejected',
    unauthorized ? 'La clave de la página web no coincide.' : 'La página web rechazó la solicitud.',
    unauthorized ? 'Revisa la clave API en "Página web".' : 'Reintenta más tarde.',
    `web api ${path} -> ${status}`
  );
}

const TEST_TIMEOUT_MS = 10_000;

/** POST /api/register-media with {}: checked for the key (401), then refused as incomplete (400). Writes nothing. */
const KEY_PROBE = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };

type Init = RequestInit & { headers?: Record<string, string> };

/** A response with its JSON body (null when the body is not JSON). */
interface Exchange {
  res: Response;
  body: unknown;
}

export interface FolioClientDeps {
  /** siteUrl + apiKey as currently saved. */
  config: () => WebConfig;
  fetch?: typeof fetch;
  isOnline?: () => boolean;
  timeoutMs?: number;
}

export class FolioClient {
  private readonly config: () => WebConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly online: () => boolean;
  private readonly timeoutMs: number;

  constructor(deps: FolioClientDeps) {
    this.config = deps.config;
    // Wrapped so fetch keeps `window` as its receiver (a detached call throws Illegal invocation).
    this.fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
    this.online = deps.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
    this.timeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS;
  }

  isOnline(): boolean {
    return this.online();
  }

  /** Fails fast (no 60 s wait) when the device has no network at all. */
  assertOnline(): void {
    if (!this.online()) throw offlineError();
  }

  postJson<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }

  postForm<T>(path: string, form: FormData): Promise<T> {
    return this.request<T>(path, { method: 'POST', body: form });
  }

  /**
   * One request with its body. The timeout covers the body too: a response whose
   * body stalls is aborted like a request that never answers.
   */
  private async send(path: string, init: Init, timeoutMs: number): Promise<Exchange> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(`/api${path}`, {
        ...init,
        headers: { ...(init.headers ?? {}), 'x-api-key': this.config().apiKey },
        signal: controller.signal
      });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch (err) {
        if (controller.signal.aborted) throw err;
      }
      return { res, body };
    } finally {
      clearTimeout(timer);
    }
  }

  /** WebService.fetchJson over the same-origin proxy. */
  private async request<T>(path: string, init: Init): Promise<T> {
    const { siteUrl, apiKey } = this.config();
    if (!siteUrl) {
      throw webError('La página web no está configurada.', 'Configura la URL y la clave en la sección "Página web".');
    }
    this.assertOnline();
    if (!apiKey) throw missingKeyError();
    let exchange: Exchange;
    try {
      exchange = await this.send(path, init, this.timeoutMs);
    } catch (err) {
      throw new WebUploadError(
        'network',
        'No se pudo conectar con la página web.',
        'Revisa tu internet; la subida quedará pendiente y puedes reintentarla.',
        `web fetch failed: ${err instanceof Error ? err.name : 'error'}`
      );
    }
    const { res, body } = exchange;
    if (!res.ok || !body) throw statusError(path, res.status);
    return body as T;
  }

  /** Whether the website refuses the saved key (used after a failed Blob token request). */
  async rejectsKey(): Promise<boolean> {
    if (!this.config().apiKey) return true;
    try {
      return (await this.send('/register-media', KEY_PROBE, TEST_TIMEOUT_MS)).res.status === 401;
    } catch {
      return false;
    }
  }

  /**
   * Probes the website without side effects (KEY_PROBE never writes anything).
   * Only a valid key is green: a missing or wrong key is reachable:false, so the
   * "Página web" badge turns red with the reason (deliberate change from §7).
   */
  async testConnection(): Promise<WebConnectionStatus> {
    const { siteUrl, apiKey } = this.config();
    if (!siteUrl) return { configured: false, reachable: false, siteUrl: '', message: 'Sin configurar.' };
    const unreachable: WebConnectionStatus = { configured: true, reachable: false, siteUrl, message: 'Sin conexión con la página.' };
    if (!apiKey) return { ...unreachable, message: 'Falta la clave de la página web.' };
    if (!this.online()) return unreachable;
    try {
      const { res } = await this.send('/register-media', KEY_PROBE, TEST_TIMEOUT_MS);
      if (res.status === 401) return { ...unreachable, message: 'La clave de la página web no coincide.' };
      if (res.status === 400) return { ...unreachable, reachable: true, message: 'Conectada (clave válida).' };
      return { ...unreachable, message: `La página respondió ${res.status}.` };
    } catch {
      return unreachable;
    }
  }
}
