# PWA.md — MH Photo Booth Studio en el navegador

> Versión web/PWA de la cabina ("Cabina en navegador"), para operar el evento del **sábado
> 2026-12-05** sin la laptop de siempre. La app de escritorio (Electron) **sigue siendo el producto
> principal** (DEC-028). Este documento es el runbook del operador y la referencia técnica de la
> versión web.

---

## 1. Estado (2026-12-02)

- **Código:** rama `feat/pwa-navegador` (worktree `D:\MIS PROYECTOS\mh-photo-booth-pwa`), rebasada
  sobre `feat/rebuild-evento-5dic` en `cb16847` (incluye `a6cecd1`: «Reintentar» sin doble impresión,
  y `bfdb2c2`: Modo doble a 1080p). Etapas S1–S6 completas y en commits.
- **Gates verdes** en el commit de S6: escritorio (`typecheck`, `lint`, 49 archivos / 482 pruebas,
  `build`) y web (`typecheck:pwa`, 43 archivos / 440 specs, `build:pwa`); tras `386b6d2`, 44 archivos /
  443 specs.
- **Antes del congelamiento (viernes 18:00):** si `feat/rebuild-evento-5dic` avanzó, rebasar esta rama
  sobre su punta verde y repetir ambos gates; la PWA reutiliza el renderer y `@shared` de escritorio.
- **Desplegada en producción** el 2026-12-02 (lo pidió el owner: "sube el photo booth en Vercel"):
  **https://mh-photo-booth-pwa.vercel.app**, proyecto `prj_xziCjxwwzfpApNOOHH4sroiqrmZR`, commit
  `386b6d2` (etiqueta `pwa-v1.0.0`, BUILD_ID `386b6d2-20261202T1459Z`). Verificado en producción:
  raíz 200 con CSP, Permissions-Policy, X-Frame-Options y HSTS; `sw.js` `no-cache`; manifest 200;
  proxy `/api/register-media` con clave errónea → 401 de la web; `/api/media/NOPE` 404 `no-store` sin
  caché; en Chrome el service worker queda activo, 22 grupos de API y cero violaciones de CSP.
  `website` sin deploys nuevos.
- **Arreglo hecho al desplegar (`386b6d2`):** en Vercel `/:path*` no cubre `/`, así que la raíz salía
  sin cabeceras de seguridad; el bloque global ahora usa `/(.*)` (spec `vercelHeaders.spec.ts`).
- **Lo que solo el owner puede verificar:** cámara real, impresora real, la clave `UPLOAD_API_KEY`,
  publicaciones reales y el ensayo en la laptop del sábado (§9).

## 2. Qué es y cómo funciona

- Es el **mismo renderer** de la app de escritorio (`src/renderer`), compilado como sitio estático.
  `src/web/install.ts` define `window.photoBooth` en el navegador, implementado sobre **IndexedDB**
  (filas con las mismas formas de `src/shared/types/entities.ts` y archivos como Blobs con las mismas
  rutas del data root de escritorio: `events/event_<e>/originals/...`, `outputs/...`, `videos/...`).
- Funciona **sin internet** después de la primera carga (service worker `sw.js`): capturar,
  componer, guardar, imprimir, reimprimir, historial y videos.
- Publicar en la página de folios pasa por un **proxy del mismo origen**: `vercel.json` reenvía
  `/api/*` a `https://website-flame-rho-35.vercel.app/api/*` (sin CORS, cero cambios a la web).
  Cola primero: la fila de subida se guarda **antes** de tocar la red; se reintenta sola al volver la
  conexión (al iniciar, al evento `online` y cada 60 s, solo en la ventana del operador).
- **Ningún secreto en el bundle ni en Vercel.** El operador escribe la clave en el dispositivo; vive
  solo en el IndexedDB de ese perfil y viaja solo como `x-api-key` (o `clientPayload` de Blob) a `/api`
  del mismo origen. El build falla si un chunk contiene un token o el valor de una variable secreta.
- Todos los datos viven **solo en ese perfil de Chrome en esa laptop**. Producción no guarda nada.

Detalle técnico: `docs/ARCHITECTURE.md` §Web/PWA y el spec en `src/web/**` (cada módulo comenta de
qué archivo de escritorio es puerto).

## 3. Preparar la laptop del sábado (jueves/viernes, con internet y con el owner)

1. Laptop Windows con **Chrome o Edge ≥ 120**, conectada a la corriente.
2. **Impresora:** ponerla como **predeterminada de Windows**. En sus Preferencias de impresión: papel
   4×6 / 10×15 cm **sin bordes**, papel fotográfico, calidad Foto. Opcional (admin): política
   `HKLM\SOFTWARE\Policies\Google\Chrome` → `PrintPreviewUseSystemDefaultPrinter = 1` (DWORD).
3. **Un solo perfil dedicado** con un acceso directo (se usa para preparar y para el evento):

   ```text
   "C:\Program Files\Google\Chrome\Application\chrome.exe" --user-data-dir="C:\MHBooth\Chrome" --app=https://mh-photo-booth-pwa.vercel.app/ --kiosk-printing
   ```

   - Cerrar **todas** las ventanas de ese perfil antes de abrirlo: los flags solo aplican al iniciar.
   - Si aún aparece la vista previa de impresión, probar agregando `--kiosk` (puede chocar con la
     ventana del público en el 2º monitor; decide el owner). Sin el flag, Chrome muestra la vista
     previa y basta con **Enter**: la foto **siempre se guarda antes** de imprimir.
4. En ese perfil:
   - Abrir la app e **instalarla** (ícono Instalar de la barra de direcciones).
     **Diagnóstico → "Almacenamiento persistente" en OK.** Si dice "no es persistente", instalarla y
     recargar; sin persistencia el navegador podría borrar datos si falta espacio.
   - **Cámara:** conceder "Permitir siempre". Elegir la cámara en Configuración → Cámara (y girarla
     si hace falta). Diagnóstico → "Permiso de cámara" en OK.
   - **Página web:** el owner escribe la `UPLOAD_API_KEY` y pulsa **Probar conexión** → debe decir
     **"Conectada (clave válida)"**. Nadie más la escribe; nunca va en un archivo, chat o captura.
   - **Plantillas y evento:** en la app de escritorio, Plantillas → Exportar (cada una) y Eventos →
     Exportar evento. Pasar los zip por USB o Drive. En la PWA: Plantillas → Importar (selección
     múltiple) y Eventos → **Importar evento** (conserva el folio web del evento). Alternativa: crear
     el evento en la PWA **con internet** y crear su folio.
   - **QR del evento:** poner como enlace QR del evento la galería
     `https://website-flame-rho-35.vercel.app/f/<FolioDelEvento>`: así cada foto impresa lleva un QR
     que funciona aunque su subida individual siga en cola.
   - **Impresora en la app:** Configuración → Impresora → "Impresora predeterminada de Windows
     (Chrome)", método Imprimir → **Imprimir hoja de prueba**.
   - **Pantalla del público:** conectar la TV, entrar una vez a Modo evento y elegir **Permitir** en
     "administrar ventanas" (Diagnóstico → "Pantalla del público en la TV").
5. Antes de irse: correr el checklist del §9 y **exportar el evento a un USB**.

## 4. Durante el evento

- Abrir siempre con el acceso directo del perfil dedicado. **Una sola ventana** de operador (una
  segunda avisa "La app ya está abierta en otra ventana" y no maneja a los invitados).
- La píldora de estado (pantallas de administración) muestra conexión, subidas pendientes y espacio.
- El aviso **"Hay una versión nueva — Actualizar"** solo aparece en pantallas de administración y
  nunca recarga solo: **no actualizar durante el evento**.
- La pantalla se mantiene encendida (Wake Lock) mientras la app está visible; aun así, plan de
  energía de Windows en "nunca suspender" y la laptop conectada.
- **Respaldo:** Eventos → Exportar evento en cada pausa y al terminar (USB). Hasta 1.8 GB sale un zip;
  más grande se exporta como **carpeta** ("comprímela con Windows para importarla en escritorio").
- **Nunca:** borrar datos del sitio, usar incógnito o invitado, cambiar de perfil, ni "Restablecer"
  Chrome. Eso borra todas las fotos del evento.

## 5. Qué no está en la versión web

| Función | Qué pasa en la web |
|---|---|
| Control remoto por celular (`remote.start/stop`) | "El control remoto por celular solo está en la app de escritorio." El resto de `remote.*` se comporta como el escritorio con el remoto apagado |
| Cambiar carpeta de datos (`storage.pickDataRoot/setDataRoot`) | "Esta función no está disponible en la versión web." Los datos viven en el navegador |
| Imprimir a PDF (método `pdf`) | 'En la versión web usa Imprimir y elige "Guardar como PDF".' |
| Impresión sin diálogo | Solo con `--kiosk-printing` en el acceso directo |
| Saber si se canceló la impresión | Chrome no lo distingue: un trabajo cancelado en la vista previa queda como completado |
| Plantillas de impresión, de video y logo en el zip del evento | El escritorio no las exporta: recrearlas en los editores web |

La impresora se llama `chrome-default` en avisos ("Enviado a chrome-default · 2 copias").

## 6. Solución de problemas

| Mensaje / síntoma | Qué hacer |
|---|---|
| "No se pudo abrir el almacenamiento del navegador." | Cerrar otras ventanas de la app y recargar (F5) |
| "El almacenamiento del navegador está lleno." | Exportar y archivar eventos anteriores o liberar disco; reintentar |
| "Sin internet: la foto (o el video) quedó en cola…" | Nada: se sube sola al volver la conexión (≤ 60 s) |
| "Falta la clave de la página web." | El owner la escribe en Página web |
| "La clave de la página web no coincide." | Volver a escribirla; Probar conexión |
| Aparece la vista previa de impresión | El perfil ya estaba abierto sin el flag: cerrar todas sus ventanas y abrir con el acceso directo; o pulsar Enter |
| No abre la pantalla del público | Permitir ventanas emergentes y "administrar ventanas" para el sitio; tocar la pantalla para continuar |
| "No hay permiso para usar la cámara." | Candado de la barra → Cámara → Permitir; "Reconectar cámara" |
| "No se pudo abrir el diálogo para guardar el archivo." | Volver a pulsar el botón (el navegador pide un clic reciente) |
| La app quedó vieja tras un deploy | En una pantalla de administración, "Actualizar" (nunca durante el evento) |

Diagnóstico (menú) junta: versión con **BUILD_ID**, persistencia, espacio libre, modo sin conexión,
conexión, permiso de cámara, pantalla del público, impresora, evento activo, página web y subidas
pendientes, más los últimos errores (solo código, módulo y mensaje; nunca nombres, folios ni claves).
"Exportar diagnóstico" guarda `diagnostics.json` + `logs.json` para soporte.

## 7. Desplegar y revertir (solo con aprobación del owner)

- **Vercel:** equipo `mh-astral-systems` (team ID `team_pSE0TmK8p4NCa4co6nf8XTGq`, no es secreto).
  Proyecto **`mh-photo-booth-pwa`**: project ID **`prj_xziCjxwwzfpApNOOHH4sroiqrmZR`** (creado el
  2026-12-02; sin Git, sin variables de entorno, framework Other). URL `https://mh-photo-booth-pwa.vercel.app`.
- El proyecto **`website`** (`prj_OT43reSp86mq72rwECAdgmbLuHvn`) **nunca se toca**: cero deploys y cero
  cambios de configuración. Su último deploy es del 2026-07-03.
- CLI fijada: **`vercel@54.18.4`** (`npx vercel@54.18.4 …`). El token es el de `vercel login` del
  owner; nunca se guarda en el repo.
- `vercel.json` vive en `src/web/public/vercel.json` y Vite lo copia a `dist/pwa`.

PowerShell, en el worktree, desde un commit **limpio y etiquetado**:

```powershell
Set-Location "D:\MIS PROYECTOS\mh-photo-booth-pwa"
git status --porcelain            # debe salir vacío: nunca desplegar un árbol sucio
npm run typecheck; if ($?) { npm run lint }; if ($?) { npm test }; if ($?) { npm run build }
npm run typecheck:pwa; if ($?) { npm run test:pwa }; if ($?) { npm run build:pwa }
git tag pwa-v1.0.0                # el commit de producción queda etiquetado
npx vercel@54.18.4 project add mh-photo-booth-pwa --scope mh-astral-systems   # una sola vez
$env:VERCEL_ORG_ID = 'team_pSE0TmK8p4NCa4co6nf8XTGq'
$env:VERCEL_PROJECT_ID = '<prj_… del proyecto nuevo>'
npx vercel@54.18.4 deploy dist/pwa --yes          # preview (protegida)
npx vercel@54.18.4 deploy dist/pwa --prod --yes   # producción
```

Si `npm ci` falla por `better-sqlite3` (Node 24 sin binario), usar `npm ci --ignore-scripts`: los
gates no necesitan el módulo nativo.

**Verificar después de cada deploy a producción** (en PowerShell usar `curl.exe`, no el alias):

```powershell
curl.exe -sI https://mh-photo-booth-pwa.vercel.app/          # 200 con CSP, Permissions-Policy y HSTS
curl.exe -sI https://mh-photo-booth-pwa.vercel.app/sw.js     # Cache-Control: no-cache
curl.exe -s -w " %{http_code}" -X POST https://mh-photo-booth-pwa.vercel.app/api/register-media -H "content-type: application/json" -H "x-api-key: wrong" -d "{}"   # 401 de la web, sin efectos
curl.exe -sI https://mh-photo-booth-pwa.vercel.app/api/media/NOPE   # dos veces: 404 de la web, nunca de caché
```

En Chrome: cero violaciones de CSP en la consola, DevTools la reporta instalable, una recarga sin
internet abre la app y **Diagnóstico muestra el BUILD_ID nuevo**. Revisar que `website` no tenga
deploys nuevos.

**Revertir:** `npx vercel@54.18.4 rollback <url-del-deploy-anterior> --scope mh-astral-systems` (o
"Promote" del deploy anterior en el panel). Los dispositivos toman el cambio con "Actualizar".

**Congelamiento:** último deploy el **viernes 2026-12-04 a las 18:00**. Nada de deploys el sábado.
Plan B: el portable de Electron (`release/…portable.exe`) con los mismos zip.

## 8. Diferencias deliberadas con el escritorio

- Cola primero: la fila de subida se crea antes del folio del evento (en escritorio, WEB-03).
- `importEvent` con protección zip-slip, máx. 600 MB por archivo, CRC verificado; conserva el folio
  web del evento; las sesiones importadas quedan `origin: 'import'` y nunca se publican.
- `templates.getImage`/`sessions.getFinal`/`videos.getDataUrl` devuelven `blob:` (escritorio: data URL
  en base64); miniaturas, logo y QR son data URL hasta 2 MB.
- Importar video acepta MP4/WEBM/MOV hasta **500 MB** (el límite de publicación).
- Probar conexión solo queda en verde con la clave válida.
- `history.exportSession` devuelve el nombre del archivo, no una ruta; `openOriginals` guarda un zip.
- Descartar sesión borra también `outputs/` (el escritorio deja la carpeta).
- Eventos o plantillas con el mismo `updatedAt` al milisegundo pueden listarse en otro orden.

## 9. Checklist de ensayo (laptop del sábado, con el owner)

Todo en verde antes de salir; anotar fecha, BUILD_ID y quién lo corrió.

- [ ] Instalada y **persistente** (Diagnóstico). BUILD_ID = el del deploy de producción.
- [ ] Cámara elegida y **girada** correctamente; vista en vivo estable.
- [ ] **20 impresiones**: sola (1 por hoja), tira 2×6 (2 por hoja) y con **copias = 2**; sin bordes;
      sin diálogo (o con Enter si `--kiosk-printing` no funciona en esa laptop).
- [ ] **Pantalla del público** en el 2º monitor (Modo evento) y vuelve al tocarla.
- [ ] El owner publica: una final **pequeña**, una **grande** (> 3.5 MB, va directo a Blob) y un
      **video**; cada QR abre en un teléfono.
- [ ] **5 sesiones en modo avión**; al volver la red, la cola se vacía en **≤ 60 s**.
- [ ] El **zip del evento** exportado se reimporta en la app de escritorio.
- [ ] **30 minutos** de prueba continua con la pantalla siempre encendida.
- [ ] Evento exportado a USB al terminar el ensayo.

## 10. Verificación automática

- `npm run test:pwa`: contrato contra `IPC_CHANNELS` (la lista `NOT_YET` queda fijada en
  `remote.start/stop` y `storage.pickDataRoot/setDataRoot`), cerca de imports, paridad contra los
  servicios reales del escritorio (eventos, sesiones, impresión, plantillas de impresión, videos y
  plantillas de video), zip de plantillas y eventos en ambos sentidos, cola de subidas con fetch
  simulado, service worker y escaneo de secretos del build.
- Smoke: `npm run preview:pwa` (puerto 4173) con cámara `mock`; el service worker y el modo sin
  conexión se prueban en Edge/Chrome aislado (el panel de navegador integrado no registra service
  workers).
