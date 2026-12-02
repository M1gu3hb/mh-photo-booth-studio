# DECISIONS.md — Decisiones Técnicas y de Producto

Este archivo registra decisiones importantes. Cada decisión debe explicar contexto, decisión y consecuencia.

---

## DEC-001 — Aplicación de escritorio Windows

### Estado

Aceptada.

### Contexto

El software operará en eventos con cámara, computadora e impresora. Windows es el entorno más probable para compatibilidad con impresoras, cámaras y operadores.

### Decisión

Construir una aplicación de escritorio para Windows.

### Consecuencias

- Priorizar compatibilidad con Windows.
- Empaquetar como instalador o portable.
- Evitar depender de navegador externo.

---

## DEC-002 — Electron + React + TypeScript

### Estado

Aceptada provisionalmente.

### Contexto

Se necesita UI moderna, app de escritorio, acceso a archivos locales, posible impresión y facilidad de desarrollo con IA.

### Decisión

Usar Electron para escritorio, React para UI y TypeScript para seguridad de tipos.

### Consecuencias

- Separar main/preload/renderer.
- Definir IPC con tipos claros.
- Cuidar seguridad de Electron.

---

## DEC-003 — SQLite como base local

### Estado

Aceptada.

### Contexto

La app debe funcionar offline y guardar eventos, plantillas, sesiones, fotos e impresiones.

### Decisión

Usar SQLite para persistencia local.

### Consecuencias

- No depender de nube.
- Soportar backup/export local.
- Manejar migraciones de esquema.

---

## DEC-004 — Local-first/offline-first

### Estado

Aceptada.

### Contexto

En eventos puede fallar internet. La captura e impresión no deben depender de conexión.

### Decisión

Captura, composición, guardado, historial e impresión deben funcionar offline.

### Consecuencias

- Las funciones online serán opcionales.
- QR puede ser link manual.
- Subida a nube será posterior.

---

## DEC-005 — Plantillas PNG/JPG + JSON de slots

### Estado

Aceptada.

### Contexto

Se necesita personalización visual profesional sin construir desde el inicio un editor completo tipo Photoshop.

### Decisión

Soportar plantillas basadas en imagen de fondo y archivo JSON con slots de foto, QR y textos.

### Consecuencias

- Los diseños premium pueden hacerse fuera de la app.
- La app solo necesita ubicar zonas inicialmente.
- El editor avanzado puede crecer después.

---

## DEC-006 — Editor de slots primero

### Estado

Aceptada.

### Contexto

Un editor completo de capas puede consumir demasiado tiempo y complejidad.

### Decisión

Construir primero un editor de slots sobre imagen.

### Consecuencias

- Permite MVP profesional más rápido.
- Mantiene camino abierto a editor avanzado.
- Reduce riesgo inicial.

---

## DEC-007 — Cámara mediante adaptadores

### Estado

Aceptada.

### Contexto

El modelo exacto de cámara aún no está definido.

### Decisión

Crear `CameraService` con adaptadores intercambiables.

### Consecuencias

- Primera versión puede usar webcam/USB/capturadora.
- DSLR o SDK específico se integra después.
- Evitar acoplar la app a una marca.

---

## DEC-008 — Print Sheet Builder desde versión profesional inicial

### Estado

Aceptada.

### Contexto

Es importante ahorrar papel e imprimir varias tiras o sesiones en una misma hoja.

### Decisión

Incluir un módulo para acomodar una o varias composiciones en una hoja imprimible.

### Consecuencias

- La impresión se vuelve módulo serio.
- Requiere preview de impresión.
- Mejora el valor comercial del producto.

---

## DEC-009 — QR manual por evento primero

### Estado

Aceptada.

### Contexto

El QR es útil, pero una galería online completa no debe bloquear el MVP.

### Decisión

Iniciar con QR generado desde un link manual por evento.

### Consecuencias

- Funciona offline una vez configurado.
- Puede apuntar a Drive, web, galería, WhatsApp o Instagram.
- QR por sesión queda para fase avanzada.

---

## DEC-010 — No incluir contexto personal

### Estado

Aceptada.

### Contexto

La documentación debe contener solo información operativa del proyecto.

### Decisión

No incluir datos personales innecesarios. Usar únicamente “Miguel” como project owner y “Jardines Club Hípico” como primer uso objetivo.

### Consecuencias

- Documentación más limpia.
- Menos riesgo de privacidad.
- Más fácil volver el proyecto comercial.

---

## DEC-011 — Stack concreto confirmado (Fase 0)

### Estado

Aceptada.

### Contexto

`DEC-002` fijó Electron + React + TypeScript de forma provisional. La Fase 0 exige
elegir herramientas concretas, estables y compatibles con Windows y offline-first.

### Decisión

- **Bundler/dev:** `electron-vite` 2.x (Vite 5) con `@vitejs/plugin-react`.
- **Empaquetado:** `electron-builder` 25.x (instalador NSIS + portable, a fondo en Fase 10).
- **Lenguaje/UI:** TypeScript 5.6 estricto, React 18.
- **Lint:** ESLint 9 (flat config) + `typescript-eslint` 8 + `eslint-plugin-react-hooks`.
- **Tests:** Vitest 2.x.
- **Base de datos (Fase 2):** `better-sqlite3` (síncrono, ideal para main process).
- **Composición (Fase 6):** `sharp` (rápido, alta calidad, sin dependencia de navegador).
- **QR (Fase 6):** librería local `qrcode` (genera offline).
- El paquete raíz es **CommonJS** (sin `"type":"module"`): `electron-vite` emite main y
  preload en CJS y el preload con `sandbox:true` debe ser CJS. Configs ESM usan `.mjs`.

### Consecuencias

- Main/preload se compilan a CJS (`require`, `__dirname` válidos); renderer es ESM vía Vite.
- `better-sqlite3` y `sharp` son módulos nativos: se reconstruyen para Electron con
  `electron-builder install-app-deps` (se añade en Fase 2).
- Seguridad Electron: `contextIsolation:true`, `nodeIntegration:false`, `sandbox:true`,
  `webSecurity:true`, CSP en producción y bloqueo de navegación externa.

---

## DEC-012 — Envoltura de resultado con error anidado

### Estado

Aceptada.

### Contexto

`docs/TECH_ARCHITECTURE.md` y `ERROR_HANDLING.md` describen un error plano
`{ ok:false, code, message, action }` de forma conceptual, además de un formato interno
más rico (`code, message, userMessage, action, severity, module, details, timestamp`).

### Decisión

Toda llamada IPC/servicio devuelve `Result<T> = { ok:true, data } | { ok:false, error }`,
donde `error` es el `AppErrorPayload` completo. Se prefiere el error **anidado** (no plano)
para discriminación de tipos limpia en TypeScript y para no perder `severity/module/details`.

### Consecuencias

- Un único contrato de error en toda la app; el renderer nunca ve stack traces.
- `AppError` (clase) se lanza en servicios; el wrapper IPC la convierte a `Result` `Err`.
- Cubre el QUÉ de `ERROR_HANDLING.md` (mismos campos), solo cambia la forma (CÓMO).

---

## DEC-013 — Selector de idioma no expuesto aún (anti-huérfano)

### Estado

Aceptada.

### Contexto

`PHASE_02` lista "idioma inicial" en Configuración, pero la app es solo en español
(multi-idioma está en backlog). Un selector que no cambia nada sería una función huérfana
(prohibido por `FLOW_COMPLETENESS.md`).

### Decisión

Se persiste `language='es'` por defecto en `settings` para el futuro, pero NO se expone un
selector de idioma en la UI hasta que exista i18n real que lo consuma.

### Consecuencias

- Configuración solo muestra controles con efecto real (data root, sonido, countdown, fullscreen).
- Cuando se agregue i18n, el setting ya existe y el selector se podrá exponer.

---

## DEC-014 — Migraciones embebidas como strings TS

### Estado

Aceptada.

### Contexto

`docs/DATABASE_SCHEMA.md` sugiere archivos `migrations/001_initial_schema.sql`. En un
build empaquetado (asar) la resolución de rutas a `.sql` es frágil.

### Decisión

Las migraciones se definen como strings en módulos TS (`migrations/001_initial_schema.ts`)
listados en `migrations/index.ts`. El runner usa `PRAGMA user_version` para idempotencia y
registra cada una en `schema_migrations`.

### Consecuencias

- Se empaquetan de forma confiable, sin lectura de archivos en runtime.
- Mismo QUÉ (esquema, versionado, idempotencia); cambia el formato de almacenamiento (CÓMO).

---

## DEC-015 — Abstracción de driver SQLite (`Db`) para testear sin ABI de Electron

### Estado

Aceptada.

### Contexto

`better-sqlite3` se compila para el ABI de Electron y no carga bajo el runtime Node de
Vitest. Aun así, `PHASE_02` exige "repos con tests unitarios verdes".

### Decisión

Repos y migraciones dependen de una interfaz mínima `Db` (exec/prepare/transaction/close).
Producción usa `openBetterSqlite`; los tests usan un adaptador `node:sqlite` (built-in de
Node 24). El mismo SQL corre en ambos. Todo SQL usa parámetros posicionales `?`.

### Consecuencias

- Tests reales de SQL/CRUD/migración/seed en Node, sin tocar el binario nativo.
- Instalación: `npm install --ignore-scripts && npm run rebuild` (better-sqlite3 no tiene
  prebuild para Node 24; se reconstruye para Electron con `electron-builder install-app-deps`).
- Data root por defecto: `Documents/PhotoBoothData`; override por `PBS_DATA_ROOT` (portable/tests).

---

## DEC-016 — Composición en Canvas (renderer), no sharp

### Estado

Aceptada.

### Contexto

`docs/TEMPLATE_ENGINE.md` permite "Canvas, Sharp o librería equivalente". `sharp` es un
módulo nativo (como better-sqlite3): añade complejidad de ABI/empaque y no carga en el
runtime de tests. El renderer ya usa Canvas para la captura.

### Decisión

La composición final se hace en el **renderer con Canvas** (`composeSession`): base + fotos
(con `computeDrawRect` por fit) + QR + textos, exportando PNG/JPG/miniatura. El main solo
**persiste** los bytes (`sessions.saveComposition`: archivos + `session_outputs` + paths).
El QR se genera en main con `qrcode` (puro JS) y se guarda + registra en `qr_links`.

### Consecuencias

- Sin dependencia nativa para imágenes; empaque más simple; offline total.
- La **matemática de fit** vive en `shared/lib/fit.ts` (pura, con tests unitarios).
- Reimpresión (Fase 8) usa el `final.png` ya guardado (no recompone).
- IPC: no hay `engine.compose` en main; el "engine" es el compositor del renderer + `saveComposition`.

---

## DEC-017 — Impresión: hoja en renderer, registro + adaptadores en main

### Estado

Aceptada.

### Contexto

La hoja de impresión (acomodo de tiras/sesiones) se arma con Canvas (como la composición),
pero registrar el trabajo y enviar a imprimir es responsabilidad del main. `migration_002`
añade a `print_jobs` las columnas `method`, `layout`, `orientation`, `sheet_sessions`.

### Decisión

- El renderer arma la **hoja** (`buildSheet` + `computeSheetCells` puro/testeado) y manda los
  bytes a `PrintService.print` (main), que **guarda la hoja ANTES de imprimir**, crea el
  `print_jobs` con TODAS las opciones, y ejecuta el adaptador.
- Adaptadores: `image` (exporta PNG a `exports/`, fiable y por defecto), `pdf` (printToPDF),
  `windows` (impresión del SO; requiere impresora). Inyectados en `PrintService` para poder
  testear el flujo de `print_jobs` sin Electron.
- Un fallo marca `status='failed'` (no borra archivos) y permite `retry`. Reimprimir = nuevo job.

### Consecuencias

- Anti-huérfano crítico cumplido: impresora/método/copias/papel/layout/orientación/sesiones
  quedan en `print_jobs` y se usan/ven (cola + reintento).
- `migration_002` corre idempotente sobre DBs v1 existentes (verificado live → v2).

---

## DEC-018 — Renderer en producción vía protocolo `app://` (no `file://`)

### Estado

Aceptada.

### Contexto

Con CSP estricta (`script-src 'self'`), un renderer cargado por `file://` tiene origen nulo
y el navegador NO hace match con `'self'` → bloquea los scripts del bundle → ventana en blanco
en la app **instalada** (`isPackaged=true`). El modo dev (servidor Vite) ocultaba el defecto.

### Decisión

La app empaquetada sirve el renderer desde un esquema propio `app://bundle/...`
(`registerSchemesAsPrivileged` + `protocol.handle` con `net.fetch`). Así `'self'` = `app://bundle`
y la CSP estricta (definida en las respuestas `app://`) permite scripts/estilos/fuentes del bundle.
Se eliminó la CSP por `onHeadersReceived` (no aplicaba a `app://`).

### Consecuencias

- La app empaquetada renderiza correctamente bajo CSP estricta (verificado: v1.0.0 + galería completa).
- `hardenNavigation` permite `app://` y la dev URL; bloquea el resto.
- BUG-008 (defecto que habría enviado ventana en blanco a usuarios instalados) corregido.

---

## DEC-019 — Bloqueo de entorno para construir el instalador (winCodeSign)

### Estado

Aceptada (bloqueo externo documentado, según `01_READ_FIRST §3`).

### Contexto

`electron-builder` (NSIS + portable) extrae `winCodeSign` con `7za -snld`, que requiere el
privilegio de **crear enlaces simbólicos** (los `.dylib` de macOS dentro del paquete). Esta
cuenta de Windows no es admin ni tiene "Modo desarrollador" → la extracción falla
("El cliente no dispone de un privilegio requerido"). Es un límite del entorno, no del código.

### Decisión

- La configuración `build` de electron-builder (NSIS + portable + icono + asarUnpack de
  better-sqlite3) queda **completa y lista**: `npm run package` genera instalador y portable en
  una máquina Windows con admin/Modo desarrollador (requisito estándar de electron-builder).
- Como prueba de ejecución sin entorno de desarrollo, se ensambló un **bundle portable**
  (Electron + `resources/app` + `node_modules` nativos) y se verificó que arranca a **v1.0.0**,
  crea su base de datos y renderiza (vía el runtime de Electron sobre su propio bundle, sin
  dependencias de desarrollo). El ejecutable renombrado copiado a mano presenta un comportamiento
  específico del sandbox (no reproducible por la vía soportada `electron-builder`).

### Consecuencias

- Criterio "instalable en Windows limpia": la app es empaquetable (config verificada) y el bundle
  corre standalone; la generación del .exe firmable está bloqueada por el privilegio de symlink del entorno.

---

## DEC-020 — Empaque verificado por ensamblado directo + instalador por usuario

Fecha: 2026-06-29

### Contexto

`electron-builder` no puede generar el instalador aquí porque la extracción de `winCodeSign`
(`7za -snld`) exige el privilegio de crear enlaces simbólicos (DEC-019). `@electron/packager`
tampoco funciona en este entorno: el sandbox interrumpe la descompresión en streaming del ZIP de
Electron (se detiene tras el primer archivo). Ambas vías chocan con límites del entorno, no del
producto.

### Decisión

Empaquetar por **ensamblado directo y determinista** desde el runtime ya extraído
(`node_modules/electron/dist`), sin descompresión de ZIP ni symlinks:

1. Copiar el runtime de Electron al destino (`fs.cpSync`, sin streaming-unzip).
2. Eliminar `default_app.asar` y crear `resources/app/` con `out/` + un `package.json` de runtime +
   el cierre de dependencias de producción del proceso main (better-sqlite3 nativo, adm-zip,
   image-size, qrcode y transitivos). Las dependencias del renderer ya van empacadas por Vite.
3. Renombrar `electron.exe` → `MH Photo Booth Studio.exe`.

Para la instalación se entrega un **instalador por usuario** (sin admin, modelo "User Installer"):
`Install.ps1` copia la app a `%LOCALAPPDATA%\Programs\MH Photo Booth Studio`, crea accesos directos
(Menú Inicio + Escritorio), registra la entrada de desinstalación en `HKCU` (aparece en
Configuración > Aplicaciones) y deja `Uninstall.ps1`. `Instalar.bat` lo lanza con doble clic.

### Verificación

- El `.exe` renombrado arranca **standalone** a v1.0.0 (smoke harness): footer v1.0.0, navegación a
  `/eventos`, y `events.list()` por IPC→SQLite devuelve `{ok:true}` → DB operativa.
- La app **instalada** arranca en `environment: production` (Electron 33.4.11); Diagnóstico detecta
  hardware real (2 impresoras, 18.5 GB libres, almacenamiento) y renderiza bajo CSP `app://`.
- Artefacto: `release/MH-Photo-Booth-Studio-1.0.0-win-x64-Installer.zip` (~130 MB) + carpeta
  portable `release/MH Photo Booth Studio-win32-x64/`.

### Consecuencias

- Criterio "1.0.0 instalable en Windows" **cumplido** por esta vía (instalador por usuario + portable,
  verificados y funcionales), sin requerir admin ni red.
- El instalador clásico `.exe` (NSIS, asistente + firma) sigue disponible vía `npm run package` en una
  máquina con admin/Modo desarrollador + red la primera vez (config lista, DEC-019). No es un bloqueo
  del producto.

---

## DEC-021 — Vista al público: ventana espejo con un solo motor de captura

Fecha: 2026-06-29

### Contexto

La vista al público (2º monitor) debe mostrar "la misma cámara en los dos lados" y permitir, en modo
automático, que el invitado inicie e imprima. Dos ventanas no pueden ser ambas el motor de captura
sin duplicar lógica y arriesgar doble captura del dispositivo.

### Decisión

- La ventana pública (`/publico`) es un **cliente de presentación + entrada**, no el motor.
- El **operador** (`SessionScreen`) sigue siendo el único motor de captura/compose/guardado/impresión
  (flujo intacto). Publica su estado en vivo (`live:state`) en cada cambio.
- La pública abre su **propia** vista de cámara (mismo dispositivo) para el reflejo y dibuja overlays
  según el estado recibido; en modo automático envía comandos (`live:command`: start/print/finalize)
  que el operador ejecuta con sus funciones existentes.
- Botonera = adaptador de **teclado** (Enter/Espacio = acción principal, P = imprimir), listo para
  hardware físico que emita esas teclas.
- Ventana gestionada en main (`publicWindow.ts`): se coloca en el monitor externo a pantalla completa
  si existe, con el mismo `webPreferences` seguro (contextIsolation/sandbox, sin nodeIntegration).

### Consecuencias

- Cero duplicación del flujo de captura; el operador ve en su pantalla lo mismo que el público.
- ~~Si el dispositivo no permite dos lecturas simultáneas, la pública cae a cámara simulada pero los
  overlays de estado siguen funcionando.~~ (Ya no era cierto: quedaba en negro, GAP4-01; ver la
  actualización abajo.)
- ~~Las plantillas de impresión por evento alimentan el acomodo de la hoja también en el flujo
  automático.~~ **Corrección 2026-12-02:** no es cierto. La impresión rápida, el comando `print` en vivo
  y Reimprimir usan el resolvedor 4×6 de DEC-023 (auto/1-up/2-up); las plantillas de impresión por
  evento solo se usan en `/impresion`.
- **Actualización 2026-12-02:** la pública ya no cae a cámara simulada; abre exactamente la cámara de
  la sesión y, si falla, muestra aviso + Reintentar (DEC-025). El estado en vivo lleva además
  `printStatus` y `publishStatus` (DEC-024, DEC-026).

---

## DEC-022 — Control remoto por página web servida por la PC en la LAN (no APK)

Fecha: 2026-12-02

### Contexto

La Fase B dejó un servidor WebSocket (`ws://IP:41890?pin=`) sin cliente: ningún teléfono abre un QR
`ws://` y la APK (Fase C) no existía. Los comandos solo llegaban en modo automático y por el canal de la
vista pública. Auditoría: REM-01…REM-15, MAIN-14·v, MAIN-15·v, REN-M3·v.

### Decisión

- La PC sirve una **página móvil** en `http://<ip>:<puerto>/` (HTML/CSS/JS embebidos en el bundle de
  main, CSP con hashes, sin dependencias nuevas) y un WebSocket en `/ws`. Puerto por defecto **41890**;
  "Probar otro puerto" usa 41891/42890/43890/39890/45890. No hay APK: no se instala nada.
- Emparejar: el QR lleva `http://IP:puerto/#pin=NNNNNN`. El PIN va **en el fragmento** (el navegador
  no lo manda por HTTP) y se envía solo en el mensaje `auth`. PIN nuevo (`crypto`) en cada activación,
  nunca en logs.
- Límites (`REMOTE_LIMITS`): `maxPayload` 4096, auth en 5 s (4008), máx. **3 teléfonos** (4009) y 10
  sockets, 2 sockets sin PIN por IP, 4 comandos/s, heartbeat 15 s, ack del operador en 3 s. Bloqueo por
  IP: 5 PIN incorrectos → 60 s, luego doble hasta 15 min; 20 fallos en 10 min → alerta en la PC.
- HTTP: solo GET/HEAD, `Host` validado (IP o localhost en nuestro puerto, contra DNS rebinding),
  `Origin` validado en el upgrade, sin CORS, `/health` en JSON.
- **Lista blanca de 5 comandos:** `photo.start`, `photo.print`, `photo.next`, `video.start`,
  `video.stop`. Nada que borre (`retake` excluido), cambie ajustes, rotación/zoom/espejo o pantallas.
- Los comandos van por un canal propio **solo a la ventana del operador** (`remote:command`, con ack),
  funcionan en modo **manual y automático**, y solo si la pantalla dueña está montada (presencia por
  tipo `photo`/`video`). Si no: "Abre Sesión de fotos en la PC". Al teléfono va un estado reducido
  (`RemotePhotoState`/`RemoteVideoState`), nunca la clave web ni rutas.
- `handleOperator()` rechaza `remote:*` desde cualquier ventana que no sea la del operador; PIN, QR y
  comandos nunca van a la ventana pública.
- "Último invitado" en el teléfono solo toma el QR de una sesión **terminada** y se vacía al iniciar
  otra captura, cambiar de evento o reiniciar el servidor (nunca el QR de otro invitado).
- `powerSaveBlocker('prevent-app-suspension')` mientras el servidor corre; `before-quit` cierra con
  1001; "Desactivar" cierra con 4010 y libera el puerto.

### Consecuencias

- Tráfico en claro por la LAN (http/ws, sin TLS): riesgo aceptado con PIN + bloqueo + comandos no
  destructivos. **Usar red propia (router de viaje o hotspot), nunca la Wi-Fi de invitados.**
- Requiere regla de firewall de Windows para el puerto (HARDWARE.md, la corre el owner como admin).
- El teléfono imprime una vez por sesión (DEC-024); para reimprimir se usa la PC.
- La APK (Capacitor) deja de ser necesaria; queda como idea opcional.

---

## DEC-023 — Impresión directa 4×6: un solo camino, ajustes persistentes y adaptador por archivo

Fecha: 2026-12-02

### Contexto

"Imprimir" (Sesión, modo automático, teléfono) y "Reimprimir" solo exportaban un PNG con el método
`image` fijo y decían "Impresión lista". Windows/PDF cargaban la hoja como URL `data:` de 3-4 MB que
Electron 33 rechaza (>2 MB) y dejaban una ventana oculta viva. El evento usa una **inyección de tinta
de fotos con papel 4×6**. Auditoría: MAIN-01, REN-M1, MAIN-02, GAP1-01…GAP1-10, MAIN-16·v.

### Decisión

- **Un solo camino:** Imprimir de Sesión, el comando `print` en vivo (vista pública, botonera,
  teléfono) y Historial → Reimprimir llaman a `printSessionSheet` (vía `useSessionPrint`). En cada
  impresión relee los ajustes, mide la imagen final, resuelve el plan, arma la hoja, **la guarda antes
  de imprimir** (`print:print` → `print_jobs`) y devuelve un aviso honesto.
- **Ajustes persistentes** en `settings` (clave/valor, sin migración): `print_printer_name`,
  `print_method` (`windows`|`image`, def. `image`), `print_layout_mode` (`auto`|`1-up`|`2-up`),
  `print_paper_source` (`driver`|`sheet`, def. `driver`). Tarjeta "Impresora" en Configuración con hoja
  de prueba 4×6.
- **Resolvedor puro** (`resolvePrintPlan`): tira = aspecto ≤ 0.5 o ≥ 2 (el aspecto real gana a
  `format_label`); `auto` → tira 2 por hoja, postal 1 por hoja; orientación que da la celda más grande
  con el mismo margen/gap que `buildSheet`; papel siempre `4x6`; copias = `clamp(defaultCopies, 1..20)`
  = **hojas**. Sin impresora → método `image` (guarda PNG en `exports/`).
- **Adaptadores `windows`/`pdf` sin `data:`:** copian la hoja a una carpeta temporal por trabajo
  (`sheet.png` + `sheet.html` con `@page` W×H in y margen 0) y la cargan con `loadFile` en una ventana
  oculta con `contextIsolation`, `sandbox`, sin Node, **sin JavaScript**, sin preload, CSP
  `default-src 'none'; img-src file:`. La ventana se destruye y la carpeta se borra siempre (`finally`).
- Windows: valida la impresora con `getPrintersAsync` (`PRINTER_NOT_FOUND`), `silent`, márgenes
  `none`, `scaleFactor` 100, `landscape:false`; `pageSize` en micras solo con `paperSource='sheet'`;
  un reintento con tamaño explícito si Chromium dice "Invalid printer settings"; timeout **120 s**
  (`PRINT_TIMEOUT` = "sin confirmar", revisar la cola antes de reimprimir). PDF: `printToPDF` en
  pulgadas.
- Fallos con motivo + acción en `print_jobs.error_*` y en `logs/print.log` (rutas redactadas).
  Estado de Windows (fuera de línea, sin papel) = solo aviso (`PRINTER_STATUS_WARNING`).

### Consecuencias

- El driver manda el papel (4×6 sin bordes en Preferencias de Windows); "Forzar 4×6 desde la app" es
  el plan B. Es normal que una inyección sin bordes recorte 1-3 mm por lado.
- Las plantillas de impresión por evento siguen solo en `/impresion` (REN-07 parcial).
- Sin verificar en hardware real hasta conectar la impresora.

---

## DEC-024 — Candados de impresión para el evento

Fecha: 2026-12-02

### Decisión

- Un `print` del invitado, la botonera o el teléfono imprime una sesión **como máximo una vez**, sea
  cual sea el resultado (`livePrint`, ref síncrona + estado). Un toque al fondo de la vista pública
  nunca imprime; Enter/Espacio imprime una vez en revisión; `e.repeat` se ignora. El operador ve "Esta
  sesión ya se imprimió". Reimprimir a propósito: botón de la PC o Historial.
- `LiveSessionState.printStatus` (`idle|printing|sent|saved|failed`) va a la vista pública y al
  teléfono; la pública oculta Imprimir tras el primer toque.
- Nunca se mandan fotos a impresoras **virtuales o térmicas** (OneNote/PDF/XPS/Fax, POS/58mm/80mm/
  recibo/etiqueta…, heurística `classifyPrinter`): cae a imagen con aviso rojo. Elegir una en
  Configuración cambia el método a "Solo guardar imagen"; la hoja de prueba se rechaza
  (`PRINTER_NOT_SUITABLE`). Diagnóstico da error con ellas.
- Reintentar usa la impresora del trabajo mientras Windows la liste; si desapareció, la configurada.

---

## DEC-025 — Salud de cámara: nunca guardar una foto de una cámara caída

Fecha: 2026-12-02

### Decisión

- Reglas puras en `lib/camera/health.ts` aplicadas por `WebcamAdapter` + `useCamera`: estados
  `idle|starting|live|reconnecting|disconnected|error`; detecta pista terminada, silenciada (3 s de
  gracia) o congelada (5 s sin cuadro nuevo); reconexión automática con espera creciente; arranque que
  no responde falla a los 15 s.
- Antes de capturar exige un cuadro **fresco**; nunca guarda el último cuadro congelado.
- La cámara guardada se busca por id y, si cambió de puerto USB, por **nombre único**; si falta, usa la
  predeterminada con aviso y vuelve sola a la elegida al conectarla (solo entre invitados).
  "Reconectar cámara" a mitad de sesión reabre **la misma** cámara.
- La vista pública abre exactamente la cámara que toma las fotos (sin respaldo a otra) y muestra aviso +
  Reintentar si falla. Videos usa la misma lógica (1080p, 30 fps, 3 s de margen ante cortes).
  Modo doble no reemplaza la cámara guardada por una de reserva.

---

## DEC-026 — Publicación web: QR solo de la sesión en pantalla, JPG y reintento seguro

Fecha: 2026-12-02

### Decisión

- `publishTracker`/`requestGuard`: solo la publicación más reciente de la sesión en pantalla puede
  poner su QR/folio; iniciar, finalizar o repetir invalida las anteriores (REN-02/WEB-V01).
- Se publica `final.jpg` (`image/jpeg`, ~7× menos datos), aplanado sobre **blanco** (las zonas
  transparentes de la plantilla no salen negras). El PNG local no cambia.
- "QR al terminar": el reinicio de 20 s empieza al mostrar el QR o al fallar; tope de 135 s mientras
  sube; el "Siguiente" del invitado se ignora los primeros 15 s de subida; un toque al fondo nunca
  cierra el QR. `LiveSessionState.publishStatus` informa "Subiendo…"/fallo en la pública.
- `WebService` lleva un registro en memoria de subidas en curso por medio: una segunda publicación se
  une a la que corre; una forzada la espera. "Reintentar pendientes" solo toma 'failed' y 'pending' de
  más de 3 min, reutiliza la fila, limpia filas de sesiones/videos borrados, se detiene al primer fallo
  de conexión y no corre dos veces a la vez. El folio del evento se crea **una sola vez** (se
  precalienta al abrir Sesión).
- "Repetir foto" vuelve a publicar forzado con el **mismo folio** (la web deriva el folio del id de
  sesión); la página puede tardar unos minutos en mostrar la nueva.
- **No hay reintento automático** de la cola: se reintenta a mano (Página web / revisión / Historial).

---

## DEC-027 — "Repetir sesión" con confirmación; el remoto nunca borra

Fecha: 2026-12-02

### Decisión

- "Repetir sesión" abre `RepeatSessionDialog` y avisa si la sesión ya se imprimió, se guardó como
  imagen, se publicó (muestra el folio) o sigue subiendo. Al confirmar **sigue borrando** de forma
  permanente (originales + fila).
- "Cancelar sesión" tras un error de captura también pregunta si ya había resultado.
- Ningún comando remoto ni de la vista pública borra: `retake` en vivo solo abre el diálogo en la PC.

---

## DEC-028 — Web/PWA = implementación en navegador de PhotoBoothApi sobre IndexedDB + proxy del mismo origen; Electron sigue siendo el principal

Fecha: 2026-12-02

### Contexto

El owner quizá no use su laptop el sábado 5-dic y pidió que la cabina corra en un navegador,
instalable como PWA y desplegada en Vercel. La app de escritorio se estaba reconstruyendo al mismo
tiempo en `feat/rebuild-evento-5dic`, así que la versión web no podía tocar su código.

### Decisión

- Build estático del **mismo renderer** (`src/renderer`), sin bifurcarlo. `src/web/install.ts` define
  `window.photoBooth` en el navegador, implementado sobre **IndexedDB** (`idb`) con archivos como Blobs
  en las mismas rutas del data root y filas con las formas de `src/shared/types/entities.ts`.
- Se reutilizan los módulos puros del escritorio (`SettingsService`, `validateTemplate`, `sheetHtml`,
  `@shared`) detrás de una **cerca de imports** con lista permitida; lo demás es un puerto con los
  mismos textos en español, probado por paridad contra el código real del escritorio.
- Lo que un navegador no puede hacer responde `NO_DISPONIBLE_WEB` ("Esta función no está disponible en
  la versión web.") y queda fijado en el contrato: solo `remote.start/stop` (servidor LAN del control
  remoto) y `storage.pickDataRoot/setDataRoot`.
- Publicación por un **proxy del mismo origen**: `vercel.json` reenvía `/api/*` a la web de folios
  congelada; sin CORS y sin cambios en `website/`. Cola primero (la fila se crea antes de tocar la
  red) y reintento automático en la ventana del operador.
- Ningún secreto en el bundle ni en variables de Vercel: el operador escribe `UPLOAD_API_KEY` en el
  dispositivo. Proyecto Vercel **nuevo** (`mh-photo-booth-pwa`); el proyecto `website` no se toca.
- Impresión con `print()` de un iframe; sin diálogo solo con `--kiosk-printing` en el acceso directo
  del perfil dedicado. La foto siempre se guarda antes.
- **Electron sigue siendo el producto principal.** Cambios compartidos de la rama web: solo aditivos en
  `package.json`/`package-lock.json` y secciones añadidas a estos docs.

### Consecuencias

- Cuando `src/shared/types/api.ts` cambia, `npm run typecheck:pwa` falla hasta que `src/web`
  implemente el cambio (intencional).
- Los datos viven solo en el perfil de Chrome del dispositivo: exportar el evento en cada pausa;
  nunca borrar datos del sitio ni usar incógnito.
- Diferencias deliberadas con el escritorio y la lista de lo no disponible: `docs/PWA.md` §5 y §8.
- El control remoto por celular solo existe en el escritorio.
