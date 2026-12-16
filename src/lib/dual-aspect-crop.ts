export const LANDSCAPE_ASPECT = 16 / 9;
export const PORTRAIT_ASPECT = 9 / 16;

export interface ImageAspectSize {
  width: number;
  height: number;
}

/**
 * Normalized crop rectangle in `[0, 1]` relative to the single source image dimensions.
 * Storing both `landscape` (16:9) and `portrait` (9:16) allows one master image to drive
 * desktop wide cards and mobile vertical list thumbnails without losing composition.
 */
export interface NormCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DualAspectBannerCrop {
  landscape: NormCropRect;
  portrait: NormCropRect;
}

export interface CssImageCropTransform {
  widthPct: string;
  heightPct: string;
  leftPct: string;
  topPct: string;
}

const DEFAULT_MIN_SCALE = 0.2;
const BOUNDS_EPS = 1e-6;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function round6(value: number): number {
  return normalizeZero(Math.round(value * 1_000_000) / 1_000_000);
}

function safeImageAspect(image: ImageAspectSize): number {
  const w = Number.isFinite(image.width) && image.width > 0 ? image.width : 1600;
  const h = Number.isFinite(image.height) && image.height > 0 ? image.height : 900;
  return w / h;
}

function maxNormBoxForAspect(image: ImageAspectSize, targetAspect: number): { maxW: number; maxH: number } {
  const safeTarget = Number.isFinite(targetAspect) && targetAspect > 0 ? targetAspect : LANDSCAPE_ASPECT;
  const imgAspect = safeImageAspect(image);
  // In normalized [0,1] coords: (w * W) / (h * H) = targetAspect => w / h = targetAspect / imgAspect
  const normRatio = safeTarget / imgAspect;
  if (normRatio >= 1) {
    return { maxW: 1, maxH: 1 / normRatio };
  }
  return { maxW: normRatio, maxH: 1 };
}

/** Mirrors Postgres `private.norm_crop_rect_valid(jsonb)`. */
export function isValidNormCropRect(value: unknown): value is NormCropRect {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 4 || !keys.every(key => key === 'x' || key === 'y' || key === 'width' || key === 'height')) {
    return false;
  }
  const { x, y, width, height } = obj;
  if (
    typeof x !== 'number' || !Number.isFinite(x) ||
    typeof y !== 'number' || !Number.isFinite(y) ||
    typeof width !== 'number' || !Number.isFinite(width) ||
    typeof height !== 'number' || !Number.isFinite(height)
  ) {
    return false;
  }
  return x >= 0 && x <= 1
    && y >= 0 && y <= 1
    && width > 0 && width <= 1
    && height > 0 && height <= 1
    && x + width <= 1 + BOUNDS_EPS
    && y + height <= 1 + BOUNDS_EPS;
}

/** Mirrors Postgres `private.dual_aspect_crop_valid(jsonb)`. */
export function isValidDualAspectBannerCrop(value: unknown): value is DualAspectBannerCrop {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 2 || !Object.hasOwn(obj, 'landscape') || !Object.hasOwn(obj, 'portrait')) {
    return false;
  }
  return isValidNormCropRect(obj.landscape) && isValidNormCropRect(obj.portrait);
}

export function cloneDualAspectBannerCrop(crop: DualAspectBannerCrop): DualAspectBannerCrop {
  return {
    landscape: { x: crop.landscape.x, y: crop.landscape.y, width: crop.landscape.width, height: crop.landscape.height },
    portrait: { x: crop.portrait.x, y: crop.portrait.y, width: crop.portrait.width, height: crop.portrait.height },
  };
}

/** Order-independent structural comparison (PostgreSQL jsonb reorders keys by length). */
export function normCropRectsEqual(a: NormCropRect, b: NormCropRect, eps = 1e-6): boolean {
  return Math.abs(a.x - b.x) <= eps
    && Math.abs(a.y - b.y) <= eps
    && Math.abs(a.width - b.width) <= eps
    && Math.abs(a.height - b.height) <= eps;
}

export function dualAspectBannerCropsEqual(
  a: DualAspectBannerCrop | null | undefined,
  b: DualAspectBannerCrop | null | undefined,
  eps = 1e-6,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return normCropRectsEqual(a.landscape, b.landscape, eps)
    && normCropRectsEqual(a.portrait, b.portrait, eps);
}

export function createDefaultNormCrop(
  image: ImageAspectSize,
  targetAspect: number,
  initialScale = 1,
): NormCropRect {
  const { maxW, maxH } = maxNormBoxForAspect(image, targetAspect);
  const scale = clamp(Number.isFinite(initialScale) ? initialScale : 1, DEFAULT_MIN_SCALE, 1);
  const width = maxW * scale;
  const height = maxH * scale;
  return {
    x: round6((1 - width) / 2),
    y: round6((1 - height) / 2),
    width: round6(width),
    height: round6(height),
  };
}

export function createDefaultDualBannerCrop(image: ImageAspectSize): DualAspectBannerCrop {
  return {
    landscape: createDefaultNormCrop(image, LANDSCAPE_ASPECT, 0.92),
    portrait: createDefaultNormCrop(image, PORTRAIT_ASPECT, 0.92),
  };
}

export function clampNormCrop(
  image: ImageAspectSize,
  rect: NormCropRect,
  targetAspect: number,
  minScale = DEFAULT_MIN_SCALE,
): NormCropRect {
  const { maxW, maxH } = maxNormBoxForAspect(image, targetAspect);
  const safeMin = clamp(Number.isFinite(minScale) ? minScale : DEFAULT_MIN_SCALE, 0.05, 1);
  const rawScale = Number.isFinite(rect.width) && maxW > 0 ? rect.width / maxW : 1;
  const scale = clamp(rawScale, safeMin, 1);
  const width = maxW * scale;
  const height = maxH * scale;
  const rawX = Number.isFinite(rect.x) ? rect.x : (1 - width) / 2;
  const rawY = Number.isFinite(rect.y) ? rect.y : (1 - height) / 2;
  const x = clamp(rawX, 0, Math.max(0, 1 - width));
  const y = clamp(rawY, 0, Math.max(0, 1 - height));
  return {
    x: round6(x),
    y: round6(y),
    width: round6(width),
    height: round6(height),
  };
}

export function moveNormCrop(
  image: ImageAspectSize,
  rect: NormCropRect,
  dxNorm: number,
  dyNorm: number,
  targetAspect: number,
): NormCropRect {
  const dx = Number.isFinite(dxNorm) ? dxNorm : 0;
  const dy = Number.isFinite(dyNorm) ? dyNorm : 0;
  return clampNormCrop(
    image,
    { ...rect, x: rect.x + dx, y: rect.y + dy },
    targetAspect,
  );
}

export function scaleNormCropCentered(
  image: ImageAspectSize,
  rect: NormCropRect,
  factor: number,
  targetAspect: number,
): NormCropRect {
  const base = clampNormCrop(image, rect, targetAspect);
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const { maxW, maxH } = maxNormBoxForAspect(image, targetAspect);
  const cx = base.x + base.width / 2;
  const cy = base.y + base.height / 2;
  const nextScale = clamp((base.width / maxW) * safeFactor, DEFAULT_MIN_SCALE, 1);
  const nextW = maxW * nextScale;
  const nextH = maxH * nextScale;
  return clampNormCrop(
    image,
    { x: cx - nextW / 2, y: cy - nextH / 2, width: nextW, height: nextH },
    targetAspect,
  );
}

/**
 * Projects a normalized crop rect into absolute CSS percentages for an `<img>` or artwork
 * element placed inside an `overflow: hidden` container matching the crop's aspect ratio.
 */
const MIN_CSS_CROP_EPS = 1e-4;

export function cropToCssImageTransform(rect: NormCropRect): CssImageCropTransform {
  const w = clamp(Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 1, MIN_CSS_CROP_EPS, 1);
  const h = clamp(Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 1, MIN_CSS_CROP_EPS, 1);
  const x = clamp(Number.isFinite(rect.x) ? rect.x : 0, 0, 1 - w);
  const y = clamp(Number.isFinite(rect.y) ? rect.y : 0, 0, 1 - h);
  const fmt = (n: number) => `${normalizeZero(Math.round(n * 1000) / 1000)}%`;
  return {
    widthPct: fmt((1 / w) * 100),
    heightPct: fmt((1 / h) * 100),
    leftPct: fmt((-x / w) * 100),
    topPct: fmt((-y / h) * 100),
  };
}
