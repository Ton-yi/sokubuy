import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { MapAiVisionBlockLabel } from './map-ai-compiler.ts';
import type { MapGeometryDetectionResult, RgbaImageInput, VisionImagePayload, VisionOverviewAndCrops } from './map-ai-geometry.ts';

export type MapAiDraftResponse = {
  labels: MapAiVisionBlockLabel[];
  modelUsed: string;
  channelUsed: string;
};

export type RequestMapAiDraftInput = {
  teamId: string;
  eventId?: string | null;
  userId: string;
  detection: MapGeometryDetectionResult;
  visionPayload: VisionOverviewAndCrops;
};

const VALID_CORNERS = new Set(['top-left', 'top-right', 'bottom-left', 'bottom-right']);
const VALID_FLOWS = new Set([
  'snake', 'parallel-down', 'parallel-up', 'clockwise', 'counterclockwise',
  'left-to-right', 'right-to-left', 'top-to-bottom', 'bottom-to-top',
]);

function decodeVisionLabels(raw: unknown): MapAiVisionBlockLabel[] {
  if (!Array.isArray(raw)) return [];
  const out: MapAiVisionBlockLabel[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || typeof row.prefix !== 'string' || !row.prefix.trim()) continue;
    out.push({
      id: row.id.trim(),
      prefix: row.prefix.trim(),
      ...(typeof row.startNumber === 'number' && Number.isSafeInteger(row.startNumber) && row.startNumber >= 1
        ? { startNumber: row.startNumber } : {}),
      ...(typeof row.startCorner === 'string' && VALID_CORNERS.has(row.startCorner)
        ? { startCorner: row.startCorner as MapAiVisionBlockLabel['startCorner'] } : {}),
      ...(typeof row.flow === 'string' && VALID_FLOWS.has(row.flow)
        ? { flow: row.flow as MapAiVisionBlockLabel['flow'] } : {}),
      ...(row.split === 'single' || row.split === 'double' ? { split: row.split } : {}),
      ...(typeof row.splitReversed === 'boolean' ? { splitReversed: row.splitReversed } : {}),
      confidence: row.confidence === 'high' ? 'high' : 'medium',
    });
  }
  return out;
}

export async function requestMapAiDraftLabels(
  client: SupabaseClient,
  input: RequestMapAiDraftInput,
  signal?: AbortSignal,
): Promise<MapAiDraftResponse> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, input.userId, active);
  const candidates = [
    ...input.detection.islands.map(i => ({ id: i.id, kind: 'island' as const, cols: i.cols, rows: i.estRowsByPitch, norm: i.norm })),
    ...input.detection.wallCandidates.map(w => ({ id: w.id, kind: 'wall' as const, side: w.side, rows: w.estCells, norm: w.norm })),
  ].slice(0, 180);
  if (candidates.length === 0) {
    return { labels: [], modelUsed: 'none', channelUsed: 'local' };
  }
  return withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await client.functions.invoke('map-ai-draft', {
      body: {
        teamId: input.teamId,
        ...(input.eventId ? { eventId: input.eventId } : {}),
        imageSize: input.detection.imageSize,
        overviewImage: input.visionPayload.overviewImage,
        crops: input.visionPayload.crops,
        candidates,
      },
      headers: { Authorization: bearer },
      signal: deadline,
    });
    deadline.throwIfAborted();
    if (error) {
      const response = (error as { context?: unknown }).context;
      const status = response instanceof Response ? response.status : 0;
      if (status === 429) throw Object.assign(new Error('QUOTA_EXCEEDED'), { status });
      if (status === 403) throw Object.assign(new Error('FORBIDDEN'), { status });
      if (status === 401) throw Object.assign(new Error('UNAUTHORIZED'), { status });
      if (status === 404 || status === 503) throw Object.assign(new Error('UNAVAILABLE'), { status });
      throw Object.assign(new Error('AI_FAILED'), { status });
    }
    const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    return {
      labels: decodeVisionLabels(row.labels),
      modelUsed: typeof row.modelUsed === 'string' ? row.modelUsed : 'gemini',
      channelUsed: typeof row.channelUsed === 'string' ? row.channelUsed : 'direct',
    };
  }, 60_000);
}

/** Browser-only helper: decodes a Blob/File onto an offscreen canvas and extracts RGBA pixels for CV detection. */
export async function decodeImageBlobToRgba(blob: Blob): Promise<{
  image: HTMLImageElement;
  rgba: RgbaImageInput;
  naturalWidth: number;
  naturalHeight: number;
  scaleToNatural: number;
  revokeUrl: () => void;
}> {
  const url = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('IMAGE_DECODE_FAILED'));
      el.src = url;
    });
    const naturalWidth = image.naturalWidth || image.width;
    const naturalHeight = image.naturalHeight || image.height;
    // Cap working detection canvas at <= 2400px long edge and <= 4M pixels for mobile safety.
    const edgeScale = Math.min(1, 2400 / Math.max(1, naturalWidth, naturalHeight));
    const pixelScale = Math.min(1, Math.sqrt(4_000_000 / Math.max(1, naturalWidth * naturalHeight)));
    const downScale = Math.min(edgeScale, pixelScale);
    const width = Math.max(16, Math.round(naturalWidth * downScale));
    const height = Math.max(16, Math.round(naturalHeight * downScale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('CANVAS_UNAVAILABLE');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return {
      image,
      rgba: { width, height, data: imgData.data },
      naturalWidth,
      naturalHeight,
      scaleToNatural: naturalWidth / width,
      revokeUrl: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

/** Rescales detection coordinates from downscaled working canvas back to source image pixel dimensions. */
export function rescaleDetectionToNatural(
  detection: MapGeometryDetectionResult,
  naturalWidth: number,
  naturalHeight: number,
): MapGeometryDetectionResult {
  if (detection.imageSize.width === naturalWidth && detection.imageSize.height === naturalHeight) return detection;
  const sx = naturalWidth / Math.max(1, detection.imageSize.width);
  const sy = naturalHeight / Math.max(1, detection.imageSize.height);
  return {
    ...detection,
    imageSize: { width: naturalWidth, height: naturalHeight },
    globalRowPitchPx: Math.round(detection.globalRowPitchPx * sy * 1000) / 1000,
    islands: detection.islands.map(i => ({
      ...i,
      x: Math.round(i.x * sx), y: Math.round(i.y * sy),
      w: Math.max(1, Math.round(i.w * sx)), h: Math.max(1, Math.round(i.h * sy)),
      centerDividerX: i.centerDividerX !== null ? Math.round(i.centerDividerX * sx) : null,
      medianRowPx: Math.round(i.medianRowPx * sy * 1000) / 1000,
    })),
    wallCandidates: detection.wallCandidates.map(w => ({
      ...w,
      x: Math.round(w.x * sx), y: Math.round(w.y * sy),
      w: Math.max(1, Math.round(w.w * sx)), h: Math.max(1, Math.round(w.h * sy)),
    })),
  };
}

/** Browser-only helper: renders numbered candidate overview + 4 regional high-res crops for Gemini Vision. */
export function renderVisionOverviewAndCrops(
  source: HTMLImageElement,
  detection: MapGeometryDetectionResult,
): VisionOverviewAndCrops {
  const { width: srcW, height: srcH } = detection.imageSize;
  const scale = Math.min(1, 1440 / Math.max(1, srcW));
  const ovW = Math.max(1, Math.round(srcW * scale));
  const ovH = Math.max(1, Math.round(srcH * scale));
  const ovCanvas = document.createElement('canvas');
  ovCanvas.width = ovW;
  ovCanvas.height = ovH;
  const ctx = ovCanvas.getContext('2d');
  if (!ctx) throw new Error('CANVAS_UNAVAILABLE');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, ovW, ovH);
  ctx.drawImage(source, 0, 0, ovW, ovH);

  ctx.lineWidth = Math.max(1.5, Math.round(2 * scale));
  ctx.font = `700 ${Math.max(10, Math.round(11 * Math.max(scale, 0.85)))}px sans-serif`;
  for (const isl of detection.islands) {
    const x = isl.x * scale, y = isl.y * scale, bw = isl.w * scale, bh = isl.h * scale;
    ctx.strokeStyle = 'oklch(0.55 0.2 255)';
    ctx.strokeRect(x, y, bw, bh);
    ctx.fillStyle = 'oklch(0.98 0 0 / 0.88)';
    ctx.fillRect(x, Math.max(0, y - 14), 42, 13);
    ctx.fillStyle = 'oklch(0.4 0.2 255)';
    ctx.fillText(isl.id, x + 2, Math.max(10, y - 3));
  }
  for (const wc of detection.wallCandidates) {
    const x = wc.x * scale, y = wc.y * scale, bw = wc.w * scale, bh = wc.h * scale;
    ctx.strokeStyle = 'oklch(0.65 0.2 55)';
    ctx.strokeRect(x, y, bw, bh);
    ctx.fillStyle = 'oklch(0.45 0.18 55)';
    ctx.fillText(wc.id, x + 2, Math.max(10, y - 2));
  }

  const toPayload = (canvas: HTMLCanvasElement, label?: string): VisionImagePayload => {
    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    return { ...(label ? { label } : {}), mimeType: 'image/jpeg', dataBase64: dataUrl.replace(/^data:[^,]+,/, '') };
  };

  const crops: VisionImagePayload[] = [];
  const halfW = Math.round(srcW * 0.54);
  const halfH = Math.round(srcH * 0.54);
  const regions: Array<[string, number, number, number, number]> = [
    ['top-left', 0, 0, halfW, halfH],
    ['top-right', Math.max(0, srcW - halfW), 0, halfW, halfH],
    ['bottom-left', 0, Math.max(0, srcH - halfH), halfW, halfH],
    ['bottom-right', Math.max(0, srcW - halfW), Math.max(0, srcH - halfH), halfW, halfH],
  ];
  for (const [label, rx, ry, rw, rh] of regions) {
    const cropScale = Math.min(1, 1024 / Math.max(1, rw));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(rw * cropScale));
    c.height = Math.max(1, Math.round(rh * cropScale));
    const cctx = c.getContext('2d');
    if (!cctx) continue;
    cctx.fillStyle = 'white';
    cctx.fillRect(0, 0, c.width, c.height);
    cctx.drawImage(source, rx, ry, rw, rh, 0, 0, c.width, c.height);
    crops.push(toPayload(c, label));
  }
  return { overviewImage: toPayload(ovCanvas, 'overview'), crops };
}
