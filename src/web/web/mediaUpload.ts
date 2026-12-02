import type { upload as blobUpload } from '@vercel/blob/client';
import type { WebMediaType } from '@shared/types/entities';
import { DIRECT_UPLOAD_BASE_MS, DIRECT_UPLOAD_MIN_BYTES_PER_S, MULTIPART_THRESHOLD } from '../config';
import { missingKeyError, WebUploadError, type FolioClient } from './folioClient';

/**
 * The two ways a media file reaches the folio website (WebService.uploadSimple /
 * uploadDirect), both through the same-origin /api proxy.
 */

export type BlobUpload = typeof blobUpload;

/** What /api/upload and /api/register-media answer (its `page` is ignored on purpose). */
export interface UploadApiResponse {
  ok: boolean;
  folio?: string;
  url?: string;
}

/** The bytes one publish sends. */
export interface PublishFile {
  blob: Blob;
  name: string;
  contentType: string;
}

export interface UploadTarget {
  eventFolio: string;
  mediaType: WebMediaType;
  /** The session or video UUID: the website derives the media folio from it. */
  clientRef: string;
}

/** Multipart POST /api/upload, for files up to SIMPLE_UPLOAD_LIMIT. */
export function uploadSimple(client: FolioClient, target: UploadTarget, file: PublishFile): Promise<UploadApiResponse> {
  const form = new FormData();
  form.append('eventFolio', target.eventFolio);
  form.append('type', target.mediaType);
  form.append('name', file.name);
  form.append('clientRef', target.clientRef);
  form.append('file', new Blob([file.blob], { type: file.contentType }), file.name);
  return client.postForm<UploadApiResponse>('/upload', form);
}

/** How long one direct upload may take: generous, but a stalled link never holds the queue forever. */
export function directUploadTimeoutMs(bytes: number): number {
  return DIRECT_UPLOAD_BASE_MS + Math.ceil((bytes / DIRECT_UPLOAD_MIN_BYTES_PER_S) * 1000);
}

const errorName = (err: unknown): string => (err instanceof Error ? err.name : 'error');
const errorText = (err: unknown): string => (err instanceof Error ? err.message : '');

/**
 * Why upload() failed. No connection or our timeout → 'network' (the run stops,
 * like the desktop). A refused Blob token → the key is probed (side-effect free):
 * 401 → 'auth' (the row waits for a new key). Anything else → 'rejected' (backoff,
 * and the run goes on with the other rows).
 */
async function directFailure(client: FolioClient, err: unknown): Promise<WebUploadError> {
  const technical = `direct upload failed: ${errorName(err)}`;
  const text = errorText(err);
  if (errorName(err) === 'AbortError' || err instanceof TypeError || /aborted/i.test(text)) {
    return new WebUploadError('network', 'No se pudo subir el archivo grande.', 'Revisa tu internet y reintenta desde "Página web".', technical);
  }
  if (/client token/i.test(text) && (await client.rejectsKey())) {
    return new WebUploadError('auth', 'La clave de la página web no coincide.', 'Revisa la clave API en "Página web".', technical);
  }
  return new WebUploadError('rejected', 'No se pudo subir el archivo grande.', 'Reintenta desde "Página web".', technical);
}

/**
 * Direct-to-Blob upload for big files (Vercel functions cap bodies at ~4.5 MB).
 * handleUploadUrl is RELATIVE, so the token request goes through our /api proxy;
 * the key travels in clientPayload as the website expects. Then register-media.
 */
export async function uploadDirect(
  client: FolioClient,
  loadBlobClient: () => Promise<{ upload: BlobUpload }>,
  apiKey: string,
  target: UploadTarget,
  file: PublishFile
): Promise<UploadApiResponse> {
  client.assertOnline();
  if (!apiKey) throw missingKeyError();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? (target.mediaType === 'video' ? 'webm' : 'png');
  const pathname = `media/${target.eventFolio}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), directUploadTimeoutMs(file.blob.size));
  let uploaded: { url: string; pathname: string };
  try {
    const { upload } = await loadBlobClient();
    uploaded = await upload(pathname, new Blob([file.blob], { type: file.contentType }), {
      access: 'public',
      handleUploadUrl: '/api/blob-token',
      clientPayload: JSON.stringify({ apiKey }),
      multipart: file.blob.size > MULTIPART_THRESHOLD,
      contentType: file.contentType,
      abortSignal: controller.signal
    });
  } catch (err) {
    throw await directFailure(client, err);
  } finally {
    clearTimeout(timer);
  }
  return client.postJson<UploadApiResponse>('/register-media', {
    eventFolio: target.eventFolio,
    type: target.mediaType,
    name: file.name,
    url: uploaded.url,
    key: uploaded.pathname,
    clientRef: target.clientRef
  });
}
