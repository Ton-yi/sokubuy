import type { SupabaseClient } from '@supabase/supabase-js';
import type { CopilotAttachment } from './ai-copilot.ts';
import { operationId } from './id.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { uploadManagedMedia } from './media-storage.ts';
import { fileToManualTweetImageInput } from './tweet-ai-cropper.ts';
import { mapWithConcurrency } from './upload-concurrency.ts';

export const COPILOT_IMAGE_BUCKET = 'stallrun-copilot-images';
export const COPILOT_MAX_IMAGES = 8;
export const COPILOT_IMAGE_MAX_EDGE = 1536;
export const COPILOT_IMAGE_HD_MAX_EDGE = 2048;
export const COPILOT_IMAGE_HD_QUALITY = 0.86;
export const COPILOT_IMAGE_TARGET_BYTES = 450 * 1024;
export const COPILOT_UPLOAD_CONCURRENCY = 4;
export type UploadCopilotAttachmentOptions = { signal?: AbortSignal; bearer?: string; maxEdge?: number; quality?: number };
export type UploadCopilotImagesOptions = { signal?: AbortSignal; onProgress?: (completed: number, total: number) => void };
// Keep eight inline images below both the 12 MiB decoded and 18 MiB JSON limits.
const IMAGE_BYTES = 1.25 * 1024 * 1024;
const MAX_RETRIES = 2;
export const EXT_BY_MIME: Readonly<Record<CopilotAttachment['mimeType'], 'jpg' | 'png' | 'webp'>> = Object.freeze({
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
});

export function randomUuidLower(): string {
  return operationId().toLowerCase();
}

export function buildCopilotImagePath(
  userId: string,
  threadId: string,
  mimeType: CopilotAttachment['mimeType'],
  fileUuid: string = randomUuidLower(),
): string {
  return `${userId.toLowerCase()}/${threadId.toLowerCase()}/${fileUuid.toLowerCase()}.${EXT_BY_MIME[mimeType]}`;
}

function waitToRetry(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function uploadCopilotAttachment(
  client: SupabaseClient, userId: string, threadId: string, file: File,
  signalOrOptions?: AbortSignal | UploadCopilotAttachmentOptions,
): Promise<{ attachment: CopilotAttachment; inlineImage: { mimeType: CopilotAttachment['mimeType']; dataBase64: string } }> {
  const options: UploadCopilotAttachmentOptions = signalOrOptions && 'aborted' in signalOrOptions
    ? { signal: signalOrOptions } : signalOrOptions ?? {};
  const active = options.signal ?? new AbortController().signal;
  const maxEdge = typeof options.maxEdge === 'number' && Number.isFinite(options.maxEdge) && options.maxEdge >= 1
    ? Math.round(options.maxEdge)
    : COPILOT_IMAGE_MAX_EDGE;
  const { mimeType, dataBase64, name } = await fileToManualTweetImageInput(file, active, IMAGE_BYTES, {
    maxEdge, preferWebp: true, targetBytes: COPILOT_IMAGE_TARGET_BYTES,
    ...(options.quality !== undefined ? { quality: options.quality } : {}),
  });
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: mimeType });
  // A lost upload acknowledgement must retry the same object with identical bytes.
  const path = buildCopilotImagePath(userId, threadId, mimeType);
  let bearer = options.bearer;
  let canRefresh = bearer !== undefined;
  for (let attempt = 0; ; ) {
    active.throwIfAborted();
    bearer ??= await mapRequestBearer(client, userId, active);
    try {
      await uploadManagedMedia(client, COPILOT_IMAGE_BUCKET, path, blob, active, {
        contentType: mimeType, headers: { Authorization: bearer },
      });
      break;
    } catch (cause) {
      active.throwIfAborted();
      const error = cause as { status?: unknown; statusCode?: unknown } | null;
      const status = Number(error?.status ?? error?.statusCode);
      if (status === 401 && canRefresh) {
        canRefresh = false;
        bearer = undefined;
        continue;
      }
      if (attempt >= MAX_RETRIES || (status >= 400 && status < 500 && ![408, 409, 429].includes(status))) throw cause;
      await waitToRetry(250 * 2 ** attempt++, active);
    }
  }
  return {
    attachment: { bucket: COPILOT_IMAGE_BUCKET, path, mimeType, ...(name ? { name } : {}) },
    inlineImage: { mimeType, dataBase64 },
  };
}

export async function uploadCopilotImages(
  client: SupabaseClient, userId: string, threadId: string, files: readonly File[],
  signalOrOptions?: AbortSignal | UploadCopilotImagesOptions,
) {
  if (files.length > COPILOT_MAX_IMAGES) throw new RangeError('TOO_MANY_IMAGES');
  const options: UploadCopilotImagesOptions = signalOrOptions && 'aborted' in signalOrOptions
    ? { signal: signalOrOptions } : signalOrOptions ?? {};
  const active = options.signal ?? new AbortController().signal;
  active.throwIfAborted();
  if (!files.length) return [];
  const bearer = await mapRequestBearer(client, userId, active);
  const encodeOptions = files.length >= 1 && files.length <= 2
    ? { maxEdge: COPILOT_IMAGE_HD_MAX_EDGE, quality: COPILOT_IMAGE_HD_QUALITY }
    : { maxEdge: COPILOT_IMAGE_MAX_EDGE };
  let completed = 0;
  return mapWithConcurrency(files, COPILOT_UPLOAD_CONCURRENCY, async file => {
    const result = await uploadCopilotAttachment(client, userId, threadId, file, {
      signal: active, bearer, ...encodeOptions,
    });
    active.throwIfAborted();
    options.onProgress?.(++completed, files.length);
    return result;
  }, active);
}
