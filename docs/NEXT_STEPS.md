# NEXT_STEPS.md

> Acciones siguientes priorizadas (2026-12-02). Evento real: **sábado 2026-12-05**. Actualizar cuando
> cambien prioridades. Bugs y su severidad: `docs/BUGS_PENDING.md`.

## Urgente — antes del sábado

1. ~~Reconstruir y reinstalar la app~~ — **hecho 2026-12-02** desde `81c10ea` (CHANGELOG). Si se corrige
   algo más antes del sábado, repetir RELEASE_PACKAGING **con la app cerrada** (GAP4-10).
2. **Impresora de fotos (GAP1-04):** instalar el driver de la inyección de tinta, Preferencias de
   Windows en 4×6 / 10×15 cm **sin bordes**, papel fotográfico, calidad Foto. En la app:
   Configuración → Impresora → elegirla → "Imprimir hoja de prueba" (criterio en USER_GUIDE §3).
   Diagnóstico → Impresora en OK. Nunca POS-58 ni OneNote.
3. **Control remoto (opcional, Go/No-Go):** el owner corre la regla de firewall como admin
   (HARDWARE §Red), prueba con 2 teléfonos reales en la red del evento (TESTING_CHECKLIST §Remoto). Si
   no pasa, **dejarlo apagado**; la cabina funciona igual desde la PC.
4. **Ensayo físico completo** (TESTING_CHECKLIST §Ensayo del sábado) con la app instalada nueva, la
   plantilla real y la impresora real: 3–5 impresiones desde Sesión, modo automático / vista pública /
   teléfono y Historial → Reimprimir.
5. **Web:** crear el evento del sábado **con internet** el jueves y comprobar "Folio del evento"
   (WEB-03). Hacer una publicación real de prueba con imagen sintética. No tocar `siteUrl` ni la web.
6. **Respaldo:** con la app cerrada, copiar el data root completo a un USB hoy, el viernes tras el
   ensayo y el sábado al terminar (GAP4-05). La rama `feat/rebuild-evento-5dic` ya está en GitHub y el
   ZIP de julio respaldado fuera de D: (MAIN-03, hecho 2-dic).
7. **Decisiones del owner:** privacidad de la galería web (WEB-01: avisar "galería compartida" o no
   publicar) y semántica de copias (hojas vs tiras).

## Importante — después del evento

1. Merge de `feat/rebuild-evento-5dic` a la rama principal y etiqueta del build del evento (el push ya
   está hecho). Luego los post-evento de la revisión cruzada (BUGS_PENDING §3–§4, XR-P1…XR-P11).
2. **Dividir** `SessionScreen.tsx` (772) y `VideosScreen.tsx` (789) antes de cualquier cambio ahí
   (p. ej. mover los efectos de estado en vivo/comandos a hooks).
3. Modo automático con impresión: **auto-reset** de la revisión (REN-M2).
4. Botonera que funcione sin foco en la ventana pública (REN-11/GAP4-08) y guardar "Modo automático" /
   "QR al terminar" (GAP4-09).
5. Validar slots de foto vs fotos por sesión al iniciar y al guardar el evento (MAIN-12/REN-16/GAP3-06);
   "Marcar evento listo" con chequeos reales (GAP3-05/GAP4-06).
6. Privacidad y seguridad de la web de folios: código de anfitrión largo, folio opaco, fail-closed,
   rate limit (WEB-01/02/05, INFRA-06/07). Separar URL de API y URL pública (GAP2-01, WEB-19).
7. Cola web: crear la fila antes de la red (WEB-03), timeout en la subida directa (WEB-12),
   `/api/ping` autenticado (WEB-13), reintento automático opcional.
8. Respaldo periódico de SQLite (MAIN-10), manejo global de errores/recarga del renderer (MAIN-07),
   `powerSaveBlocker` de pantalla y `backgroundThrottling:false` (GAP3-08).
9. Videos: tope de duración y guardado en streaming (GAP3-01/REN-17); MP4 si está soportado (REN-18).
10. Impresión: usar las plantillas de impresión del evento en la impresión rápida (REN-07) si el owner
    lo quiere; comando `reprint` separado para el teléfono; `exports/` con nombres legibles + "Abrir
    carpeta" (GAP1-11); acceso a `/impresion` desde Modo evento (GAP1-12).
11. Instalador NSIS firmado en una máquina con admin/Modo desarrollador (LIM-1) y versión distinta de
    1.0.0 por build (INFRA-11).

## Después
1. Vincular "crear plantilla de impresión" al alta/edición de evento.
2. Actualizar Electron (MAIN-16/INFRA-14) con regresión completa.
3. Fusión de la web de folios con Jardines (plan F0–F3 de la auditoría): solo tras arreglar privacidad.
4. Consolidar docs de diseño antiguos como "histórico".

## Ideas futuras (post-base, ver CLAUDE.md "No hacer en la primera etapa")
- APK nativa del control remoto (ya no es necesaria: DEC-022).
- IA de poses, filtros, editor avanzado, multi-idioma, branding multi-cliente.

## Cómo continuar (mecánica)
1. Leer `CLAUDE.md` + `PROJECT_CONTEXT.md` + docs de transferencia.
2. `npm install` (si falta `node_modules`) y gate: `npm run typecheck && npm run lint && npm test && npm run build`.
3. Cambio pequeño y verificable + docs vivos.
4. Para verlo en la app instalada: reconstruir + reinstalar (`docs/PROMPTS.md`, `docs/RELEASE_PACKAGING.md`).
5. Verificación headless siempre con `PBS_DATA_ROOT` aislado (nunca el data root real del owner).

## Versión web/PWA (rama `feat/pwa-navegador`, DEC-028)

1. **Revisión y commit de S6**, luego aprobación del owner **en el chat** para crear el proyecto
   Vercel `mh-photo-booth-pwa` y desplegar a producción desde el commit etiquetado `pwa-v1.0.0`
   (`docs/PWA.md` §7). Último deploy: **viernes 2026-12-04, 18:00**; nada el sábado. Anotar el
   project ID en `docs/PWA.md`.
2. **Probes post-deploy** (`docs/PWA.md` §7): cabeceras, `sw.js` sin caché, proxy con clave falsa →
   401, `/api/media/NOPE` → 404 sin caché, BUILD_ID nuevo en Diagnóstico, `website` sin deploys nuevos.
3. **Preparar la laptop del sábado** con el owner (`docs/PWA.md` §3): perfil dedicado con
   `--kiosk-printing`, instalar, persistencia, cámara, clave, zips de plantillas y evento, QR del evento
   a la galería, impresora predeterminada.
4. **Ensayo** con el checklist de `docs/PWA.md` §9 y exportar el evento a USB.
5. Después del evento: decidir si la rama se fusiona; portar al escritorio la cola primero (WEB-03) y
   la protección zip-slip (MAIN-11) que ya tiene la web.
