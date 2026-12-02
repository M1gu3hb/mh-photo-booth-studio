/**
 * Client script of the phone remote page. Served inline under a CSP sha256 hash
 * (see phonePage.ts), so it must stay self-contained: no innerHTML (textContent
 * only), no inline handlers or style attributes, no eval, no external requests.
 * Written as plain ES5-style JS for old Android Chrome / iPhone Safari, and with
 * no backticks or dollar-brace sequences because it lives in a TS raw string.
 *
 * Flow: read the PIN from the URL fragment (#pin=…) → keep it in
 * sessionStorage and clean the address bar → WebSocket /ws → {auth} →
 * hello/state/guest → commands with ids, unlocked by the PC's ack (or 4 s).
 * Reconnects with 1/2/5 s backoff and right away when the phone wakes up.
 */
export const PHONE_JS = String.raw`(function () {
  'use strict';
  var PIN_KEY = 'pbs-remote-pin';
  var BACKOFF_MS = [1000, 2000, 5000];
  var PING_EVERY_MS = 10000;
  var PONG_WAIT_MS = 5000;
  var COMMAND_LOCK_MS = 4000;
  var SLEPT_MS = 5000;
  var QR_PREFIX = 'data:image/png;base64,';
  var QR_MAX_CHARS = 200000;

  function byId(id) { return document.getElementById(id); }
  var ui = {
    conn: byId('conn'), venue: byId('venue'), panel: byId('panel'),
    pinCard: byId('pinCard'), pinForm: byId('pinForm'), pinInput: byId('pinInput'), pinError: byId('pinError'),
    eventName: byId('eventName'), phase: byId('phase'), detail: byId('detail'), photoHint: byId('photoHint'),
    videoCard: byId('videoCard'), rec: byId('rec'), videoDetail: byId('videoDetail'),
    guestCard: byId('guestCard'), guestFolio: byId('guestFolio'), guestQr: byId('guestQr'),
    btnQrBig: byId('btnQrBig'), qrOverlay: byId('qrOverlay'), qrBig: byId('qrBig'), qrBigFolio: byId('qrBigFolio'),
    toast: byId('toast')
  };
  var buttons = Array.prototype.slice.call(document.querySelectorAll('[data-cmd]'));

  var memoryPin = '';
  var socket = null;
  var authed = false;
  var attempt = 0;
  var downText = '';
  var retryTimer = null;
  var pingTimer = null;
  var pongTimer = null;
  var lockTimer = null;
  var toastTimer = null;
  var lockedUntil = 0;
  var retryAfterSec = 0;
  var pinRejected = false;
  var pinWorked = false;
  var needPin = false;
  var snapshot = null;
  var guest = null;
  var pending = {};
  var seq = 0;
  var hiddenAt = 0;

  function readPin() {
    try { return window.sessionStorage.getItem(PIN_KEY) || memoryPin; } catch (e) { return memoryPin; }
  }
  function savePin(pin) {
    if (pin !== readPin()) pinWorked = false;
    memoryPin = pin;
    try { window.sessionStorage.setItem(PIN_KEY, pin); } catch (e) { /* private mode */ }
  }
  function clearPin() {
    memoryPin = '';
    try { window.sessionStorage.removeItem(PIN_KEY); } catch (e) { /* private mode */ }
  }
  function takePinFromUrl() {
    var hash = window.location.hash || '';
    var match = /(?:^#|&)pin=(\d{6})(?:&|$)/.exec(hash);
    if (match) savePin(match[1]);
    if (!hash) return;
    try { window.history.replaceState(null, '', window.location.pathname); } catch (e) { window.location.hash = ''; }
  }

  function setConn(tone, text) {
    ui.conn.className = 'pill pill--' + tone;
    ui.conn.textContent = text;
  }
  function showToast(tone, text, ms) {
    var t = tone === 'success' || tone === 'warning' || tone === 'danger' ? tone : 'info';
    ui.toast.className = 'toast toast--' + t;
    ui.toast.textContent = String(text).slice(0, 160);
    ui.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { ui.toast.hidden = true; }, ms || 2500);
  }
  function sendRaw(ws, msg) {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(msg)); return true; } catch (e) { return false; }
  }

  function showPinForm(message) {
    needPin = true;
    ui.pinCard.hidden = false;
    ui.pinError.textContent = message || '';
    ui.pinError.hidden = !message;
    if (lockedUntil <= Date.now()) setConn('off', 'Falta el PIN');
  }
  function hidePinForm() {
    needPin = false;
    ui.pinCard.hidden = true;
    ui.pinError.hidden = true;
    ui.pinInput.value = '';
  }

  function scheduleRetry(ms) {
    clearTimeout(retryTimer);
    var delay = typeof ms === 'number' ? ms : BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    attempt += 1;
    retryTimer = setTimeout(connect, delay);
  }

  function connect() {
    clearTimeout(retryTimer);
    retryTimer = null;
    if (socket || lockedUntil > Date.now()) return;
    var pin = readPin();
    if (!pin) { showPinForm(''); return; }
    setConn('wait', downText || (attempt === 0 ? 'Conectando…' : 'Reconectando…'));
    var ws;
    try {
      ws = new WebSocket('ws://' + window.location.host + '/ws');
    } catch (e) {
      scheduleRetry();
      return;
    }
    socket = ws;
    pinRejected = false;
    ws.onopen = function () {
      if (socket === ws) sendRaw(ws, { type: 'auth', pin: pin, protocol: 1 });
    };
    ws.onmessage = function (ev) {
      if (socket !== ws) return;
      var msg = null;
      try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
      if (msg && typeof msg === 'object') onMessage(msg);
    };
    ws.onclose = function (ev) { onClosed(ws, ev.code); };
    ws.onerror = function () { /* a close event always follows */ };
  }

  function lockFor(sec) {
    lockedUntil = Date.now() + sec * 1000;
    clearInterval(lockTimer);
    function tick() {
      var left = Math.ceil((lockedUntil - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(lockTimer);
        lockTimer = null;
        lockedUntil = 0;
        attempt = 0;
        connect();
        return;
      }
      setConn('off', 'Bloqueado ' + left + ' s');
    }
    tick();
    lockTimer = setInterval(tick, 1000);
  }

  function onClosed(ws, code) {
    if (socket !== ws) return;
    socket = null;
    authed = false;
    stopPing();
    releaseAll();
    render();
    if (code === 4001) {
      // A new PIN (the PC re-activated the remote) or a wrong one: drop what we showed.
      var changed = pinWorked;
      pinWorked = false;
      clearPin();
      snapshot = null;
      guest = null;
      renderGuest();
      showPinForm(changed
        ? 'El PIN cambió en la PC. Vuelve a escanear el QR o escribe el PIN nuevo.'
        : 'PIN incorrecto. Revisa el PIN en la PC.');
      render();
      return;
    }
    if (code === 4003) {
      if (pinRejected) clearPin();
      lockFor(retryAfterSec || 60);
      showPinForm('Demasiados intentos con PIN incorrecto. Espera y vuelve a intentar.');
      return;
    }
    if (code === 4010 || code === 1001) {
      // The PC stopped this server run: whatever guest we showed belongs to it.
      guest = null;
      renderGuest();
    }
    if (code === 4009) downText = 'Ya hay 3 teléfonos conectados';
    else if (code === 4010) downText = 'Control remoto desactivado en la PC';
    else if (code === 4002) downText = 'Error de comunicación';
    else if (code === 1001) downText = 'La app de la PC se cerró';
    setConn(downText ? 'off' : 'wait', downText || 'Reconectando…');
    scheduleRetry(downText ? 5000 : undefined);
  }

  function dropSocket() {
    var ws = socket;
    socket = null;
    authed = false;
    stopPing();
    releaseAll();
    render();
    try { if (ws) ws.close(); } catch (e) { /* already closed */ }
    setConn('wait', 'Reconectando…');
    attempt = 0;
    scheduleRetry(0);
  }

  function startPing() {
    stopPing();
    pingTimer = setInterval(checkAlive, PING_EVERY_MS);
  }
  function stopPing() {
    clearInterval(pingTimer);
    pingTimer = null;
    clearTimeout(pongTimer);
    pongTimer = null;
  }
  function checkAlive() {
    if (!socket || !authed || pongTimer) return;
    var ws = socket;
    if (!sendRaw(ws, { type: 'ping' })) { dropSocket(); return; }
    pongTimer = setTimeout(function () {
      pongTimer = null;
      if (socket === ws) dropSocket();
    }, PONG_WAIT_MS);
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'hello':
        authed = true;
        pinWorked = true;
        attempt = 0;
        downText = '';
        lockedUntil = 0;
        retryAfterSec = 0;
        guest = null; // the PC sends its current guest right after hello
        if (typeof msg.venue === 'string' && msg.venue) ui.venue.textContent = msg.venue;
        hidePinForm();
        setConn('on', 'Conectado');
        startPing();
        render();
        break;
      case 'state':
        if (msg.snapshot && typeof msg.snapshot === 'object') { snapshot = msg.snapshot; render(); }
        break;
      case 'guest':
        guest = msg.guest && typeof msg.guest === 'object' ? msg.guest : null;
        renderGuest();
        break;
      case 'ack':
        onAck(msg);
        break;
      case 'notice':
        if (typeof msg.text === 'string') showToast(msg.tone, msg.text, 4500);
        break;
      case 'pong':
        clearTimeout(pongTimer);
        pongTimer = null;
        break;
      case 'error':
        if (msg.code === 'bad_pin') {
          pinRejected = true;
        } else if (msg.code === 'locked') {
          retryAfterSec = typeof msg.retryAfterSec === 'number' && msg.retryAfterSec > 0 ? msg.retryAfterSec : 60;
        } else if (msg.code === 'rate_limited' || msg.code === 'bad_message') {
          if (typeof msg.reason === 'string') showToast('warning', msg.reason, 2500);
        }
        break;
      default:
        break;
    }
  }

  function isBusy(btn) {
    var ids = Object.keys(pending);
    for (var i = 0; i < ids.length; i += 1) if (pending[ids[i]].btn === btn) return true;
    return false;
  }
  function release(id) {
    var entry = pending[id];
    if (!entry) return;
    clearTimeout(entry.timer);
    delete pending[id];
    entry.btn.classList.remove('is-busy');
    render();
  }
  function releaseAll() {
    Object.keys(pending).forEach(release);
  }
  function sendCommand(btn) {
    if (!authed || !socket || btn.disabled || isBusy(btn)) return;
    seq += 1;
    var id = 'c' + Date.now().toString(36) + '-' + seq.toString(36);
    pending[id] = {
      btn: btn,
      timer: setTimeout(function () {
        if (!pending[id]) return;
        release(id);
        showToast('warning', 'La PC no respondió', 2500);
      }, COMMAND_LOCK_MS)
    };
    btn.classList.add('is-busy');
    render();
    if (!sendRaw(socket, { type: 'command', id: id, command: btn.getAttribute('data-cmd') })) release(id);
  }
  function onAck(msg) {
    if (typeof msg.id !== 'string' || !pending[msg.id]) return;
    var label = pending[msg.id].btn.getAttribute('data-done') || 'Listo';
    release(msg.id);
    if (msg.ok === true) {
      if (navigator.vibrate) { try { navigator.vibrate(30); } catch (e) { /* unsupported */ } }
      showToast('success', label, 1500);
    } else {
      showToast('warning', typeof msg.reason === 'string' && msg.reason ? msg.reason : 'No se pudo', 3500);
    }
  }

  function photoLine(photo) {
    var count = photo.photoCount > 0 ? photo.photoCount : 1;
    return 'Foto ' + Math.min(photo.photoIndex + 1, count) + ' de ' + count;
  }
  var PRINT_TEXT = { printing: 'Imprimiendo…', sent: 'Enviada a la impresora', saved: 'Guardada para imprimir', failed: 'Falló la impresión' };
  var PUBLISH_TEXT = { uploading: 'Subiendo a la web…', done: 'QR listo', failed: 'No se pudo subir a la web' };
  function photoTexts(photo) {
    switch (photo.phase) {
      case 'idle': return ['Listo', 'Toca “Tomar foto” para empezar.'];
      case 'countdown': return [String(photo.countdown === null ? '' : photo.countdown), photoLine(photo)];
      case 'capturing': return [photoLine(photo), photo.poseText || ''];
      case 'flash': return ['¡Sonríe!', photoLine(photo)];
      case 'composing': return ['Componiendo…', 'Un momento'];
      case 'review': {
        var parts = [PRINT_TEXT[photo.printStatus], PUBLISH_TEXT[photo.publishStatus]].filter(Boolean);
        return ['Revisión', parts.join(' · ')];
      }
      default: return ['', ''];
    }
  }
  function mmss(sec) {
    var s = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }
  function videoText(video) {
    if (!video.available) return 'Videos no está activo en este evento';
    if (video.saving) return 'Guardando video…';
    if (video.publishing) return 'Publicando video…';
    if (video.recording) return 'Grabando';
    if (!video.streamReady) return 'La cámara de video no está lista';
    return 'Lista para grabar';
  }
  function setEnabled(command, enabled) {
    buttons.forEach(function (btn) {
      if (btn.getAttribute('data-cmd') === command) btn.disabled = !enabled || isBusy(btn);
    });
  }

  function render() {
    var s = snapshot || {};
    var screens = s.screens || { photo: false, video: false };
    var photo = screens.photo && s.photo ? s.photo : null;
    var video = screens.video && s.video ? s.video : null;
    ui.panel.classList.toggle('is-offline', !authed);
    ui.eventName.textContent = (photo && photo.eventName) || (video && video.eventName) || '';
    var texts;
    if (!authed && needPin) texts = ['Falta el PIN', 'Escríbelo arriba o vuelve a escanear el QR de la PC.'];
    else if (!authed) texts = ['Sin conexión con la PC', downText ? downText + '. Reintentando…' : 'Se reconecta sola en cuanto la PC responda.'];
    else if (photo) texts = photoTexts(photo);
    else if (video) texts = ['Videos', 'La PC está en la pantalla de Videos.'];
    else texts = ['Esperando a la PC', 'Abre Sesión de fotos o Videos en la PC.'];
    ui.phase.textContent = texts[0];
    ui.detail.textContent = texts[1];
    ui.phase.classList.toggle('phase--count', Boolean(authed && photo && photo.phase === 'countdown'));
    ui.photoHint.hidden = !authed || Boolean(photo);

    setEnabled('photo.start', authed && Boolean(photo) && (photo.phase === 'idle' || photo.phase === 'review'));
    setEnabled('photo.print', authed && Boolean(photo) && photo.phase === 'review' && photo.printStatus === 'idle');
    setEnabled('photo.next', authed && Boolean(photo) && photo.phase === 'review');

    ui.videoCard.hidden = !authed || !screens.video;
    if (video) {
      ui.rec.hidden = !video.recording;
      ui.rec.textContent = 'REC ' + mmss(video.elapsedSec);
      ui.videoDetail.textContent = videoText(video);
    } else {
      ui.rec.hidden = true;
      ui.videoDetail.textContent = '';
    }
    setEnabled('video.start', authed && Boolean(video) && video.available && video.streamReady && !video.recording && !video.saving);
    setEnabled('video.stop', authed && Boolean(video) && video.recording);
    renderGuest();
  }

  function safeQr(q) {
    return typeof q === 'string' && q.indexOf(QR_PREFIX) === 0 && q.length < QR_MAX_CHARS;
  }
  function renderGuest() {
    var g = guest;
    // Only while connected: the PC may have moved on to the next guest while
    // this phone was offline, and the PC re-sends the current guest on reconnect.
    var ok = authed && Boolean(g) && typeof g.folio === 'string' && g.folio.length > 0;
    ui.guestCard.hidden = !ok;
    if (!ok) { ui.qrOverlay.hidden = true; return; }
    ui.guestFolio.textContent = 'Folio ' + g.folio + (g.kind === 'video' ? ' · video' : ' · foto');
    ui.qrBigFolio.textContent = 'Folio ' + g.folio;
    var hasQr = safeQr(g.qrDataUrl);
    if (hasQr) {
      if (ui.guestQr.getAttribute('src') !== g.qrDataUrl) {
        ui.guestQr.setAttribute('src', g.qrDataUrl);
        ui.qrBig.setAttribute('src', g.qrDataUrl);
      }
    } else {
      ui.guestQr.removeAttribute('src');
      ui.qrBig.removeAttribute('src');
      ui.qrOverlay.hidden = true;
    }
    ui.guestQr.hidden = !hasQr;
    ui.btnQrBig.hidden = !hasQr;
  }

  function wake() {
    if (document.visibilityState === 'hidden') {
      if (!hiddenAt) hiddenAt = Date.now();
      return;
    }
    // After the phone slept, the old socket is usually dead without a close
    // event (iOS): open a fresh one right away instead of waiting for the pong.
    var slept = hiddenAt > 0 && Date.now() - hiddenAt > SLEPT_MS;
    hiddenAt = 0;
    if (!socket) { attempt = 0; connect(); } else if (slept) dropSocket(); else checkAlive();
  }

  ui.pinForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var value = String(ui.pinInput.value || '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(value)) { showPinForm('El PIN tiene 6 números.'); return; }
    if (lockedUntil > Date.now()) { showPinForm('Demasiados intentos. Espera a que termine el bloqueo.'); return; }
    savePin(value);
    ui.pinError.hidden = true;
    attempt = 0;
    downText = '';
    if (socket) { var old = socket; socket = null; try { old.close(); } catch (e) { /* closed */ } }
    connect();
  });
  buttons.forEach(function (btn) {
    btn.addEventListener('click', function () { sendCommand(btn); });
  });
  ui.btnQrBig.addEventListener('click', function () { ui.qrOverlay.hidden = false; });
  ui.qrOverlay.addEventListener('click', function () { ui.qrOverlay.hidden = true; });
  window.addEventListener('hashchange', function () {
    // A new QR opened on an already-loaded page only changes the fragment.
    var before = readPin();
    takePinFromUrl();
    var after = readPin();
    if (!after || after === before) return;
    attempt = 0;
    downText = '';
    if (socket) {
      var old = socket;
      socket = null;
      authed = false;
      stopPing();
      releaseAll();
      try { old.close(); } catch (e) { /* closed */ }
    }
    hidePinForm();
    connect();
  });
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('pageshow', wake);
  window.addEventListener('online', wake);
  window.addEventListener('focus', wake);

  takePinFromUrl();
  render();
  renderGuest();
  connect();
})();`;
