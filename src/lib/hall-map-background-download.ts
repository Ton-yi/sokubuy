import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT } from '../domain/map-template-file.ts';
import { loadCloudMapDraftImage, type CloudMapDraft, type CloudMapScope, type HallMapBackground } from './cloud-map-drafts.ts';
import type { TemplateImage } from './map-template-package.ts';

const FALLBACK_BASENAME = 'map-background';
const MAX_FILENAME_LENGTH = 120;
const REVOKE_DELAY_MS = 1000;
const SUPPORTED_EXTENSIONS = /\.(png|jpe?g|webp)$/iu;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;

const MIME_EXTENSIONS: Readonly<Record<string, { canonical: string; accepted: readonly string[] }>> = {
  'image/png': { canonical: '.png', accepted: ['.png'] },
  'image/jpeg': { canonical: '.jpg', accepted: ['.jpg', '.jpeg'] },
  'image/webp': { canonical: '.webp', accepted: ['.webp'] },
};

export type BlobDownloadAnchor = {
  href: string;
  download: string;
  rel?: string;
  click(): void;
  remove(): void;
};

export type BlobDownloadRuntime = {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
  createAnchor(): BlobDownloadAnchor;
  appendAnchor?: (anchor: BlobDownloadAnchor) => void;
  schedule(callback: () => void, delayMs: number): unknown;
};

export type HallMapBackgroundImageLoader = (
  client: SupabaseClient,
  scope: CloudMapScope,
  draft: Pick<CloudMapDraft, 'file' | 'imageHash' | 'image' | 'imagePath'>,
  signal?: AbortSignal,
) => Promise<TemplateImage | undefined>;

function normalizeMimeType(mimeType?: string): string {
  return (mimeType ?? '').split(';', 1)[0].trim().toLowerCase();
}

export function resolveHallMapBackgroundFilename(backgroundName: string, mimeType?: string): string {
  const cleaned = backgroundName
    .replace(/[\u0000-\u001f\u007f]+/gu, '')
    .replace(/[\\/:*?"<>|]+/gu, '-')
    .trim()
    .replace(/[-\s.]+$/u, '');

  const mimeSpec = MIME_EXTENSIONS[normalizeMimeType(mimeType)];
  const existingExt = SUPPORTED_EXTENSIONS.exec(cleaned)?.[0];
  const hasMatchingExtension = existingExt
    ? (mimeSpec ? mimeSpec.accepted.includes(existingExt.toLowerCase()) : true)
    : false;

  const extension = hasMatchingExtension && existingExt ? existingExt : (mimeSpec?.canonical ?? '.png');
  const rawStem = hasMatchingExtension && existingExt
    ? cleaned.slice(0, cleaned.length - existingExt.length)
    : cleaned;

  let stem = rawStem.replace(/^[-\s.]+|[-\s.]+$/gu, '');
  if (!stem) stem = FALLBACK_BASENAME;
  else if (WINDOWS_RESERVED_NAME.test(stem)) stem = `${FALLBACK_BASENAME}-${stem}`;

  const maxStemLength = Math.max(1, MAX_FILENAME_LENGTH - [...extension].length);
  const stemChars = [...stem];
  if (stemChars.length > maxStemLength) {
    stem = stemChars.slice(0, maxStemLength).join('').replace(/[-\s.]+$/gu, '') || FALLBACK_BASENAME;
  }

  return `${stem}${extension}`;
}

export function buildHallMapBackgroundDraft(
  row: Pick<HallMapBackground, 'background' | 'imageHash' | 'imagePath'>,
): Pick<CloudMapDraft, 'file' | 'imageHash' | 'imagePath'> {
  return {
    file: {
      format: MAP_TEMPLATE_FILE_FORMAT,
      name: '底图',
      numbering: { format: 'hyphenated', numberWidth: 2 },
      cells: [],
      background: row.background,
    },
    imageHash: row.imageHash,
    imagePath: row.imagePath,
  };
}

function defaultDownloadRuntime(): BlobDownloadRuntime {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('当前环境暂不支持下载底图。');
  }
  return {
    createObjectURL: blob => URL.createObjectURL(blob),
    revokeObjectURL: url => URL.revokeObjectURL(url),
    createAnchor: () => document.createElement('a'),
    appendAnchor: anchor => {
      document.body?.append(anchor as unknown as Node);
    },
    schedule: (callback, delayMs) => (typeof window !== 'undefined' ? window.setTimeout : setTimeout)(callback, delayMs),
  };
}

export function triggerBlobDownload(
  blob: Blob,
  filename: string,
  runtime: BlobDownloadRuntime = defaultDownloadRuntime(),
): void {
  const url = runtime.createObjectURL(blob);
  let scheduledRevoke = false;
  try {
    const anchor = runtime.createAnchor();
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    runtime.appendAnchor?.(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
    }
    runtime.schedule(() => runtime.revokeObjectURL(url), REVOKE_DELAY_MS);
    scheduledRevoke = true;
  } finally {
    if (!scheduledRevoke) runtime.revokeObjectURL(url);
  }
}

export async function downloadHallMapBackground(
  client: SupabaseClient,
  scope: CloudMapScope,
  row: Pick<HallMapBackground, 'background' | 'imageHash' | 'imagePath'>,
  options: {
    signal?: AbortSignal;
    loadImage?: HallMapBackgroundImageLoader;
    runtime?: BlobDownloadRuntime;
  } = {},
): Promise<{ filename: string; image: TemplateImage }> {
  const { signal, loadImage = loadCloudMapDraftImage, runtime } = options;
  signal?.throwIfAborted();
  const image = await loadImage(client, scope, buildHallMapBackgroundDraft(row), signal);
  signal?.throwIfAborted();
  if (!image) throw new Error('云端底图暂时无法读取，请重试。');
  const filename = resolveHallMapBackgroundFilename(row.background.name, image.blob.type);
  triggerBlobDownload(image.blob, filename, runtime);
  return { filename, image };
}
