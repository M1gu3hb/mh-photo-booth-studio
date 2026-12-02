# ARCHITECTURE.md

> Arquitectura **viva** (refleja el código actual, rama `feat/rebuild-evento-5dic`, 2026-12-02). El
> diseño original está en `TECH_ARCHITECTURE.md`. Si hay conflicto, gana este archivo + el código.

## Visión general

Electron con 3 procesos y aislamiento estricto, más un cliente externo opcional (el teléfono):

```
┌─────────────────────────────────────────────────────────────┐
│ MAIN (Node)  src/main/                                        │
│  ciclo de vida · ventanas · app:// + CSP · seguridad ·        │
│  SQLite · servicios · IPC (Result<T>) · ventanas ocultas de   │
│  impresión · servidor LAN del control remoto (http + /ws)     │
└──────▲──────────────────────┬──────────────────────▲─────────┘
       │ IPC tipado           │ webContents.send      │ http/ws (LAN, PIN)
┌──────┴──────────────────────▼──────┐        ┌───────┴────────┐
│ PRELOAD → window.photoBooth         │        │ TELÉFONO        │
├─────────────────────────────────────┤        │ página servida  │
│ RENDERER (React)                    │        │ por la PC       │
│  Ventana del operador (motor único) │        └─────────────────┘
│  Ventana pública (2º monitor)       │
└─────────────────────────────────────┘
```

`src/shared/` es código sin proceso (tipos, constantes, reglas puras) usado por los tres lados.

## Proceso MAIN (`src/main/`)

- **`index.ts`** — `registerAppScheme()` en top-level; en `whenReady`: `handleAppProtocol()` →
  `configurePermissions()` → `bootstrap()` → `registerIpcHandlers()` → `createMainWindow()`;
  `onOperatorRendererReset(...)` limpia la presencia del remoto si el renderer del operador se recarga
  o se cae; `before-quit` → `stopRemote(1001)`; hook smoke (`PBS_SMOKE_*`); single-instance lock.
- **`bootstrap.ts`** — data root → estructura → backup de DB si sube de versión → migraciones → repos →
  settings → servicios (`PrintService` recibe `getPrintSettings` y `listSystemPrinters`, que incluye
  `status` en Windows) → `setContext`.
- **`window.ts`** — ventana del operador; se registra con `setOperatorWindow()`.
- **`operatorWindow.ts`** — `getOperatorWindow`, `isOperatorWebContents`, `sendToOperator`: PIN, QR de
  emparejar, comandos y alertas del teléfono van **solo** aquí, nunca a la ventana pública.
- **`publicWindow.ts`** — ventana pública (2º monitor) + `broadcastLive(channel, payload)`.
- **`appProtocol.ts`** — `app://bundle/` con CSP estricta (DEC-018). **No volver a `file://`.**
- **`security.ts`** — permisos (solo media) + nav-guard.
- **`services/`** — `database`, `storage`, `settings` (incluye `getPrintSettings/setPrintSettings`),
  `events`, `templates`, `printTemplates`, `sessions`, `qr`, `print`, `diagnostics`, `backup`,
  `web`, `videos`, `remote`, `logging`.
- **`ipc/`** — un `*.handlers.ts` por área + `handle.ts` (`handle` y `handleOperator`) + `index.ts`.

### Impresión (`services/print/`, DEC-023/024)
- `PrintService.print(request)`: guarda la hoja en el data root → crea `print_jobs` → ejecuta el
  adaptador → marca `completed`/`failed` con `error_code` + `error_message` (motivo + acción) y loguea
  (`errors.log`, `app.log`, `print.log`). `printTest()` guarda `exports/print_tests/…` y no crea job.
  `retry` usa la impresora del job si Windows aún la lista; si no, la configurada (`chooseRetryPrinter`).
- `adapters.ts`: `image` (PNG a `exports/`), `windows` y `pdf`. Los dos últimos copian la hoja a una
  carpeta temporal del SO (`pbs-print-XXXX/sheet.png + sheet.html`, de `sheetHtml.ts`) y la cargan con
  `loadFile` en una `BrowserWindow` oculta (`contextIsolation`, `sandbox`, sin Node, **sin JavaScript**,
  sin preload, `window.open` denegado, CSP `default-src 'none'; img-src file:`). Ventana destruida y
  carpeta borrada en `finally`. Windows: `getPrintersAsync` → `webContents.print({silent, deviceName,
  copies, margins none, landscape:false, scaleFactor:100, pageSize solo si paperSource='sheet'})`, un
  reintento con tamaño explícito ante "Invalid printer settings", timeout 120 s. Página física siempre
  vertical; las hojas apaisadas se rotan 90° por CSS.
- `errorReason.ts`: texto de error apto para log (sin rutas absolutas).
- `diagnostics/printerCheck.ts`: OK/aviso/error contra la impresora **configurada**.

### Publicación web (`services/web/`, DEC-026)
- `WebService`: `ensureEventFolio` (una sola petición compartida por evento), `publishSessionFinal`
  (sube `final.jpg` como `image/jpeg`, cae a `final.png`), `publishVideo`, registro en memoria de
  subidas en curso por medio (`photo:<id>`/`video:<id>`), `retryPending` (una ejecución por evento),
  `uploadActivity`. `uploadQueue.ts` (puro): qué filas reintentar, reutilizar o limpiar
  (`STALE_PENDING_MS` = 3 min). Peticiones con timeout de 60 s.

### Control remoto (`services/remote/`, DEC-022)
- `index.ts` — singleton `RemoteBridge`, `startRemote/stopRemote` (con `powerSaveBlocker`
  'prevent-app-suspension' mientras corre), presencia (`setRemotePresence`/`resetRemotePresence`),
  `updateRemotePhoto`, `pushInfo` al operador.
- `RemoteBridge.ts` — servidor `http` en `0.0.0.0:<puerto>` (def. 41890) + `ws` en `/ws`; PIN por
  ejecución; proyecta `LiveSessionState` → `RemotePhotoState` (y el estado de video) con dedupe;
  errores de puerto amigables (`REMOTE_PORT_BUSY`/`REMOTE_PORT_DENIED`).
- `ClientHub.ts` — sockets: auth (`timingSafeEqual`), topes, ritmo, ids repetidos, ack de 3 s,
  heartbeat, cierres con código. `AuthLimiter.ts` — bloqueo por IP y contador global de fallos.
- `httpRoutes.ts` — GET/HEAD, `/` (página con CSP por hashes y cabeceras `nosniff`, `DENY`,
  `no-referrer`, `no-store`), `/health`, 404/405; valida `Host` y `Origin`.
- `phonePage.ts` / `phoneScript.ts` / `phoneStyle.ts` — la página del teléfono (embebida en
  `out/main`, sin dependencias); `protocol.ts` (parseo/validación de mensajes), `guest.ts` ("Último
  invitado" conservador), `presence.ts`, `network.ts` (IPs LAN reales, sin adaptadores virtuales),
  `dispatch.ts` (entrega solo si la pantalla dueña está montada).

### Capa de datos
- `database/types.ts` — interfaz `Db`; `betterSqlite.ts` (producción) y `test/helpers/nodeSqlite.ts`.
- `migrate.ts` — transacción por migración; `LATEST_SCHEMA_VERSION` = **4**.
- `BaseRepository.ts` + `repositories/` (Settings, PosePacks, Poses especiales).

## Proceso PRELOAD (`src/preload/index.ts`)

Expone **solo** `window.photoBooth` (`PhotoBoothApi`). Cada área usa `ipcRenderer.invoke` → `Result<T>`.
Push con desuscripción: `live.onState/onCommand`, `remote.onInfo/onCommand/onAlert`.

## Proceso RENDERER (`src/renderer/`)

- `App.tsx` → `ThemeProvider` → `ToastProvider` → `EventsProvider` → `AppRouter` (HashRouter).
- `screens/` — ver PROJECT_CONTEXT §5. `SessionScreen` (772 líneas) es el **único motor** de
  captura/composición/guardado/impresión de fotos; `VideosScreen` (789) el de video.
- `components/ui/` — kit skeuomórfico. `components/{camera,session,settings,events,templates,print,layout}/`
  — p. ej. `CameraHealth.tsx`, `ReviewActions.tsx`, `ReviewWebPanel.tsx`, `RepeatSessionDialog.tsx`,
  `CameraControls.tsx`, `PrinterSettingsCard.tsx`, `RemoteControlCard.tsx`.
- **Cámara** — `hooks/useCamera.ts` + `lib/camera/` (`WebcamAdapter`, `MockAdapter`, `health.ts`
  reglas puras, `frameProbe`, `frameCanvas`, `restartPin`, `dualPick`, `rotation`).
- **Impresión** — `lib/print/sessionPrint.ts` (`printSessionSheet`, el único camino),
  `printOutcome.ts` (textos de aviso), `testSheet.ts`; hooks `useSessionPrint` (candado + toast) y
  `useLivePrint` (una impresión por sesión del invitado, `printStatus`).
- **Web** — `hooks/useSessionPublish.ts` (QR solo de la sesión en pantalla), `useSlowUpload.ts`.
- **En vivo / remoto** — `useLiveStatePublisher` (publica y manda reposo al desmontar),
  `useRemoteCommands` (suscripción + ack + presencia), `useRemoteAlerts`, `lib/remote/remoteCommands.ts`
  y `remoteCard.ts` (puros), `lib/runGuard.ts` (candado síncrono de inicio).
- `lib/composition/` — `composeSession` (PNG + JPG/miniatura aplanados en blanco), `buildSheet`.
- `styles/tokens.css` — tokens (cero hex sueltos fuera de aquí).

## Código compartido (`src/shared/`)

- `constants/ipc.ts` — `IPC_CHANNELS` (22 áreas: app, settings, storage, db, events, templates,
  printTemplates, sessions, camera, qr, print, history, diagnostics, branding, license, backup, web,
  videos, videoTemplates, display, live, remote). **Sincronizar con preload + api.ts + handler.**
- `constants/` — `branding`, `event`, `eventTypes`, `print` (`DEFAULT_PRINT_SETTINGS`, códigos de
  error de impresión), `settings` (`SETTING_KEYS`), `remote` (`REMOTE_LIMITS`, `REMOTE_COMMANDS`,
  códigos de cierre, motivos).
- `types/` — `api`, `entities`, `live` (`printStatus`, `publishStatus`), `print` (`PrintSettings`,
  `PrinterInfo.status`), `remote`, `web` (`WebRetryResult`, `WebUploadActivity`), etc.
- `lib/` (puras y testeadas) — `fit`, `sheet` (`sheetSpacing`), `printLayout`, `printPlan`,
  `printerKind`, `printerStatus`, `livePrint`, `livePublish`, `liveState`, `publishTracker`,
  `requestGuard`, `eventDate`, `webRetrySummary`. `remote/decide.ts` — aceptación de comandos.

## Contratos clave a mantener sincronizados

Al agregar/cambiar una llamada IPC, tocar los 4 a la vez:
`shared/constants/ipc.ts` → `main/ipc/<area>.handlers.ts` → `preload/index.ts` →
`shared/types/api.ts`. Canales de administración del teléfono: `handleOperator`.
`LiveSessionState` lo leen la vista pública **y** (proyectado) el teléfono: un campo nuevo ahí es
contrato hacia ambos.

## Empaque / runtime de producción

- Producción carga el renderer por `app://`. Dev usa `ELECTRON_RENDERER_URL`.
- `better-sqlite3` nativo en `resources/app/node_modules`; `ws` y `@vercel/blob` también en
  `resources/app/node_modules`. La página del teléfono va dentro de `out/main/index.js`.
- Empaque: ensamblado manual + instalador por usuario (`release/Install.ps1`). Ver
  `docs/RELEASE_PACKAGING.md` y DEC-019/020.
