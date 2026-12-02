# FILE_MAP.md

> Mapa **vivo** de archivos/carpetas clave (2026-12-02, rama `feat/rebuild-evento-5dic`). Formato:
> ruta — propósito · riesgo al modificar. Aquí solo lo relevante para continuar.

## Raíz / configuración
- `package.json` — v1.0.0, scripts (`dev/build/typecheck/lint/test/package/rebuild`), deps, config
  `build` de electron-builder. **Riesgo:** no agregar `"type":"module"` (rompe main/preload CJS).
- `electron.vite.config.ts` — build de main/preload/renderer. Alias `@renderer`/`@shared`/`@main`.
- `tsconfig.node.json` (main/preload/shared/tests; **excluye** `test/**/*.dom.test.ts`) y
  `tsconfig.web.json` (renderer/shared + `*.dom.test.ts`), `eslint.config.mjs`, `vitest.config.ts`.
- `CLAUDE.md`, `PROJECT_CONTEXT.md` — entrada obligatoria de cada sesión.
- `release/` — `Install.ps1`/`Uninstall.ps1`/`Instalar.bat`/`LEEME-INSTALACION.txt` + app ensamblada
  + ZIP. **Riesgo:** `Install.ps1` borra la instalación sin revisar si la app corre (GAP4-10).
- `website/` — web de folios (proyecto **aparte**, se despliega solo). No tocar desde aquí salvo docs.
- `_BUILD_PLAN/` — plan de construcción + `AUDIT_LOG.md`.

## MAIN — `src/main/`
- `index.ts` — ciclo de vida + smoke (`PBS_SMOKE_*`) + single-instance + `before-quit` (apaga remoto)
  + reset de presencia del remoto. **No romper** orden de boot.
- `bootstrap.ts` — servicios + contexto + migraciones con backup. Riesgo alto: wiring único.
- `context.ts` — `AppContext`. Al agregar un servicio, registrarlo aquí + en bootstrap.
- `window.ts` — ventana del operador (webPreferences seguro) → `setOperatorWindow`.
- `operatorWindow.ts` — **nuevo**: identidad de la ventana del operador, `sendToOperator`. Riesgo:
  todo lo del teléfono depende de que solo el operador lo reciba.
- `publicWindow.ts` — ventana pública + `broadcastLive`. **No bajar** la seguridad.
- `appProtocol.ts` — `app://` + CSP. **No volver a `file://`** (BUG-008).
- `security.ts` — permisos (solo media) + nav-guard.
- `services/storage/{StorageService,appConfig}.ts` — data root (`PBS_DATA_ROOT`), `safeWrite`.
- `services/database/` — driver, `migrate.ts`, `migrations/` (001–004), `BaseRepository`, repos.
- `services/settings/SettingsService.ts` — ajustes + `getPrintSettings/setPrintSettings`.
- `services/events|templates|printTemplates|sessions|qr|backup|videos/` — dominio (sin cambios de fondo).
- `services/print/PrintService.ts` — imprimir (guarda antes), `printTest`, `retry`, jobs, logs.
- `services/print/adapters.ts` — `image`/`pdf`/`windows`; ventana oculta endurecida + `loadFile`.
  **Riesgo alto:** probado con Electron simulado (`test/main/printAdapters.test.ts`), no con hardware.
- `services/print/sheetHtml.ts` — `sheetPageGeometry`, `buildSheetHtml` (HTML estático `@page`).
- `services/print/errorReason.ts` — error apto para log (redacta rutas).
- `services/diagnostics/{DiagnosticsService,printerCheck}.ts` — chequeos; impresora contra la configurada.
- `services/web/WebService.ts` — folio de evento (una sola vez), publicar foto (`final.jpg`)/video,
  subidas en curso, `retryPending`, `uploadActivity`. `uploadQueue.ts` — selección pura de reintentos.
- `services/remote/` — control remoto (DEC-022): `index.ts` (wiring, `powerSaveBlocker`),
  `RemoteBridge.ts` (servidor http + ws), `ClientHub.ts` (sockets, auth, ritmo, ack), `AuthLimiter.ts`
  (bloqueo por IP), `httpRoutes.ts` (rutas + Host/Origin), `protocol.ts` (mensajes), `guest.ts`
  ("Último invitado"), `presence.ts`, `dispatch.ts`, `network.ts` (IPs LAN), `phonePage.ts` +
  `phoneScript.ts` + `phoneStyle.ts` (página del teléfono, CSP con hashes: **si se cambia el
  script/estilo, el hash se recalcula solo; no meter `innerHTML`, `style=` ni `onclick=`**).
- `services/logging/logger.ts` — log sin PII.
- `ipc/handle.ts` — `handle` + `handleOperator` (solo ventana del operador). `ipc/*.handlers.ts` por
  área (`print`, `web`, `remote`, `liveDisplay`…). **Riesgo:** sincronía ipc.ts ↔ handler ↔ preload ↔ api.ts.

## PRELOAD — `src/preload/index.ts`
- Bridge `window.photoBooth`. Push con desuscripción: `live.onState/onCommand`,
  `remote.onInfo/onCommand/onAlert`. **No exponer** Node/ipcRenderer crudo.

## SHARED — `src/shared/`
- `constants/ipc.ts` — `IPC_CHANNELS` (22 áreas, 102 canales). Contrato.
- `constants/print.ts` — `QUICK_PRINT_PAPER_KEY`, `DEFAULT_PRINT_SETTINGS`, opciones de UI, códigos
  `PRINT_TIMEOUT`/`PRINTER_STATUS_WARNING`/`PRINTER_NOT_SUITABLE`, `PAPER_SIZES`, `SHEET_LAYOUTS`.
- `constants/remote.ts` — protocolo v1, puerto 41890, `REMOTE_COMMANDS` (5), `REMOTE_LIMITS`,
  `REMOTE_CLOSE`, `REMOTE_REASONS`.
- `constants/settings.ts` — `SETTING_KEYS` (incluye `print_*`).
- `types/*.ts` — `api` (superficie IPC), `entities` (filas), `live` (`printStatus`, `publishStatus`),
  `print`, `remote`, `web`…
- `lib/` — **puras y unit-testeadas, sin side effects:** `fit`, `sheet` (`computeSheetCells`,
  `computeStripGrid`, `sheetSpacing`), `printLayout`, `printPlan` (`resolvePrintPlan`, `clampCopies`,
  `normalizePrintSettings`, `parsePrintSettingsPatch`, `chooseRetryPrinter`), `printerKind`
  (`classifyPrinter`: foto/virtual/térmica), `printerStatus` (bits de Windows → aviso), `livePrint`,
  `livePublish` (tiempos del QR), `liveState` (estado en vivo), `publishTracker`, `requestGuard`,
  `eventDate`, `webRetrySummary`.
- `remote/decide.ts` — `decidePhotoCommand`/`decideVideoCommand`.

## RENDERER — `src/renderer/`
- `screens/` — `Session` (772 líneas, **al límite**), `Videos` (789, **al límite**), `DualMode`,
  `PublicView`, `EventMode`, `History`, `Print`, `Web`, `Settings`, `Diagnostics`, `Events`,
  `Templates`, `Dashboard`, `Gallery`.
- `components/camera/CameraHealth.tsx` (+ `camera.css`) — badge, "sin señal", "Reconectar cámara".
- `components/session/` — `ReviewActions` (pie de revisión: Imprimir N hoja(s), Repetir, Siguiente),
  `ReviewWebPanel` (QR/folio/subida), `RepeatSessionDialog`, `CameraControls`.
- `components/settings/` — `PrinterSettingsCard` (impresora, método, acomodo, papel, hoja de prueba),
  `RemoteControlCard` (activar, QR, PIN, URL, red, teléfonos, avisos), `CameraSettingsCard`.
- `hooks/` — `useCamera` (salud + reconexión), `usePhotoCameraFraming`, `useRotatedVideoStyle`,
  `useSessionPrint`, `useLivePrint`, `useSessionPublish`, `useSlowUpload`, `useLiveStatePublisher`,
  `useRemoteCommands`, `useRemoteAlerts`.
- `lib/camera/` — `WebcamAdapter`, `MockAdapter`, `createAdapter`, `health` (reglas puras),
  `frameProbe`, `frameCanvas`, `restartPin`, `dualPick`, `rotation`, `types`.
- `lib/print/` — `sessionPrint` (**el único camino de impresión rápida**), `printOutcome` (avisos),
  `testSheet` (hoja de prueba 4×6).
- `lib/remote/` — `remoteCommands`, `remoteCard` (puros). `lib/runGuard.ts` — candado de inicio.
- `lib/composition/` — `composeSession`, `buildSheet`, `loadImage`.
- `styles/tokens.css` — **único lugar con hex**.

## TESTS — `test/` (48 archivos, 464 pruebas)
- `helpers/nodeSqlite.ts` (Db con `node:sqlite`), `helpers/remoteHarness.ts` (cliente `ws` real).
- `main/` — DB, servicios, `printService`, `printAdapters` (Electron simulado), `printSettings`,
  `printerCheck`, `sheetHtml`, `errorReason`, `webUploadQueue`, `handleOperator`, `remote*` (bridge,
  endurecimiento, protocolo, limitador, página, script, presencia, red, invitado, despacho, keep-awake).
- `shared/` — `printPlan`, `printerKind`, `printerStatus`, `livePrint`, `livePublish`, `liveState`,
  `publishTracker`, `eventDate`, `remoteDecide`, `webRetrySummary`, `fit`, `sheet`, `printLayout`…
- `renderer/` — `cameraHealth`, `cameraPick`, `cameraRotation`, `printOutcome`, `remoteCard`,
  `remoteCommands`, `runGuard`, `webcamAdapter.dom.test.ts` (pistas simuladas; tipos web).

## Riesgo al modificar (resumen)
- **Alto:** `bootstrap.ts`, `appProtocol.ts`, `security.ts`, `ipc/handle.ts`, `operatorWindow.ts`,
  `print/adapters.ts`, `remote/ClientHub.ts`/`httpRoutes.ts`, migraciones aplicadas, `tokens.css`,
  `package.json` (`type`).
- **Medio:** servicios, handlers, contrato IPC (4 archivos), `useCamera`, `sessionPrint`, composición,
  `LiveSessionState` (lo leen la pública y el teléfono).
- **Bajo:** pantallas/CSS (respetar tokens y el límite de 800 líneas).

## `src/web/` — versión navegador/PWA (rama `feat/pwa-navegador`, DEC-028)

- Raíz del repo: `vite.pwa.config.ts` (build a `dist/pwa`, proxy `/api` en dev/preview, CSP),
  `vitest.pwa.config.ts` (specs `src/web/**/*.spec.ts` con `fake-indexeddb`), `tsconfig.pwa.json`
  (app DOM), `tsconfig.pwa-sw.json` (service worker), `tsconfig.pwa-build.json` (código de build en
  Node), `tsconfig.pwa-test.json` (specs).
- `index.html`, `main.tsx`, `install.ts`, `config.ts` (constantes públicas), `context.ts` (gemelo del
  `AppContext`), `types/web-apis.d.ts`.
- `api/` — un archivo por grupo del contrato: `core` (app, settings, storage, db, license, camera),
  `events`, `templates`, `printTemplates`, `sessions` (sessions, history, qr), `print`, `web`,
  `backup`, `media` (branding, videos, videoTemplates), `display` (display, live, remote),
  `diagnostics`; más `createWebApi`, `run`, `call`, `notYet`, `unsupported`.
- `db/` — `schema` (stores e índices), `repo` (repositorio genérico), `kvSettings`, `seed`.
- `files/` — `fileStore` (Blobs por ruta, transacciones estrictas), `objectUrls`, `pickers`,
  `imageSize`.
- `services/` — `eventRules`, `eventsService`, `templatesService`, `templateRecords`,
  `sessionsService`, `sessionRecords`, `qrService`, `printTemplatesService`, `videosService`,
  `settingsRules`.
- `print/` — `printService`, `printFrame` (iframe + `print()`), `printRequest`, `printErrors`.
- `web/` — `folioClient`, `uploadQueue`, `uploadRows`, `mediaUpload`, `mediaFolio`, `retryRun`,
  `retryLoop`, `pendingUploads`, `queueSignal`.
- `zip/` — `zipWriter`, `zipReader`, `templateZip`, `eventZip`, `eventImport`, `sessionZip`,
  `folderExport`.
- `display/` — `gesture`, `gestureHint`, `fullscreen`, `publicWindow`, `publicScreen`, `operatorLock`,
  `wakeLock`. `live/channel.ts` (BroadcastChannel). `diagnostics/` — `webDiagnostics`, `probes`,
  `diagnosticsExport`. `logging/` — `ringLog`, `logStore`.
- `pwa/` — `sw` (sin imports), `registerSW`, `banner`, `persistence`, `statusPill`, `routes`.
  `styles/web.css` (solo tokens). `build/` — `pwaPlugin`, `webManifest`, `precache`, `secretScan`.
- `public/` — `vercel.json` (proxy `/api`, cabeceras) e `icons/`.
- `__tests__/` — specs (contrato, cerca de imports, paridad contra los servicios reales del
  escritorio, zips, cola de subidas, service worker, etc.) y sus helpers.
- Docs: `docs/PWA.md` (runbook del operador, despliegue y checklist de ensayo).
