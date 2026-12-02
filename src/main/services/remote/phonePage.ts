import { createHash } from 'node:crypto';
import { PHONE_CSS } from './phoneStyle';
import { PHONE_JS } from './phoneScript';

/**
 * The phone remote page (REM-01): one self-contained HTML document embedded in
 * the main bundle, so packaging only needs the rebuilt `out/` (DEC-020). The
 * inline <style> and <script> are allowed by their sha256 hashes; the CSP
 * forbids everything else (no external resources, no inline handlers).
 */

function sha256Base64(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('base64');
}

/** Hashes computed once at load, over the exact text inside <style>/<script>. */
export const PHONE_CSS_HASH = `sha256-${sha256Base64(PHONE_CSS)}`;
export const PHONE_JS_HASH = `sha256-${sha256Base64(PHONE_JS)}`;

const PHONE_BODY = `<main class="app">
<header class="top">
<div class="brand"><span class="brand__kicker">Control remoto</span><h1 id="venue">MH Photo Booth</h1></div>
<span id="conn" class="pill pill--wait" role="status" aria-live="polite">Conectando…</span>
</header>
<section id="pinCard" class="card" hidden>
<h2>Escribe el PIN</h2>
<p class="muted">Está en la PC: Configuración → Control remoto. También puedes volver a escanear el QR.</p>
<form id="pinForm" autocomplete="off" novalidate>
<input id="pinInput" name="pin" type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="······" aria-label="PIN de 6 números">
<button class="btn btn--gold" type="submit">Conectar</button>
</form>
<p id="pinError" class="error" role="alert" hidden></p>
</section>
<div id="panel">
<section class="card status" aria-live="polite">
<p id="eventName" class="event"></p>
<p id="phase" class="phase">Conectando…</p>
<p id="detail" class="detail"></p>
</section>
<section class="card">
<h2>Fotos</h2>
<button id="btnStart" class="btn btn--gold btn--xl" type="button" data-cmd="photo.start" data-done="Iniciando sesión…" disabled>Tomar foto</button>
<div class="row">
<button id="btnPrint" class="btn" type="button" data-cmd="photo.print" data-done="Imprimiendo…" disabled>Imprimir</button>
<button id="btnNext" class="btn" type="button" data-cmd="photo.next" data-done="Siguiente invitado" disabled>Siguiente</button>
</div>
<p id="photoHint" class="hint" hidden>Para tomar fotos, abre Sesión de fotos en la PC.</p>
</section>
<section id="videoCard" class="card" hidden>
<h2>Video <span id="rec" class="rec" hidden>REC 00:00</span></h2>
<div class="row">
<button id="btnVideoStart" class="btn btn--gold" type="button" data-cmd="video.start" data-done="Grabando…" disabled>Iniciar video</button>
<button id="btnVideoStop" class="btn btn--danger" type="button" data-cmd="video.stop" data-done="Deteniendo…" disabled>Detener video</button>
</div>
<p id="videoDetail" class="detail"></p>
</section>
<section id="guestCard" class="card guest" hidden>
<h2>Último invitado</h2>
<p id="guestFolio" class="folio"></p>
<img id="guestQr" class="qr" alt="QR del último invitado" hidden>
<button id="btnQrBig" class="btn" type="button" hidden>Mostrar QR en grande</button>
</section>
</div>
<div id="toast" class="toast" role="status" aria-live="polite" hidden></div>
<div id="qrOverlay" class="overlay" hidden>
<img id="qrBig" class="overlay__qr" alt="QR del último invitado en grande">
<p id="qrBigFolio" class="overlay__folio"></p>
<p class="overlay__hint">Toca para cerrar</p>
</div>
</main>`;

const PHONE_HTML = `<!doctype html>
<html lang="es-MX">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="format-detection" content="telephone=no">
<title>Control remoto · MH Photo Booth</title>
<link rel="icon" href="data:,">
<style>${PHONE_CSS}</style>
</head>
<body>
${PHONE_BODY}
<script>${PHONE_JS}</script>
</body>
</html>
`;

export function renderPhonePage(): string {
  return PHONE_HTML;
}

/**
 * CSP of the page. `host` MUST already be validated (see httpRoutes.validHost):
 * the WebSocket is only allowed back to the same PC/port that served the page.
 */
export function phonePageCsp(host: string): string {
  return [
    "default-src 'none'",
    `script-src '${PHONE_JS_HASH}'`,
    `style-src '${PHONE_CSS_HASH}'`,
    'img-src data:',
    // Host only (no path): older Safari builds mis-match ws: sources with a path.
    `connect-src ws://${host}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join('; ');
}
