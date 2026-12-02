# BUGS_PENDING.md

> Lista **viva** de bugs, riesgos y limitaciones abiertas. Fuente: auditoría de solo lectura del
> 2026-12-01 (IDs de su §3) + lo que quedó tras la rama `feat/rebuild-evento-5dic` (commits
> `a1e5964`…`ef2db8a`, 2026-12-02). Histórico de bugs viejos (BUG-001…008) en `docs/BUGS.md`.
>
> **Ya no es "Ninguno".** Hay hallazgos altos abiertos (privacidad web, respaldo de datos, hardware sin
> probar). Gate de la rama: typecheck 0 · lint 0 · **49 archivos / 482 pruebas** verdes.
>
> Zonas: **A** = app de escritorio (este repo) · **B** = web de folios (`website/`, proyecto aparte) ·
> **C** = sitio de Jardines (otro repo). "Sáb." = puede fallar o avergonzar el sábado 5-dic.
> "Parcial" = se arregló una parte; lo que falta está en la fila.

---

## 1. Abiertos — severidad crítica

Ninguno abierto en código. **GAP1-04 (hardware)** es el único bloqueo real de impresión: ver §2.

## 2. Abiertos — severidad alta

| ID | Zona | Sáb. | Qué falta | Qué hacer sin código / arreglo |
|---|---|---|---|---|
| GAP1-04 | A (hardware) | Sí | No hay impresora de fotos instalada; solo POS-58 (térmica) y OneNote | Instalar el driver de la inyección de tinta, 4×6 sin bordes, elegirla en Configuración → Impresora, hoja de prueba (USER_GUIDE §3) |
| GAP4-04 | A | Sí | **Parcial.** El código ya imprime directo y registra fallos, pero **nunca se probó con la impresora real** | Ensayo físico (TESTING_CHECKLIST) |
| WEB-01 | B | Sí | El folio individual contiene el del evento (`MH-ABCD-1A2B3C4D` → `MH-ABCD`): quitando el sufijo se ve toda la galería | Decisión de Miguel: avisar "galería compartida" o no publicar. Arreglo post-evento: código de anfitrión largo + folio opaco |
| WEB-02 | B | — | Folio de evento enumerable (4 letras, `Math.random`), sin límite de peticiones | Post-evento: ≥10 caracteres con crypto + rate limit |
| WEB-03 | A | Sí | Sin folio de evento o sin internet, la foto no entra a la cola (`ensureEventFolio` corre antes de crear la fila) | Mitigado: el folio se crea al abrir Sesión si hay web. Crear el evento **con internet** el jueves y ver "Folio del evento" |
| WEB-05 | B | — | Rutas de escritura abiertas si falta `UPLOAD_API_KEY` (fail-open) | Fail-closed + `timingSafeEqual` |
| MAIN-03 / REM-11 / INFRA-01 | A | — | **Parcial.** Push hecho el 2-dic (`origin/feat/rebuild-evento-5dic`) y ZIP de julio respaldado fuera de D: | Pendiente: merge a main + etiqueta tras el evento |
| GAP4-05 | A | Sí | Data root atado a la redirección de "Documentos" (a una carpeta de OneDrive); sin respaldo externo | Copiar `PhotoBoothData` a USB antes y después del evento. No iniciar OneDrive |
| GAP2-01 | A | Sí | `siteUrl` es base de la API **y** del QR: ponerle la URL de Jardines tumba las subidas | No tocar `siteUrl`. Post-evento: separar URL de API y URL pública |
| GAP2-02 | B | Sí | Cambiar `NEXT_PUBLIC_SITE_URL` antes del redirect = QR en 404 | No tocarla. Orden: redirect → verificar → variable |
| GAP2-04 | C | — | Llevar la página de folios a Jardines toca CSP/SW/prerender | Después del evento (F3 del plan de fusión) |
| GAP3-01 | A | Sí* | **Parcial.** Videos: ahora avisa si falla el guardado y salir a media grabación guarda el clip; **sigue sin tope de duración** y el clip vive entero en memoria | *Solo si se usan videos: clips cortos y detenerlos siempre |
| JCH-01, JCH-02, JCH-08·v | C/B | Sí | `/<CODIGO>` da 404 en Jardines; cortina negra de 8 s; `NEXT_PUBLIC_SITE_URL` como segunda palanca | No cambiar URLs antes del sábado. Opcional: redirect 307 probado |

## 3. Abiertos — severidad media

**App de escritorio (A):**

| ID | Sáb. | Qué falta |
|---|---|---|
| REN-07 / GAP1-06 | — | **Parcial.** La impresión rápida acomoda sola la tira 2×6 **dos por hoja 4×6** y la postal sola, pero **no usa las plantillas de impresión del evento** (esas siguen solo en `/impresion`) |
| REN-M2·v | Sí | **Parcial.** Ya no reimprime la foto ajena (una impresión por sesión), pero en modo automático con impresión la pantalla **no se resetea sola**: el QR/folio del invitado anterior sigue visible hasta "Siguiente" |
| REN-11 / GAP4-08 | Sí | La botonera USB solo funciona con el foco en la ventana pública; el monitor público se elige al abrir |
| GAP4-09 | Sí | "Modo automático" y "QR al terminar" no se guardan: revisarlos al entrar a Modo evento |
| MAIN-12 / REN-16 / GAP3-06 | Sí | No se compara el número de slots de foto de la plantilla con fotos por sesión; plantillas importadas sin validar |
| GAP3-05 / GAP4-06 | Sí | "Marcar evento listo" no valida nada; Diagnóstico no revisa internet, folio ni pendientes (solo la impresora ya es real) |
| GAP3-08 / MAIN-21 | Sí | **Parcial.** `powerSaveBlocker('prevent-app-suspension')` solo mientras el control remoto está activo; no evita que se apague la pantalla; `backgroundThrottling` sigue activo |
| REM-10 / INFRA-02 | Sí | Control remoto **sin prueba con teléfono real** en la red del evento; falta la regla de firewall (HARDWARE §Red) |
| INFRA-11·v | — | **Parcial.** El PIN ya tiene bloqueo por IP; la regla de firewall existente permite entrada en redes Públicas (la regla propuesta limita a `LocalSubnet`) |
| WEB-11 / GAP4-15 | — | **Parcial.** "Repetir foto" vuelve a publicar con el **mismo folio** (forzado y serializado); la web/CDN puede mostrar la foto vieja unos minutos |
| WEB-12 | — | **Parcial.** Reintentar ya no toca 'pending' recientes; la subida directa a Blob sigue **sin timeout** y con el archivo entero en memoria |
| WEB-13 / GAP4-17 | — | "Probar conexión" dice "Conectada" aunque la clave esté mal. Hacer una publicación real de prueba |
| WEB-19 / GAP2-07 | — | Dos fuentes para la URL del QR (servidor vs `siteUrl`); el QR del evento puede cambiar de dominio |
| WEB-20 | — | **Parcial.** Cola/reintento de `WebService` probados con fetch simulado; la web (B) sigue sin pruebas |
| REN-13 | — | **Parcial.** Si falla la composición se muestra el error dentro de "Tu foto está lista"; falta un botón "Reintentar composición" |
| REN-17 | — | **Parcial** (ver GAP3-01): sin duración máxima |
| REN-18 | — | Videos en WebM/VP9: el iPhone no los guarda en Fotos |
| REN-21 | — | **Parcial.** Ya hay pruebas puras del renderer (cámara, impresión, remoto); `composeSession` sigue sin pruebas |
| MAIN-07 | — | Sin manejo global de errores ni recarga del renderer si se cae |
| MAIN-08 / GAP3-10 | — | "Cambiar carpeta de datos" guarda la ruta antes de validarla y no migra datos. No usarlo esta semana |
| MAIN-10 | — | Sin respaldo periódico de SQLite |
| MAIN-11 | — | Exportar/Importar en memoria, export incompleto, riesgo Zip-Slip |
| MAIN-13 | — | Historial e Impresión leen todas las miniaturas en main (no abrirlas durante sesiones en vivo) |
| GAP3-07 | — | Se puede borrar la plantilla del evento activo sin aviso |
| GAP3-09 | — | Importar video bloquea el proceso main |
| GAP3-11 | — | Modo evento ignora los modos de captura (videos) |
| GAP4-10 | — | `Install.ps1` borra la instalación sin comprobar que la app esté cerrada: **reinstalar siempre con la app cerrada** |
| GAP4-11 | — | Logs incompletos, duplicados y en UTC |
| INFRA-08 | — | Datos en carpeta "OneDrive" sin OneDrive; respaldos viejos |
| INFRA-09 | — | La web se despliega a mano por CLI; el repo de la web es un espejo manual |
| XR-P1 | Sí* | Si la hoja del invitado anterior **sigue en cola** (spool > ~15–20 s), el toque de Imprimir del siguiente se ignora con un aviso corto. Ensayo: cronometrar una impresión real; si pasa, Historial → Reimprimir (`useSessionPrint` / `useLivePrint`) |
| XR-P2 | — | Subida grande de video sin tope de tiempo: Videos se queda en "Guardando…" y "Reintentar pendientes" desactivado (= WEB-12). El clip ya está guardado local; salir de Videos y volver |
| XR-P5 | Sí | La hoja del invitado lleva ~2–3 mm de margen blanco de la app (`sheet.ts`), la hoja de prueba no: revisar una foto real en el ensayo y subir la expansión sin bordes del driver si se ve filo |

**Web de folios (B) y Jardines (C)** — fuera de este repo, sin cambios en esta rama:
WEB-08, WEB-09, WEB-10, WEB-14, WEB-15, INFRA-03, INFRA-05, INFRA-06, INFRA-07, GAP2-08 (B) ·
JCH-03, JCH-04, JCH-05, JCH-06, JCH-07, JCH-09·v, GAP2-05, GAP2-06, INFRA-04 (C). Detalle en el
informe de auditoría §3.3, §3.5 y §3.6.

## 4. Abiertos — severidad baja

- **A:** MAIN-05 (data root en OneDrive), MAIN-06 (`safeWrite` sin reintentos), MAIN-09
  (`user_version` fuera de la transacción), MAIN-16 (Electron 33.4.11 sin soporte; = INFRA-14),
  MAIN-15 (**parcial**: validación IPC solo en impresión/copias y remoto), MAIN-17 (canal
  `videos:getDataUrl` muerto), MAIN-18 (`setFullscreen` sobre la ventana equivocada), MAIN-19
  (**parcial**: de 61 a 464 pruebas), REN-19, REN-22 (**parcial**: copias acotadas; miniaturas una por
  una), REN-23, REN-24 (`slot.rotation` ignorado), REN-25, REN-26 ("Probar cámara" espejado), REN-27,
  REN-28 (salir de Modo evento sin PIN), REN-29, GAP1-03 residual (`second-instance` enfoca
  `getAllWindows()[0]`), GAP1-11 (PNG de `exports/` con nombre UUID, sin "Abrir carpeta"), GAP1-12 (en
  Modo evento no se llega a `/impresion`), GAP3-12, GAP3-13 (**parcial**: solo `remote:*` usa
  `handleOperator`), GAP3-14…GAP3-19, GAP4-12, GAP4-16 (sesiones `in_progress` abandonadas),
  WEB-V04·v (**parcial**: `website/CONTEXT.md` corregido; el comentario de `website/lib/folio.ts` aún
  dice `NNNN`), INFRA-11 (todas las versiones se llaman 1.0.0), INFRA-15.
- **A (revisión cruzada 2-dic, post-evento):** XR-P3 (un equipo con 20 conexiones TCP ociosas bloquea a
  los teléfonos: límite global sin tope por equipo; cero riesgo en hotspot propio), XR-P4 (presupuesto
  de mensajes y backpressure para sockets emparejados), XR-P6 («Reconectar cámara» durante la gracia de
  3 s corta el clip de Videos), XR-P7 («Impresión sin confirmar» llega al invitado/teléfono como fallo),
  XR-P8 (un "Repetir" fallido en revisión menciona «Reintentar foto», botón que no existe ahí), XR-P9
  (toast "Sale una hoja" con Copias > 1 y tira 2-up), XR-P10 (Reintentar de la Cola conserva una
  impresora no fotográfica del trabajo original), XR-P11 (el exe instalado se llama «Electron» en el
  Administrador de tareas; `second-instance` enfoca `getAllWindows()[0]`).
- **B/C:** WEB-06, WEB-07, WEB-V03·v, WEB-16…WEB-23, INFRA-12·v, GAP2-10, GAP2-11, GAP2-12, INFRA-13,
  JCH-08 (slug del CRM en claro: rotarlo), JCH-09, JCH-10, JCH-11.

## 5. Pendientes de verificar en hardware real (código listo)

- Impresión silenciosa a la inyección de tinta (driver 4×6 sin bordes vs "Forzar 4×6 desde la app").
  Nunca se mandó nada a POS-58 ni OneNote.
- `PrinterInfo.status` en Windows: si Electron siempre da 0, no aparece el aviso de "fuera de línea /
  sin papel" (no rompe nada). Una USB apagada suele seguir "lista" en Windows y el trabajo espera en la
  cola.
- Control remoto con 2 teléfonos reales, en la red del evento, con la regla de firewall.
- Cámara: reconexión al desconectar el USB a mitad de sesión con la cámara del evento.

## 6. Decisiones pendientes del owner

- **Copias:** hoy `Copias` = hojas 4×6. Con tira 2×6 cada hoja ya trae 2 tiras (Copias = 1 → 2 tiras).
  No se aplicó `hojas = ceil(copias / tiras por hoja)` hasta que Miguel decida.
- **Reimpresión desde el teléfono:** el invitado/teléfono imprime **una vez por sesión**; para otra
  copia se usa Imprimir en la PC o Historial → Reimprimir. Un comando `reprint` aparte queda para después.
- **Privacidad web (WEB-01):** galería compartida avisada vs no publicar.

## 7. Limitaciones conocidas (no son bugs de código)

### LIM-1 — Instalador NSIS `.exe` no generable en este entorno
- Se entrega instalador por usuario (`release/Install.ps1`) + ZIP. Causa: `winCodeSign` necesita
  privilegio de symlink (DEC-019/020). Resolver: `npm run package` en una máquina con admin/Modo
  desarrollador + red.

### LIM-2 — Vista al público: segunda lectura de la misma cámara
- La vista pública abre **exactamente** la cámara que toma las fotos (por id). Si el driver no permite
  dos lecturas, ya **no cae a cámara simulada**: muestra un aviso con **Reintentar** y sigue
  reintentando sola (GAP4-01/REN-08). Validar en 2 monitores con la cámara del evento.

---

## 8. Corregidos en `feat/rebuild-evento-5dic` (2026-12-02)

- **Impresión (`a1e5964`):** MAIN-01, REN-M1·v, GAP1-01, MAIN-02, GAP1-02, GAP1-03 (fuga de ventana),
  MAIN-16·v, GAP1-05, GAP1-07, GAP1-08, GAP1-09, GAP1-10, MAIN-14 (fallos a `print.log`), GAP4-14,
  REN-03, REN-10 (junto con el candado de inicio de `ef2db8a`). Parciales: REN-07/GAP1-06, REN-22,
  MAIN-15, REN-M2·v, GAP4-04.
- **Sesión y web (`51d6399`):** REN-01, REN-02, WEB-V01·v, GAP4-02, WEB-04, REN-09, GAP4-03, REN-04
  (pide confirmación; al confirmar sigue borrando), REN-14, MAIN-04, GAP4-07 (reintento seguro; la doc
  ya no promete cola automática), WEB-V02·v. Parciales: WEB-11/GAP4-15, WEB-12, WEB-20.
- **Cámara (`5a27367`):** GAP3-02, REN-06, GAP3-03, GAP4-01, REN-08, REN-12, GAP3-04, REN-M4·v, REN-05.
- **Control remoto (`c482df4`, `ef2db8a`):** REM-01, REM-02, REM-03, REM-04, REM-05, REM-06, REM-07,
  REM-08, REM-09, REM-12·v, REM-13·v, REM-14·v, REM-15·v, MAIN-14·v, MAIN-15·v, REN-M3·v, REN-20,
  REN-15 (Sesión publica reposo al cerrarse), REM-12/13/14/15 (baja). Parciales: INFRA-02, INFRA-11·v,
  GAP3-13.
- **Documentación (`81c10ea`):** GAP4-13, MAIN-20 (USER_GUIDE, BUGS_PENDING, HARDWARE al día).
- **Revisión cruzada adversarial (2-dic, 10 hallazgos confirmados, ninguno crítico):**
  - S1 (`e2efbac`): un equipo **sin emparejar** podía congelar el proceso main con pings (app y
    protocolo) antes del PIN → ahora se corta al instante (`autoPong:false`).
  - S2 (`a6cecd1`): doble clic en Impresión → Cola → «Reintentar» imprimía dos veces → dedupe por
    trabajo en main + botón desactivado mientras corre.
  - S4 (`a6cecd1`): «Reintentar» seguía mandando a la cola vieja tras un "(Copia N)" → usa la cola
    configurada de la misma impresora.
  - S6 (`a6cecd1`): Diagnóstico aconsejaba "Imprimir directo" con POS-58/OneNote → ahora error con
    "elige la impresora fotográfica".
  - S3 (`bfdb2c2`): Modo doble con cámaras guardadas abría a 640×480 → el sondeo pide 1080p.
  - S5 (`bfdb2c2`): cerrar la ventana del operador dejaba viva la app tras la Vista al público → ahora
    cierra todo.
  - Docs (este commit): Copia 1, ventana en blanco, Go/No-Go del remoto, margen blanco de la hoja,
    contradicciones de push.

## Histórico (resueltos antes) — ver docs/BUGS.md
BUG-001…BUG-008 (BUG-008 critical: CSP sobre `file://` → protocolo `app://`, DEC-018).

---

## 9. Notas de la versión web/PWA (rama `feat/pwa-navegador`, DEC-028)

Sección agregada por la rama de la PWA. Los dos primeros son bugs de **escritorio** que la web ya
evita; quedan abiertos en Electron.

| ID | Zona | Sáb. | Qué falta | Qué hacer |
|---|---|---|---|---|
| WEB-03 (escritorio) | A | Sí | `WebService.publish` crea la fila de `web_uploads` **después** de `ensureEventFolio`: una publicación sin internet en el escritorio no deja nada que reintentar | La PWA crea la fila primero ("cola primero", `src/web/web/uploadQueue.ts`). Portar ese orden al escritorio después del evento |
| MAIN-11 (escritorio) | A | — | `BackupService.importEvent` escribe cada entrada `event/*` con `join(carpetaDelEvento, nombre)` sin contención: un nombre con `../` (o `..\` en Windows) escribe fuera de la carpeta del evento (zip-slip) | La PWA rechaza esos nombres antes de extraer (`src/web/zip/eventImport.ts`). Importar en el escritorio solo zips propios; portar la validación después |
| SCR-800 | A | — | `SessionScreen.tsx` tiene 772 líneas y `VideosScreen.tsx` 789, al borde del límite de 800 | Dividir antes de agregarles funciones (hooks/subcomponentes) |
| PWA-01 | Web | Sí* | Chrome no distingue "impreso" de "cancelado" en la vista previa: un trabajo cancelado queda como completado | Usar `--kiosk-printing`; la foto siempre se guarda antes |
| PWA-02 | Web | — | La impresora aparece como `chrome-default` en los avisos | Cosmético; el nombre lo fija el spec |
| PWA-03 | Web | — | Eventos o plantillas con el mismo `updatedAt` al milisegundo pueden listarse en otro orden que en el escritorio | Sin impacto práctico |
| PWA-04 | Web | Sí* | El clip de video se arma entero en memoria antes de guardarse (igual que GAP3-01 del escritorio) | Clips cortos; detenerlos siempre |

*Solo si se usa la versión web el sábado.
