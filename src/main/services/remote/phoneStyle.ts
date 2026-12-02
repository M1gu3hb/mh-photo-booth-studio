/**
 * Stylesheet of the phone remote page (green felt + brass, like the desktop
 * app). Every color is a custom property in the `:root` block at the top; the
 * rules below only reference `var(--…)`. Served inline under a CSP sha256 hash
 * (see phonePage.ts), so no external fonts or images are used.
 */
export const PHONE_CSS = String.raw`:root {
  --felt-950: #04110b;
  --felt-900: #061711;
  --felt-800: #0b2418;
  --felt-700: #0e2f20;
  --felt-600: #123d2a;
  --felt-500: #18543a;
  --gold-700: #8a6a24;
  --gold-600: #a8812f;
  --gold-500: #c9a24a;
  --gold-400: #d9bc6a;
  --gold-300: #e8ce84;
  --gold-100: #f6eac2;
  --cream: #f4efe2;
  --cream-dim: #cfc6ad;
  --ink: #08130d;
  --paper: #ffffff;
  --ok: #2fae6b;
  --warn: #e0a93b;
  --danger: #b4452f;
  --danger-bright: #c8553b;
  --danger-deep: #8f3322;
  --danger-soft: #e8917f;
  --muted-hi: #8c8675;
  --muted-lo: #6f6a5b;
  --shadow: rgba(0, 0, 0, 0.45);
  --hairline: rgba(246, 234, 194, 0.15);
  --felt: radial-gradient(120% 120% at 30% 0%, var(--felt-700) 0%, var(--felt-900) 70%, var(--felt-950) 100%);
  --panel: radial-gradient(130% 130% at 25% 0%, var(--felt-600) 0%, var(--felt-700) 65%, var(--felt-800) 100%);
  --brass: linear-gradient(180deg, var(--gold-300) 0%, var(--gold-500) 52%, var(--gold-600) 100%);
  --brass-pressed: linear-gradient(180deg, var(--gold-600) 0%, var(--gold-500) 48%, var(--gold-300) 100%);
  --brass-muted: linear-gradient(180deg, var(--muted-hi) 0%, var(--muted-lo) 100%);
  --danger-fill: linear-gradient(180deg, var(--danger-bright) 0%, var(--danger) 55%, var(--danger-deep) 100%);
  --font-display: Georgia, 'Times New Roman', serif;
  --font-ui: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  --radius: 18px;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  min-height: 100vh;
  background: var(--felt-900);
  background-image: var(--felt);
  background-attachment: fixed;
  color: var(--cream);
  font-family: var(--font-ui);
  font-size: 17px;
  line-height: 1.35;
  -webkit-tap-highlight-color: transparent;
}
.app {
  max-width: 520px;
  margin: 0 auto;
  padding: calc(14px + env(safe-area-inset-top)) calc(14px + env(safe-area-inset-right))
    calc(96px + env(safe-area-inset-bottom)) calc(14px + env(safe-area-inset-left));
}
.top { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.brand { min-width: 0; }
.brand__kicker { display: block; color: var(--gold-400); font-size: 12px; letter-spacing: 0.18em; text-transform: uppercase; }
.brand h1 {
  margin: 2px 0 0;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 600;
  line-height: 1.15;
  color: var(--gold-100);
  overflow-wrap: anywhere;
}
.pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 55%;
  padding: 8px 12px;
  border-radius: 999px;
  border: 1px solid var(--gold-700);
  background: var(--felt-800);
  font-size: 14px;
  font-weight: 600;
}
.pill::before { content: ''; flex: none; width: 10px; height: 10px; border-radius: 50%; background: var(--gold-400); }
.pill--on::before { background: var(--ok); }
.pill--off { color: var(--danger-soft); }
.pill--off::before { background: var(--danger); }
.pill--wait::before { animation: blink 1s ease-in-out infinite; }
.card {
  position: relative;
  margin-bottom: 14px;
  padding: 16px;
  border-radius: var(--radius);
  border: 1px solid var(--gold-700);
  background: var(--panel);
  box-shadow: 0 10px 24px var(--shadow), inset 0 1px 0 var(--hairline);
}
.card h2 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 0 12px;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  color: var(--gold-300);
}
.status { text-align: center; padding: 20px 16px; }
.event { margin: 0; min-height: 1.2em; color: var(--cream-dim); font-size: 15px; letter-spacing: 0.04em; }
.phase { margin: 6px 0 4px; font-family: var(--font-display); font-size: 34px; line-height: 1.1; color: var(--cream); }
.phase--count { font-size: 96px; color: var(--gold-300); }
.detail { margin: 0; min-height: 1.3em; color: var(--cream-dim); }
.hint { margin: 10px 0 0; color: var(--warn); font-size: 15px; }
.muted { color: var(--cream-dim); margin: 0 0 12px; }
.is-offline .status { opacity: 0.85; }
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 12px; }
.btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 64px;
  padding: 12px 14px;
  border-radius: 14px;
  border: 1px solid var(--gold-700);
  background: var(--felt-600);
  color: var(--cream);
  font: 700 19px/1.15 var(--font-ui);
  text-align: center;
  box-shadow: 0 4px 10px var(--shadow), inset 0 1px 0 var(--hairline);
  cursor: pointer;
  touch-action: manipulation;
  transition: transform 80ms ease, opacity 120ms ease;
}
.btn:active:not(:disabled) { transform: scale(0.98); }
.btn:focus-visible { outline: 3px solid var(--gold-300); outline-offset: 2px; }
.btn--gold { background: var(--brass); color: var(--ink); border-color: var(--gold-600); }
.btn--gold:active:not(:disabled) { background: var(--brass-pressed); }
.btn--danger { background: var(--danger-fill); color: var(--cream); border-color: var(--danger-deep); }
.btn--xl { min-height: 92px; font-size: 24px; }
.btn:disabled { background: var(--brass-muted); color: var(--felt-950); border-color: var(--muted-lo); opacity: 0.55; cursor: default; }
.btn.is-busy { opacity: 0.75; animation: blink 0.9s ease-in-out infinite; }
.rec {
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--danger);
  color: var(--cream);
  font: 700 15px/1.2 var(--font-ui);
  letter-spacing: 0.06em;
  animation: blink 1.2s ease-in-out infinite;
}
.guest { text-align: center; }
.folio { margin: 0 0 10px; font-size: 20px; font-weight: 700; color: var(--gold-300); letter-spacing: 0.04em; }
.qr {
  display: block;
  width: 100%;
  max-width: 280px;
  margin: 0 auto 12px;
  padding: 10px;
  border-radius: 12px;
  background: var(--paper);
  image-rendering: pixelated;
}
form { display: grid; gap: 12px; }
input {
  width: 100%;
  min-height: 64px;
  padding: 10px;
  border-radius: 14px;
  border: 1px solid var(--gold-600);
  background: var(--felt-950);
  color: var(--gold-100);
  font: 700 32px/1 var(--font-ui);
  letter-spacing: 0.4em;
  text-align: center;
}
input:focus { outline: 3px solid var(--gold-300); outline-offset: 2px; }
.error { margin: 10px 0 0; color: var(--danger-soft); font-weight: 600; }
.toast {
  position: fixed;
  left: 50%;
  bottom: calc(18px + env(safe-area-inset-bottom));
  transform: translateX(-50%);
  width: calc(100% - 28px);
  max-width: 492px;
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid var(--gold-700);
  background: var(--felt-800);
  color: var(--cream);
  font-weight: 600;
  text-align: center;
  box-shadow: 0 12px 28px var(--shadow);
  z-index: 10;
}
.toast--success { border-color: var(--ok); }
.toast--warning { border-color: var(--warn); color: var(--gold-100); }
.toast--danger { border-color: var(--danger); color: var(--danger-soft); }
.overlay {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px;
  background: var(--paper);
  color: var(--ink);
  z-index: 20;
}
.overlay__qr { width: min(88vw, 88vh); height: auto; image-rendering: pixelated; }
.overlay__folio { margin: 0; font-size: 26px; font-weight: 700; }
.overlay__hint { margin: 0; color: var(--muted-lo); }
@keyframes blink { 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) {
  .pill--wait::before, .btn.is-busy, .rec { animation: none; }
  .btn { transition: none; }
}`;
