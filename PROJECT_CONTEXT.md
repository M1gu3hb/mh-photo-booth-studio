# PROJECT_CONTEXT.md — MH Photo Booth Studio

> **Documento principal de transferencia.** Cualquier sesión o IA nueva debe leer este archivo
> primero (junto con `CLAUDE.md`) para entender el proyecto completo y continuar sin perder contexto.
> Mantener siempre actualizado, claro y accionable.

---

## 1. Objetivo del proyecto

App de escritorio **Windows** que funciona como **software de cabina fotográfica (photo booth)** para
eventos sociales y corporativos (XV, bodas, bautizos, empresas).

- **Para quién:** owner **Miguel**; primer uso objetivo **Jardines Club Hípico** (el branding es
  configurable para revender a otros clientes/venues).
- **Problema que resuelve:** operar una cabina de fotos en evento real — crear evento, usar plantilla,
  guiar al invitado, capturar 2/3/4 fotos, componer la tira/diseño final, guardar, **imprimir al
  momento**, reimprimir, QR/folio opcional en la web y videos — con captura, guardado e impresión
  **100% offline**.

---

## 2. Estado actual (honesto) — 2026-12-02

**Versión `1.0.0`.** Rama de trabajo **`feat/rebuild-evento-5dic`** (commits sobre `6e70c20`, ya en
GitHub: `origin/feat/rebuild-evento-5dic`) preparada para el **evento real del sábado 2026-12-05** tras
la auditoría del 2026-12-01 y una revisión cruzada adversarial del 2-dic (6 arreglos S1–S6).
Gate: typecheck 0 · lint 0 · **49 archivos / 482 pruebas** verdes.

**Qué funciona (en código):**
- Flujo completo Evento → Plantilla → Cámara → Countdown → Fotos → Composición → Guardado →
  Impresión → Reimpresión, offline. Videos, Modo doble (fotos + video a la vez), publicación web con
  folio + QR, vista al público en 2º monitor, Modo evento.
- **Impresión directa 4×6** a la impresora de fotos configurada (Configuración → Impresora), un solo
  camino para Sesión / vista pública / botonera / teléfono / Historial, tira 2×6 → 2 por hoja, hoja de
  prueba, candados (una impresión por sesión del invitado; nunca a térmica/virtual) — DEC-023/024.
- **Cámara robusta:** detecta cámara caída/congelada, reconecta sola, nunca guarda una foto congelada,
  encuentra la cámara por nombre tras cambiar de USB — DEC-025.
- **Sesión/web:** fecha del evento en día local, el QR de un invitado nunca aparece en el siguiente,
  se sube `final.jpg`, "Repetir sesión" pide confirmación, cola web con reintento seguro — DEC-026/027.
- **Control remoto por teléfono** (página web servida por la PC en la LAN, sin APK): Tomar foto,
  Imprimir, Siguiente, Grabar/Detener, QR del último invitado; PIN con bloqueo — DEC-022.

**Qué NO está verificado / limitado:**
- La app instalada (`%LOCALAPPDATA%\Programs\MH Photo Booth Studio`) **ya es esta rama** (reinstalada el
  2026-12-02 desde `bfdb2c2`, con los arreglos S1–S6; smoke de la instalada OK con data root aislado).
  Cualquier cambio nuevo requiere reconstruir y reinstalar otra vez (RELEASE_PACKAGING).
- **Impresora del evento no conectada**: esta laptop solo tiene POS-58 (térmica) y OneNote. La
  impresión silenciosa a la inyección de tinta **no se ha probado** (GAP1-04).
- Control remoto **sin prueba con teléfono real** en la red del evento ni regla de firewall (REM-10).
- Instalador NSIS no generable aquí (LIM-1, DEC-019/020).

**Qué está roto / abierto:** ver `docs/BUGS_PENDING.md` (ya no dice "Ninguno"): privacidad de la
galería web (WEB-01), sin respaldo externo de datos (GAP4-05), Modo auto con impresión sin auto-reset
(REN-M2 parcial), botonera atada al foco (REN-11), validación plantilla vs fotos (MAIN-12), etc.

---

## 3. Stack técnico

| Capa | Tecnología |
|---|---|
| Desktop shell | **Electron 33.4.11** (+ `electron-vite 2`, Vite 5) |
| UI | **React 18 + TypeScript 5.6** (strict), React Router 6 (HashRouter) |
| Empaque módulos | **CommonJS** (no `"type":"module"`; main/preload son CJS; configs `.mjs`) |
| Base local | **SQLite** vía `better-sqlite3` (main). Tests usan `node:sqlite` por ABI |
| Composición | **Canvas** del renderer (sin Sharp) |
| Imagen (main) | `image-size`, `adm-zip` (export/import), `qrcode` (QR) |
| Web | `@vercel/blob` (subida directa de archivos grandes) |
| Control remoto | `ws` 8 (servidor WebSocket en la LAN; página del teléfono embebida en `out/main`) |
| Iconos UI | `lucide-react` |
| Lint/Test | ESLint 9 (flat config), typescript-eslint 8, **Vitest 2** (`*.dom.test.ts` se revisa con `tsconfig.web.json`) |
| Empaque dist | electron-builder (bloqueado aquí) → ensamblado manual + instalador PS1 |

Fuentes locales `@fontsource/*` (offline). Sin nube obligatoria, sin credenciales en el repo, sin
rutas absolutas en código.

---

## 4. Arquitectura general

Tres procesos Electron con **aislamiento estricto** (detalle en `docs/ARCHITECTURE.md`):

- **Main** (`src/main/`): ciclo de vida, ventanas (operador + pública), `app://` + CSP, seguridad,
  bootstrap de servicios, IPC tipado, SQLite, servidor del control remoto, ventanas ocultas de impresión.
- **Preload** (`src/preload/index.ts`): única superficie `window.photoBooth` (`PhotoBoothApi`).
- **Renderer** (`src/renderer/`): React. Pantallas + UI skeuomórfica + hooks + libs de cámara,
  composición, impresión y remoto.

**IPC:** `IPC_CHANNELS` (22 áreas, 102 canales) + `handle(channel, module, fn)` → siempre `Result<T>`.
`handleOperator()` (nuevo) rechaza llamadas que no vengan de la ventana del operador (usado por
`remote:*`). Push solo al operador con `sendToOperator()` (`src/main/operatorWindow.ts`).

**Flujo principal:** Evento → Sesión (countdown) → Composición (canvas) → Guardado (originales +
`final.png`/`final.jpg` + miniatura) → Impresión (`printSessionSheet` → `print:print`) → publicación web
(folio + QR) → Historial/Reimpresión.

---

## 5. Módulos principales (pantallas / rutas)

Dentro del AppShell (sidebar + topbar):
| Ruta | Pantalla | Función |
|---|---|---|
| `/` | DashboardScreen | Bienvenida, evento activo, accesos rápidos, "Modo evento" |
| `/eventos` | EventsScreen | CRUD de eventos (wizard), evento activo, importar, plantilla por evento |
| `/plantillas` | TemplatesScreen | Plantillas de foto y de video |
| `/sesion` | SessionScreen | Captura + revisión + Imprimir/QR + vista al público + modo automático |
| `/videos` | VideosScreen | Grabar/importar/publicar videos con superposición |
| `/doble` | DualModeScreen | Fotos + video a la vez, cada uno con su cámara |
| `/historial` | HistoryScreen | Sesiones y videos, Reimprimir, QR/folio, exportar, archivar |
| `/impresion` | PrintScreen | Hoja manual, copias, plantillas de impresión por evento, cola + Reintentar |
| `/web` | WebScreen | Conexión web, folio del evento, publicaciones, "Reintentar pendientes" |
| `/configuracion` | SettingsScreen | Ajustes, **Cámara**, **Impresora**, **Control remoto**, marca, data root |
| `/diagnostico` | DiagnosticsScreen | Chequeos pre-evento (la impresora se juzga contra la configurada) |
| `/galeria-ui` | GalleryScreen | Galería del sistema de diseño |

Fuera del AppShell (pantalla completa, sin controles admin):
| `/evento` | EventModeScreen | Modo evento operador (abre la vista pública) |
| `/publico` | PublicViewScreen | Vista al público (2º monitor): espejo en vivo / interactivo |

Teléfono (fuera de Electron): `http://<ip-de-la-PC>:41890/` — página del control remoto.

---

## 6. Entidades y base de datos

SQLite local (`<dataRoot>/database/app.sqlite`). Schema **v4** (migraciones 001–004; esta rama **no**
agregó migraciones). Detalle en `docs/DATABASE.md`. Tablas: `events`, `templates`, `template_slots`,
`sessions`, `session_photos`, `session_outputs`, `print_jobs`, `print_templates`,
`print_template_slots`, `settings`, `pose_packs`, `poses`, `qr_links`, `videos`, `web_uploads`,
`video_templates`, `schema_migrations`.

Reglas clave:
- Plantillas de foto **universales**; plantillas de impresión **por evento** (solo `/impresion`).
- Evento activo = setting `active_event_id`.
- Impresora = settings `print_printer_name`, `print_method`, `print_layout_mode`,
  `print_paper_source` (clave/valor, valores corruptos → defaults).
- `print_jobs.error_code/error_message` guardan motivo + acción (`PRINT_TIMEOUT`,
  `PRINTER_STATUS_WARNING`, `PRINTER_NOT_FOUND`…).
- `web_uploads`: una fila por intento reutilizable; nunca se reintenta lo que sigue subiendo.

---

## 7. Mapeo de archivos importantes

Resumen — mapa completo en `docs/FILE_MAP.md`.

- `src/main/index.ts` — ciclo de vida, smoke (`PBS_SMOKE_*`), single-instance, `before-quit` → apaga el remoto.
- `src/main/bootstrap.ts` — servicios + contexto; data root; migraciones con backup.
- `src/main/window.ts` / `operatorWindow.ts` / `publicWindow.ts` — ventana del operador (registro),
  pública (2º monitor).
- `src/main/appProtocol.ts` (`app://` + CSP, **no romper**, BUG-008) · `security.ts` (permisos + nav-guard).
- `src/main/services/print/` — `PrintService`, `adapters` (ventana oculta + `loadFile`), `sheetHtml`, `errorReason`.
- `src/main/services/remote/` — `RemoteBridge`, `ClientHub`, `AuthLimiter`, `httpRoutes`, `phonePage/Script/Style`, `protocol`, `guest`, `presence`, `network`, `dispatch`.
- `src/main/services/web/` — `WebService` (+ `uploadQueue.ts` puro).
- `src/main/ipc/*.handlers.ts` + `handle.ts` (`handle`/`handleOperator`).
- `src/shared/lib/` — matemática y reglas puras testeadas: `printPlan`, `printerKind`, `printerStatus`,
  `livePrint`, `livePublish`, `liveState`, `publishTracker`, `requestGuard`, `eventDate`, `sheet`, `fit`…
- `src/shared/remote/decide.ts` — reglas de aceptación de comandos del teléfono.
- `src/renderer/lib/print/` (`sessionPrint`, `printOutcome`, `testSheet`) + `hooks/useSessionPrint.ts`, `useLivePrint.ts`.
- `src/renderer/lib/camera/` (`health`, `WebcamAdapter`, `frameProbe`, `restartPin`, `dualPick`) + `hooks/useCamera.ts`.
- `src/renderer/hooks/useRemoteCommands.ts`, `useSessionPublish.ts`, `useLiveStatePublisher.ts`.
- `src/renderer/styles/tokens.css` — **tokens** (cero hex sueltos fuera de aquí).
- `release/` — instalador por usuario + app ensamblada + ZIP.

---

## 8. Flujos críticos

1. **Preparar:** `/eventos` (wizard) → plantilla de foto → Configuración → Cámara, **Impresora** (hoja
   de prueba 4×6) y, si se usa, **Control remoto** → Diagnóstico.
2. **Sesión:** "Iniciar sesión" (candado síncrono contra doble inicio) → por foto: pose + countdown +
   captura (solo con cuadro fresco) → `sessions.savePhoto` → `composeSession` (PNG + JPG aplanado en
   blanco + miniatura) → `saveComposition` → revisión → publicación web en segundo plano (solo el QR
   de la sesión en pantalla).
3. **Imprimir (rápida / en vivo / reimprimir):** `printSessionSheet` relee ajustes → `resolvePrintPlan`
   (tira 2 por hoja, postal 1; impresora virtual/térmica → imagen) → `buildSheet` → `print:print`
   (guarda la hoja, crea `print_jobs`, adaptador `windows` o `image`) → aviso honesto. El invitado
   imprime una vez por sesión.
4. **Vista al público:** refleja `live:state` (incluye `printStatus`, `publishStatus`); en modo
   automático manda `live:command` (start/print/finalize). Un toque al fondo nunca imprime ni cierra el QR.
5. **Control remoto:** Configuración → Activar → QR `http://IP:puerto/#pin=…` → el teléfono abre la
   página → comandos por `/ws` → main valida y manda `remote:command` solo al operador (si la pantalla
   está abierta) → el renderer decide (`decide.ts`) y hace ack → el teléfono ve el estado reducido.
6. **Web:** "Reintentar pendientes" solo toma `failed` y `pending` > 3 min; no hay reintento automático.
7. **Exportar/Importar evento:** `BackupService` (.zip).

---

## 9. Decisiones tomadas

Registro completo en `docs/DECISIONS.md` (DEC-001…DEC-027). Críticas para continuar:

- **DEC-014:** migraciones como strings TS. **DEC-018 / BUG-008:** renderer por `app://`, no `file://`.
- **DEC-019/020:** sin NSIS aquí; empaque por ensamblado directo + instalador por usuario.
- **DEC-021:** vista pública = cliente de presentación; un solo motor de captura (corregida 2026-12-02).
- **DEC-022:** control remoto = página web servida por la PC en la LAN (no APK), PIN en el fragmento,
  5 comandos, solo a la ventana del operador.
- **DEC-023:** impresión directa 4×6 por un solo camino; adaptador con archivo temporal + `loadFile`.
- **DEC-024:** una impresión por sesión del invitado; nunca a impresoras térmicas/virtuales.
- **DEC-025:** salud de cámara; nunca guardar una foto de cámara caída.
- **DEC-026:** QR solo de la sesión en pantalla, `final.jpg`, cola web segura, sin reintento automático.
- **DEC-027:** "Repetir sesión" con confirmación; el remoto nunca borra.

---

## 10. Bugs pendientes

Lista viva y por severidad en `docs/BUGS_PENDING.md` (IDs de la auditoría 2026-12-01). Altos abiertos:
GAP1-04 (sin impresora de fotos instalada), GAP4-04 (impresión sin probar en hardware), WEB-01/02
(privacidad de la galería), WEB-03, GAP4-05 (sin respaldo externo), MAIN-03 (push hecho el 2-dic; falta
merge a main + etiqueta), GAP3-01 (videos sin tope). Histórico viejo en `docs/BUGS.md`.

---

## 11. Riesgos

- **Hardware del sábado sin probar:** impresora de inyección (driver 4×6 sin bordes), teléfono del
  remoto y firewall. Ensayo físico obligatorio (TESTING_CHECKLIST).
- **Reinstalar siempre con la app cerrada** (GAP4-10: `Install.ps1` borra la carpeta sin revisar). La
  instalada ya es `bfdb2c2`; si se corrige algo antes del sábado hay que reinstalar de nuevo. El exe
  aparece como **«Electron»** en el Administrador de tareas (XR-P11).
- **Datos en un solo disco** (data root en "Documentos", redirigido a una carpeta de OneDrive con
  OneDrive apagado): copiar el data root a USB antes/después del evento. El código sí está en GitHub
  (rama `feat/rebuild-evento-5dic`).
- **Red:** subidas web y control remoto dependen de la Wi-Fi; nunca usar la Wi-Fi de invitados para el
  remoto. Sin internet, la foto ni siquiera entra a la cola si el evento no tiene folio (WEB-03).
- **Web de folios (proyecto aparte):** privacidad y seguridad pendientes; no tocar `siteUrl` ni
  `NEXT_PUBLIC_SITE_URL` antes del evento (GAP2-01/02).
- **Archivos al límite:** `VideosScreen.tsx` 789 líneas y `SessionScreen.tsx` 772: el próximo cambio
  ahí debe dividirlos primero.

---

## 12. Próximos pasos

Detalle en `docs/NEXT_STEPS.md`. Resumen:
- **Antes del sábado:** (reinstalación hecha 2-dic) instalar driver de la impresora y hoja de prueba;
  regla de firewall + prueba con teléfono real (o dejar el remoto apagado); ensayo físico completo;
  respaldo del data root; decidir privacidad web y semántica de copias.
- **Después del evento:** merge de la rama a `main`, auto-reset en modo auto con impresión (REN-M2), botonera sin
  foco (REN-11), validación plantilla vs fotos, privacidad web (código de anfitrión), respaldo
  periódico, dividir `SessionScreen`/`VideosScreen`.

---

## 13. Prompts útiles

Ver `docs/PROMPTS.md`: arranque de sesión, reconstruir + reinstalar, verificación headless con
`PBS_SMOKE_*` / `PBS_DATA_ROOT` (nunca sobre el data root real del owner).

---

## 14. Cosas que NO se deben romper

- **Offline-first:** capturar, componer, guardar, imprimir y reimprimir SIN internet.
- **Guardar SIEMPRE antes de imprimir** (también la hoja de prueba).
- **Seguridad Electron:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, IPC
  tipado por `handle()`/`handleOperator()` → `Result<T>`, nav-guard, permisos solo media. Toda ventana
  nueva usa el mismo `webPreferences` seguro (la ventana oculta de impresión además sin JavaScript).
- **Renderer de producción por `app://`** (no `file://`) — DEC-018/BUG-008. (La ventana oculta de
  impresión usa `loadFile` sobre un HTML estático temporal, no el renderer.)
- **Nunca mandar fotos a POS-58/OneNote** ni a ninguna impresora térmica/virtual (DEC-024).
- **El invitado/teléfono imprime una vez por sesión**; ningún comando remoto borra (DEC-024/027).
- **PIN, QR de emparejar y comandos del teléfono solo a la ventana del operador** (DEC-022).
- **Nunca guardar una foto de una cámara caída o congelada** (DEC-025).
- **Solo el QR de la sesión en pantalla** (DEC-026).
- Cámara e impresora por adaptadores; rutas relativas al data root; sin credenciales; **sin PII**.
- **Cero hex sueltos:** todo color por `tokens.css`.
- **Contrato IPC sincronizado:** `ipc.ts` ↔ `preload/index.ts` ↔ `shared/types/api.ts` ↔ handler.
- **Migraciones:** nunca editar una aplicada; agregar una nueva versionada.
- **Archivos < 800 líneas** (dividir antes de crecer `SessionScreen`/`VideosScreen`).

---

## 15. Última actualización

**2026-12-02 (Reconstrucción para el evento del 5-dic, rama `feat/rebuild-evento-5dic`)** — 5 commits
tras la auditoría del 2026-12-01: (1) `a1e5964` impresión directa 4×6 a la inyección de tinta con
ajustes persistentes, hoja de prueba, adaptador por archivo temporal + `loadFile`, candados del
invitado y bloqueo de térmicas/virtuales; (2) `51d6399` fecha local, QR sin cruces, `final.jpg`,
"Repetir sesión" con confirmación, cola web robusta; (3) `5a27367` cámara con detección/reconexión y
vista pública con la misma cámara; (4) `c482df4` + (5) `ef2db8a` control remoto por página web en la
LAN (PIN con bloqueo, 5 comandos, Sesión/Modo evento/Videos/Modo doble). Pruebas de 61 a 464. Sin
migraciones ni dependencias nuevas. Docs vivos actualizados. **Reinstalado el 2026-12-02** desde
`81c10ea` (ZIP regenerado, smoke de la instalada OK; ZIP de julio respaldado fuera de D:). Después,
revisión cruzada adversarial (10 hallazgos, ninguno crítico) y arreglos S1–S6 (`e2efbac`, `a6cecd1`,
`bfdb2c2`): remoto sin congelamiento por pings sin PIN, Reintentar sin doble impresión y con "(Copia N)",
Diagnóstico de impresora no fotográfica, Modo doble a 1080p, cerrar operador cierra la app. Pruebas 482.
**Reinstalado otra vez** desde `bfdb2c2`.

**2026-07-09 (Fix vista pública)** — La vista pública refleja la cámara igual que Sesión (rotation +
zoom + espejo, mismo `object-fit`).

**2026-07-09 (Fase B parte 1)** — Primer servidor del control remoto (WebSocket + PIN). Reemplazado por
DEC-022 el 2026-12-02 (la APK ya no es necesaria).

**Historial anterior** (Fases 11–23, A, web de folios, videos, Modo doble): ver `docs/CHANGELOG.md`.

---

## 16. Versión web / PWA (rama `feat/pwa-navegador`, 2026-12-02)

> Sección agregada por la rama de la PWA (solo se añade; no cambia las secciones de arriba).

- **Qué:** la misma UI de la cabina en el navegador, instalable como PWA, para operar el sábado
  5-dic sin la laptop de siempre. **Electron sigue siendo el producto principal** (DEC-028).
- **Dónde:** worktree `D:\MIS PROYECTOS\mh-photo-booth-pwa`, rama `feat/pwa-navegador`, rebasada sobre
  `feat/rebuild-evento-5dic` (`cb16847`). Código solo en `src/web/**` más configs nuevas en la raíz
  (`vite.pwa.config.ts`, `vitest.pwa.config.ts`, `tsconfig.pwa*.json`), scripts `dev:pwa`,
  `build:pwa`, `preview:pwa`, `typecheck:pwa`, `test:pwa` y devDependencies exactas `idb`, `fflate`,
  `fake-indexeddb`. **Cero cambios** en `src/main`, `src/preload`, `src/renderer`, `src/shared`,
  configs existentes ni `website/`.
- **Cómo:** `src/web/install.ts` define `window.photoBooth` sobre IndexedDB + Blobs (mismas formas de
  `entities.ts` y mismas rutas del data root), reutilizando módulos puros del escritorio
  (`SettingsService`, `validateTemplate`, `sheetHtml`, `@shared`) tras una cerca de imports. Lo que el
  navegador no puede hacer responde `NO_DISPONIBLE_WEB` en español (solo `remote.start/stop` y
  `storage.pickDataRoot/setDataRoot`). Publicación por un proxy `/api` del mismo origen hacia la web de
  folios, con cola primero y reintento automático; service worker para abrir sin internet.
- **Estado:** etapas S1–S6 en código (S6: videos, plantillas de video, remoto al día con DEC-022 y
  docs); gates de escritorio y web verdes. **Desplegada** el 2026-12-02 en
  **https://mh-photo-booth-pwa.vercel.app** (proyecto `prj_xziCjxwwzfpApNOOHH4sroiqrmZR`, commit
  `386b6d2`, etiqueta `pwa-v1.0.0`), con cabeceras, proxy y service worker verificados en producción.
- **Runbook, despliegue, diferencias y checklist de ensayo:** `docs/PWA.md`.
- **Pendiente del owner:** probar cámara, impresora (acceso directo de Chrome con `--kiosk-printing`),
  escribir la clave en el equipo, una publicación real y el ensayo en la laptop del sábado; último
  deploy permitido: viernes 18:00 (congelamiento)
  (`docs/PWA.md` §9).
