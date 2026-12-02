# PROMPTS.md

> Prompts y comandos útiles para continuar el proyecto en otra sesión/IA.

## Arranque de sesión (pegar al inicio)

```
Antes de tocar código, lee CLAUDE.md y PROJECT_CONTEXT.md, luego
docs/ARCHITECTURE.md, docs/DATABASE.md, docs/FILE_MAP.md, docs/DECISIONS.md,
docs/BUGS_PENDING.md y docs/NEXT_STEPS.md. Inspecciona el estado real del código.
Si la doc contradice al código, actualízala antes de cambios importantes.
Respeta "Cosas que NO se deben romper" (PROJECT_CONTEXT §14). Al terminar,
actualiza la documentación viva y entrega el bloque de cierre (cambios, archivos,
docs, bugs, próximo paso).
```

## Gate de verificación (correr tras cada grupo de cambios)

```
npm run typecheck && npm run lint && npm test && npm run build
```
Esperado: typecheck 0, lint 0, 464 pruebas (o más; 48 archivos al 2026-12-02), build 0.

## Ver el cambio en la app instalada (reconstruir + reinstalar)

La app que abre el owner es el snapshot en `%LOCALAPPDATA%\Programs\MH Photo Booth Studio`, NO el
código fuente. Para que un cambio se vea:

1. `npm run build`
2. Actualizar el paquete ya ensamblado (electron-builder está bloqueado aquí, DEC-019/020): copiar
   `out/` fresco a `release/MH Photo Booth Studio-win32-x64/resources/app/out` y confirmar que las deps
   runtime (`better-sqlite3`, `ws`, `@vercel/blob`, `adm-zip`, `image-size`, `qrcode`) están en su
   `node_modules`. Ensamblado desde cero: `node_modules/electron/dist` + `resources/app/` (sin
   `default_app.asar`) + renombrar `electron.exe` → `MH Photo Booth Studio.exe`.
3. **Con la app cerrada**, `release/Instalar.bat` (instala por usuario, sin admin). Paso a paso en
   `docs/RELEASE_PACKAGING.md` §"Procedimiento actual".

> Síntoma típico: "no veo los cambios" = paquete instalado viejo. Solución = reconstruir + reinstalar.

## Verificación headless (sin abrir ventana, sin tocar datos reales)

Smoke harness en `src/main/index.ts` (env-gated). Usar el Electron del proyecto:

```
MSYS_NO_PATHCONV=1 PBS_DATA_ROOT="<rootTemporal>" PBS_SMOKE_EXIT=1 \
  PBS_SMOKE_SHOT="<salida>.png" PBS_SMOKE_ROUTE='#/impresion' \
  PBS_SMOKE_EVAL='document.querySelector(".pb-public")?"OK":"NO"' \
  node_modules/electron/dist/electron.exe . --no-sandbox --disable-gpu
```
- `PBS_DATA_ROOT` aísla un data root (no toca `Documents/PhotoBoothData` del owner). Úsalo **siempre**:
  el data root real del owner nunca se abre ni se lee desde una sesión de IA.
- **Impresión en pruebas:** nunca mandar trabajos a POS-58 ni OneNote. Sin la impresora de fotos,
  prueba el flujo con "Solo guardar imagen" (PNG en `exports/`); la ruta `windows`/`pdf` está cubierta
  por `test/main/printAdapters.test.ts` (Electron simulado).
- `MSYS_NO_PATHCONV=1` evita que Git Bash mangle `#/ruta`.
- Para capturar UI tras un click: en `PBS_SMOKE_EVAL` hacer `.click()` y `await new Promise(r=>setTimeout(r,700))`
  antes de retornar (el harness espera el promise antes de la captura).

## Sembrar datos de prueba (data root aislado)

Usar `node:sqlite` (vía `createRequire`) sobre `<root>/database/app.sqlite` tras un primer arranque
(que crea la DB). Insertar evento + plantilla (+ PNG en `<root>/templates/template_<id>/template.png`)
y `settings.active_event_id = <eventId>`. Ejemplo en el historial de la sesión 2026-06-30 (CHANGELOG).

## Reglas de oro al editar
- Mantener sincronía IPC: `shared/constants/ipc.ts` ↔ `main/ipc/<area>.handlers.ts` ↔
  `preload/index.ts` ↔ `shared/types/api.ts`.
- Colores solo por tokens (`src/renderer/styles/tokens.css`); cero hex sueltos.
- Guardar antes de imprimir; offline-first; adaptadores para hardware; sin PII.

## Versión web/PWA (rama `feat/pwa-navegador`, DEC-028)

- Trabajar solo en el worktree `D:\MIS PROYECTOS\mh-photo-booth-pwa`; nunca tocar `src/main`,
  `src/preload`, `src/renderer`, `src/shared` ni `website/` desde la rama web.
- Dependencias: si `npm ci` falla por `better-sqlite3` (Node 24 sin binario), `npm ci --ignore-scripts`.
- Gates: escritorio `npm run typecheck && npm run lint && npm test && npm run build`; web
  `npm run typecheck:pwa && npm run test:pwa && npm run build:pwa`.
- Paridad: los specs `src/web/__tests__/parity.*.spec.ts` capturan los handlers reales con
  `vi.mock('electron', …)` + `setContext(...)` y comparan código, mensaje y acción con la API web.
- Mutaciones: romper a propósito cada regla nueva (orden, validación, mensaje) y confirmar que su spec
  falla; restaurar el archivo.
- Smoke: `npm run preview:pwa` (puerto 4173) y cámara `mock`. El panel de navegador integrado **bloquea
  la cámara y no registra service workers**: para modo sin conexión y videos usar Edge aislado
  (`--headless=new --remote-debugging-port=9333 --user-data-dir=<carpeta temporal>`, y
  `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` para una cámara falsa) manejado por
  DevTools; borrar la carpeta del perfil al terminar.
- **Nunca publicar en la web real desde pruebas:** los specs simulan `fetch`; las publicaciones reales
  solo las hace el owner en el ensayo. Sin clave no se envía nada a `/api`.
- Git en Windows (`core.autocrlf=true`): el árbol de trabajo tiene CRLF; las ediciones por script
  deben aceptar `\r\n` (o usar la herramienta Edit).
