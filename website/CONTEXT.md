# CONTEXT.md — MH Photo Booth · Página Web (folios)

> **Documento principal de transferencia de la PÁGINA WEB.** Este es un proyecto **separado** del
> software de escritorio, pero **conectado** a él. Cualquier sesión/IA nueva que trabaje en la web debe
> leer este archivo primero. Mantener siempre actualizado, claro y accionable. NO copiar los MDs del
> software: la web tiene los suyos propios.

---

## 1. Objetivo

Página web pública y **elegante** donde los invitados de un evento **descargan su foto/video** con un
**número de folio** (y/o un **QR**). Cada evento tiene su propio folio maestro; cada foto/video final
tiene su folio individual. El anfitrión, con el folio del evento, ve **todo** lo del evento; el invitado,
con su folio individual, ve **solo lo suyo**.

Fuente de los medios: el **software de escritorio MH Photo Booth Studio** (cabina de fotos + modo
videos 360°) sube las fotos finales y los videos aquí vía API, por evento y con folios.

## 2. Estado actual

**Fundación v0.1 (en construcción).** Next.js (App Router) + TypeScript + Tailwind, desplegable a Vercel.
- Home: ingresar folio.
- `/f/[folio]`: galería + descarga (invitado = su medio; evento = todos).
- `/admin`: panel simple (folio de evento → todo).
- API: `POST /api/upload` (software → web), `GET /api/media/[folio]`.
- **Almacenamiento:** abstracción `lib/storage` (local en dev, Vercel Blob en prod) + índice de folios
  (`lib/db`, JSON local en dev / Vercel KV o Postgres en prod). _Wiring de nube pendiente de credenciales._

**Pendiente:** almacenamiento en nube real (Vercel Blob/KV), autenticación admin, superposiciones de
video, panel admin completo, integración final con el software.

## 3. Stack

Next.js 14 (App Router) · React 18 · TypeScript · Tailwind CSS 3 · Vercel (hosting) · Vercel Blob
(medios, prod) · almacén de folios (KV/Postgres en prod; JSON en dev). Sin backend propio: todo en
Next API routes + storage de Vercel.

## 4. Arquitectura

- `app/` — rutas (home, `/f/[folio]`, `/admin`) + `app/api/*` (upload, media).
- `lib/storage.ts` — guardar/leer binarios (local FS ↔ Vercel Blob según `BLOB_READ_WRITE_TOKEN`).
- `lib/db.ts` — índice folio→medios y evento→folios (JSON en dev; KV/Postgres en prod).
- `lib/folio.ts` — generación de folios legibles y únicos.
- `components/` — UI elegante (verde/oro, acorde a la marca).
- Auth: la subida desde el software usa `UPLOAD_API_KEY`; las páginas de folio son de solo lectura por folio.

## 5. Flujos

1. **Subida (software → web):** el software hace `POST /api/upload` (con `x-api-key`) con el binario +
   metadatos (eventFolio, tipo foto/video, nombre). La web guarda el medio, genera folio individual y
   lo asocia al evento. Responde `{ folio, url, qrUrl }`.
2. **Invitado:** entra a la web (o escanea QR) → pone su folio → ve/descarga su medio.
3. **Anfitrión/Admin:** pone el folio del evento → ve todos los medios del evento.

## 6. Folios

- **Folio de evento:** `MH-XXXX` (4 caracteres del alfabeto sin ambiguos, `lib/folio.ts`). Uno por evento.
- **Folio individual:** `MH-XXXX-<8 caracteres>` = folio del evento + los **primeros 8 caracteres
  alfanuméricos del UUID** de la sesión o video del software (`clientRef`), en mayúsculas (ej.
  `MH-7QAK-1A2B3C4D`). **No** es una secuencia tipo `-0007`. Es determinista: volver a subir la misma
  sesión ("Repetir foto" en el software) reutiliza el mismo folio y sobrescribe su registro (el CDN
  puede servir la versión vieja unos minutos).
- **Privacidad (pendiente, WEB-01):** el folio individual **contiene** el del evento; quitando el sufijo
  se llega a la galería completa. Hasta corregirlo, tratar la galería del evento como compartida.
- QR = URL directa a `/f/<folioIndividual>` (o al de evento para el anfitrión). El software publica
  `final.jpg` (`image/jpeg`) desde 2026-12-02.

## 7. Conexión con el software

El software (repo `mh-photo-booth-studio`) sube medios por API. La URL base de la web y la `UPLOAD_API_KEY`
se configuran en el software (sección "Página web / Nube"). Este repo es independiente y se despliega solo.

## 8. Variables de entorno (Vercel)

- `UPLOAD_API_KEY` — clave que el software usa para subir (obligatoria en prod).
- `BLOB_READ_WRITE_TOKEN` — token de Vercel Blob (medios en prod). Sin él, usa disco local (solo dev).
- (Opcional) `KV_*` / `POSTGRES_*` — índice de folios en prod.
- `NEXT_PUBLIC_SITE_URL` — URL pública del sitio (para armar QR/enlaces).

## 9. Cómo desplegar a Vercel

1. `vercel login` (o importar este repo desde el dashboard de Vercel).
2. En el proyecto de Vercel: agregar **Blob Store** (crea `BLOB_READ_WRITE_TOKEN`) y definir `UPLOAD_API_KEY`.
3. `vercel --prod` (o deploy automático al hacer push a `main`).
4. Copiar la URL pública → configurarla en el software.

## 10. No romper

- Un invitado **nunca** debe ver medios de otro (aislar por folio).
- Sin PII innecesaria; sin credenciales en el repo (usar env vars).
- Las páginas de folio son de solo lectura; subir requiere `UPLOAD_API_KEY`.
- Diseño elegante (no genérico): verde/oro, tipografía con carácter.

## 11. Despliegue en vivo

- **URL pública:** https://website-flame-rho-35.vercel.app
- **Proyecto Vercel:** `website` (team `mh-astral-systems`). Repo: `M1gu3hb/mh-photo-booth-web`.
- **Estado:** desplegado y respondiendo (home/admin/folio). **Falta configurar** para subidas
  persistentes: crear **Blob Store** (`BLOB_READ_WRITE_TOKEN` + `BLOB_PUBLIC_BASE_URL`), y definir
  `UPLOAD_API_KEY` + `NEXT_PUBLIC_SITE_URL` en Environment Variables; luego redeploy. Sin Blob, las
  subidas no persisten en serverless (solo dev local).
- **Redeploy:** `vercel deploy --prod --yes --scope mh-astral-systems` (desde `website/`), o push a GitHub si se conecta el repo.

## 12. Última actualización

**2026-07-02** — Folios individuales unicos+deterministas por clientRef (UUID del medio): sin contador -> sin carrera; foto y video simultaneos nunca colisionan (verificado 6 subidas concurrentes, 0 colisiones). /api/upload y /api/register-media aceptan clientRef.

**2026-07-01 (3)** — **Índice write-once (v0.2):** el bundle mutable por evento servía versiones VIEJAS por el caché CDN de Blob (los videos "no aparecían" en el folio del evento). Ahora cada escritura va a un pathname único (index/media/<FOLIO>.json) y el listado del evento se deriva con list() por prefijo (API en vivo, sin caché) — los medios aparecen al instante. Además: botón Descargar usa ?download=1 (Content-Disposition: attachment, descarga real en teléfonos).

**2026-07-01 (2)** — Client uploads directos a Blob para videos grandes: `/api/blob-token` (handleUpload, clave en clientPayload, máx 500 MB) + `/api/register-media` (registra y emite folio). El límite de 4.5 MB por request de Vercel ya no aplica a los medios.

**2026-07-01** — Blob store enlazado + UPLOAD_API_KEY + NEXT_PUBLIC_SITE_URL configurados; @vercel/blob v1 (head() para leer índice, allowOverwrite); /api/upload respeta extensión real (webm/mp4/png/jpg). E2E verificado en vivo: evento → folio → subida → página. El software (repo mh-photo-booth-studio) ya publica fotos/videos con folio+QR.

**2026-06-30** — Fundación de la web (Next.js + MDs) creada, subida a `mh-photo-booth-web` y
**desplegada a Vercel** (link arriba). Pendiente: Blob + env vars + integración con el software.
