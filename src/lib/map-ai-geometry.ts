/**
 * Pure TypeScript Canvas CV geometry detector for hall floor maps.
 * Zero Python/OpenCV dependencies; runs identically in Browser Canvas, Web Workers, and Node tests.
 * Ported from the validated sokubuy-map-benchmarks Stage 1 pipeline.
 */

export type RgbaImageInput = {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
};

export type NormalizedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DetectedIsland = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  aspect: number;
  cols: 1 | 2;
  centerDividerX: number | null;
  rawRowCount: number;
  estRowsByPitch: number;
  medianRowPx: number;
  bandIndex: number;
  bandColIndex: number;
  norm: NormalizedRect;
};

export type DetectedWallCandidate = {
  id: string;
  side: 'top' | 'left' | 'right';
  x: number;
  y: number;
  w: number;
  h: number;
  estCells: number;
  norm: NormalizedRect;
};

export type MapGeometryDetectionResult = {
  imageSize: { width: number; height: number };
  globalRowPitchPx: number;
  bandCount: number;
  islands: DetectedIsland[];
  wallCandidates: DetectedWallCandidate[];
};

export type VisionImagePayload = {
  label?: string;
  mimeType: 'image/png' | 'image/jpeg';
  dataBase64: string;
};

export type VisionOverviewAndCrops = {
  overviewImage: VisionImagePayload;
  crops: VisionImagePayload[];
};

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

function median(values: readonly number[], fallback: number): number {
  if (!values.length) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Composite RGBA onto pure white and compute 8-bit grayscale luminance. */
function rgbaToGray(input: RgbaImageInput): Uint8Array {
  const { width, height, data } = input;
  const total = width * height;
  const gray = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const a = data[p + 3] / 255;
    const r = data[p] * a + 255 * (1 - a);
    const g = data[p + 1] * a + 255 * (1 - a);
    const b = data[p + 2] * a + 255 * (1 - a);
    gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return gray;
}

type RawComponent = { x: number; y: number; w: number; h: number; area: number };

/** Fast iterative 4-connected component bounding-box extraction on a binary mask (0/1). */
function extractComponents4(mask: Uint8Array, width: number, height: number): RawComponent[] {
  const visited = new Uint8Array(width * height);
  const stack = new Int32Array(Math.min(width * height, 262_144));
  const overflow: number[] = [];
  const components: RawComponent[] = [];

  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || visited[start]) continue;
    visited[start] = 1;
    let top = 0;
    overflow.length = 0;
    stack[top++] = start;

    let minX = start % width;
    let maxX = minX;
    let minY = (start - minX) / width;
    let maxY = minY;
    let area = 0;

    while (top > 0 || overflow.length > 0) {
      const idx = overflow.length > 0 ? overflow.pop()! : stack[--top];
      area++;
      const x = idx % width;
      const y = (idx - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const push = (nIdx: number) => {
        if (!mask[nIdx] || visited[nIdx]) return;
        visited[nIdx] = 1;
        if (top < stack.length) stack[top++] = nIdx;
        else overflow.push(nIdx);
      };
      if (x > 0) push(idx - 1);
      if (x + 1 < width) push(idx + 1);
      if (y > 0) push(idx - width);
      if (y + 1 < height) push(idx + width);
    }

    components.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, area });
  }
  return components;
}

function find1DPeaks(signal: Float32Array, threshold: number, minDist: number): number[] {
  const n = signal.length;
  const runs: Array<{ pos: number; val: number }> = [];
  let i = 0;
  while (i < n) {
    if (signal[i] < threshold) { i++; continue; }
    let bestPos = i;
    let bestVal = signal[i];
    i++;
    while (i < n && signal[i] >= threshold) {
      if (signal[i] > bestVal) { bestVal = signal[i]; bestPos = i; }
      i++;
    }
    runs.push({ pos: bestPos, val: bestVal });
  }
  runs.sort((a, b) => b.val - a.val);
  const kept: number[] = [];
  for (const run of runs) {
    if (kept.every(k => Math.abs(run.pos - k) >= minDist)) kept.push(run.pos);
  }
  kept.sort((a, b) => a - b);
  return kept;
}

function patchInkStats(gray: Uint8Array, width: number, x: number, y: number, bw: number, bh: number) {
  let dark = 0;
  let white = 0;
  const total = bw * bh;
  for (let row = y; row < y + bh; row++) {
    const off = row * width + x;
    for (let col = 0; col < bw; col++) {
      const g = gray[off + col];
      if (g < 80) dark++;
      if (g > 215) white++;
    }
  }
  return { darkFrac: dark / Math.max(1, total), whiteFrac: white / Math.max(1, total) };
}

function analyzeIslandGrid(gray: Uint8Array, imgW: number, x: number, y: number, bw: number, bh: number) {
  const hProfile = new Float32Array(bh);
  const vProfile = new Float32Array(bw);
  for (let ry = 0; ry < bh; ry++) {
    const off = (y + ry) * imgW + x;
    let rowInk = 0;
    for (let rx = 0; rx < bw; rx++) {
      if (gray[off + rx] < 215) {
        rowInk++;
        vProfile[rx] += 1;
      }
    }
    hProfile[ry] = rowInk / Math.max(1, bw);
  }
  for (let rx = 0; rx < bw; rx++) vProfile[rx] /= Math.max(1, bh);

  let peaks = find1DPeaks(hProfile, 0.45, 4);
  if (!peaks.length || peaks[0] > 3) peaks = [0, ...peaks];
  if (peaks[peaks.length - 1] < bh - 4) peaks = [...peaks, bh - 1];
  const diffs: number[] = [];
  for (let k = 0; k < peaks.length - 1; k++) diffs.push(peaks[k + 1] - peaks[k]);

  const vStart = Math.max(2, Math.floor(bw / 4));
  const vEnd = Math.min(bw - 2, Math.floor((3 * bw) / 4));
  let maxInnerV = 0;
  let maxInnerIdx = -1;
  for (let rx = vStart; rx < vEnd; rx++) {
    if (vProfile[rx] > maxInnerV) { maxInnerV = vProfile[rx]; maxInnerIdx = rx; }
  }
  const hasCenterDivider = maxInnerIdx >= 0 && maxInnerV >= 0.5;
  let interiorHLines = 0;
  for (let ry = 2; ry < bh - 2; ry++) {
    if (hProfile[ry] >= 0.55) interiorHLines++;
  }
  return {
    lines: peaks,
    diffs,
    rawRowCount: Math.max(1, peaks.length - 1),
    medianRowPx: Math.round(median(diffs, bh) * 1000) / 1000,
    hasCenterDivider,
    centerDividerX: hasCenterDivider ? x + maxInnerIdx : null,
    interiorHLines,
  };
}

/** Stage 1 deterministic booth-island & perimeter-wall geometry detector. */
export function detectMapGeometry(input: RgbaImageInput): MapGeometryDetectionResult {
  const { width: w, height: h } = input;
  if (w < 16 || h < 16 || input.data.length < w * h * 4) {
    return { imageSize: { width: w, height: h }, globalRowPitchPx: 8, bandCount: 0, islands: [], wallCandidates: [] };
  }

  const gray = rgbaToGray(input);
  const scale = Math.max(1, w / 1024);
  const thresh = scale >= 2 ? 210 : 220;
  const inkMask = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) inkMask[i] = gray[i] < thresh ? 1 : 0;

  const components = extractComponents4(inkMask, w, h);
  const minIslandW = Math.max(8, Math.round(9 * scale));
  const maxIslandW = Math.max(40, Math.round(36 * scale));
  const minIslandH = Math.max(25, Math.round(28 * scale));
  const maxIslandH = Math.round(0.42 * h);
  const minFragH = Math.max(5, Math.round(6 * scale));
  const maxMergeGap = scale >= 2 ? 2 : Math.max(2, Math.round(7 * scale));

  const fragments: Array<[number, number, number, number]> = [];
  for (const c of components) {
    if (c.w < minIslandW || c.w > maxIslandW || c.h < minFragH || c.h > maxIslandH) continue;
    if (c.y < Math.floor(h * 0.05) || c.y + c.h > Math.floor(h * 0.96)) continue;
    const { darkFrac, whiteFrac } = patchInkStats(gray, w, c.x, c.y, c.w, c.h);
    if (darkFrac > 0.55 || whiteFrac < 0.08) continue;
    if (c.h <= Math.round(11 * scale) && darkFrac > 0.18) continue;
    fragments.push([c.x, c.y, c.x + c.w, c.y + c.h]);
  }

  fragments.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const mergedBoxes: Array<[number, number, number, number]> = [];
  const xTol = Math.max(1, Math.round(1.5 * scale));
  for (const box of fragments) {
    let merged = false;
    for (const m of mergedBoxes) {
      if (Math.abs(m[0] - box[0]) <= xTol && Math.abs(m[2] - box[2]) <= xTol && box[1] - m[3] >= -2 && box[1] - m[3] <= maxMergeGap) {
        m[0] = Math.min(m[0], box[0]);
        m[1] = Math.min(m[1], box[1]);
        m[2] = Math.max(m[2], box[2]);
        m[3] = Math.max(m[3], box[3]);
        merged = true;
        break;
      }
    }
    if (!merged) mergedBoxes.push([...box]);
  }

  const occupied = new Uint8Array(w * h);
  type RawIsland = Omit<DetectedIsland, 'id' | 'estRowsByPitch' | 'bandIndex' | 'bandColIndex' | 'norm'> & { diffs: number[] };
  const rawIslands: RawIsland[] = [];

  for (const [x0, y0, x1, y1] of mergedBoxes) {
    const bw = x1 - x0;
    const bh = y1 - y0;
    if (bh < minIslandH || bh > maxIslandH) continue;
    const aspect = bh / Math.max(1, bw);
    if (aspect < 1.8) continue;
    const { darkFrac, whiteFrac } = patchInkStats(gray, w, x0, y0, bw, bh);
    if (darkFrac > 0.6 || whiteFrac < 0.08) continue;
    const grid = analyzeIslandGrid(gray, w, x0, y0, bw, bh);
    if (!grid.hasCenterDivider && grid.interiorHLines < 4) continue;
    // Leave thin single-column strips hugging the left/right hall walls for the perimeter wall pass.
    if (!grid.hasCenterDivider && bw <= Math.round(12 * scale) && (x0 < Math.floor(0.06 * w) || x1 > Math.floor(0.94 * w))) continue;
    if (grid.rawRowCount < 3) continue;
    rawIslands.push({
      x: x0, y: y0, w: bw, h: bh,
      aspect: Math.round(aspect * 1000) / 1000,
      cols: grid.hasCenterDivider ? 2 : 1,
      centerDividerX: grid.centerDividerX,
      rawRowCount: grid.rawRowCount,
      medianRowPx: grid.medianRowPx,
      diffs: grid.diffs,
    });
    const oy0 = Math.max(0, y0 - 2), oy1 = Math.min(h - 1, y1 + 2);
    const ox0 = Math.max(0, x0 - 2), ox1 = Math.min(w - 1, x1 + 2);
    for (let oy = oy0; oy <= oy1; oy++) occupied.fill(1, oy * w + ox0, oy * w + ox1 + 1);
  }

  // Suppress contained or strongly overlapping island boxes so compiled cells never overlap.
  rawIslands.sort((a, b) => (b.w * b.h) - (a.w * a.h));
  const keptIslands: RawIsland[] = [];
  for (const cand of rawIslands) {
    const cArea = Math.max(1, cand.w * cand.h);
    const overlapsExisting = keptIslands.some(other => {
      const ix = Math.max(0, Math.min(cand.x + cand.w, other.x + other.w) - Math.max(cand.x, other.x));
      const iy = Math.max(0, Math.min(cand.y + cand.h, other.y + other.h) - Math.max(cand.y, other.y));
      return (ix * iy) / cArea > 0.25;
    });
    if (!overlapsExisting) keptIslands.push(cand);
  }

  // Cluster islands into horizontal bands and order top-to-bottom, left-to-right.
  const bands: RawIsland[][] = [];
  if (keptIslands.length) {
    const medH = median(keptIslands.map(i => i.h), 60);
    for (const isl of [...keptIslands].sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2))) {
      const cy = isl.y + isl.h / 2;
      let placed = false;
      for (const band of bands) {
        const bandCy = band.reduce((sum, b) => sum + b.y + b.h / 2, 0) / band.length;
        if (Math.abs(cy - bandCy) < medH * 0.55) { band.push(isl); placed = true; break; }
      }
      if (!placed) bands.push([isl]);
    }
    bands.sort((a, b) => (a.reduce((s, i) => s + i.y, 0) / a.length) - (b.reduce((s, i) => s + i.y, 0) / b.length));
  }

  const validSteps = keptIslands.flatMap(i => i.diffs).filter(d => d >= 4 * scale && d <= 16 * scale);
  const globalRowPitchPx = Math.round(median(validSteps, 7 * scale) * 1000) / 1000;

  const islands: DetectedIsland[] = [];
  let islSeq = 1;
  bands.forEach((band, bandIndex) => {
    band.sort((a, b) => a.x - b.x);
    band.forEach((isl, bandColIndex) => {
      islands.push({
        id: `I${String(islSeq++).padStart(3, '0')}`,
        x: isl.x, y: isl.y, w: isl.w, h: isl.h,
        aspect: isl.aspect, cols: isl.cols, centerDividerX: isl.centerDividerX,
        rawRowCount: isl.rawRowCount,
        estRowsByPitch: Math.max(1, Math.round(isl.h / Math.max(2, globalRowPitchPx))),
        medianRowPx: isl.medianRowPx, bandIndex, bandColIndex,
        norm: { x: round6(isl.x / w), y: round6(isl.y / h), width: round6(isl.w / w), height: round6(isl.h / h) },
      });
    });
  });

  // Perimeter wall strip detection outside the island bounding box.
  const wallMask = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) wallMask[i] = gray[i] < 215 && !occupied[i] ? 1 : 0;
  const islX0 = islands.length ? Math.min(...islands.map(i => i.x)) : Math.floor(0.05 * w);
  const islY0 = islands.length ? Math.min(...islands.map(i => i.y)) : Math.floor(0.15 * h);
  const islX1 = islands.length ? Math.max(...islands.map(i => i.x + i.w)) : Math.floor(0.95 * w);
  const minDim = Math.max(5, Math.round(4.5 * scale));
  const maxWallLen = Math.round(95 * scale);
  const maxWallThick = Math.round(12 * scale);

  const wallCandidates: DetectedWallCandidate[] = [];
  for (const c of extractComponents4(wallMask, w, h)) {
    if (c.w < minDim || c.h < minDim) continue;
    const { darkFrac, whiteFrac } = patchInkStats(gray, w, c.x, c.y, c.w, c.h);
    if (darkFrac > 0.55 || whiteFrac < 0.12) continue;
    const inTop = c.y >= Math.floor(0.08 * h) && c.y <= islY0 - Math.round(5 * scale) && c.h <= maxWallThick && c.w <= maxWallLen && c.w >= c.h * 1.4;
    const inLeft = c.x + c.w <= islX0 - Math.round(4 * scale) && c.x >= Math.floor(0.005 * w) && c.y >= Math.floor(0.1 * h) && c.y <= Math.floor(0.86 * h) && c.w <= maxWallThick && c.h <= maxWallLen && c.h >= c.w * 1.4;
    const inRight = c.x >= islX1 + Math.round(4 * scale) && c.y >= Math.floor(0.1 * h) && c.y <= Math.floor(0.86 * h) && c.w <= maxWallThick * 2 && c.h <= maxWallLen && c.h >= c.w * 1.4;
    if (!inTop && !inLeft && !inRight) continue;
    const side: 'top' | 'left' | 'right' = inTop ? 'top' : inLeft ? 'left' : 'right';
    const span = side === 'top' ? c.w : c.h;
    const estCells = Math.max(1, Math.min(40, Math.round(span / Math.max(4, globalRowPitchPx))));
    wallCandidates.push({
      id: '', side, x: c.x, y: c.y, w: c.w, h: c.h, estCells,
      norm: { x: round6(c.x / w), y: round6(c.y / h), width: round6(c.w / w), height: round6(c.h / h) },
    });
  }
  wallCandidates.sort((a, b) => a.side.localeCompare(b.side) || (a.side === 'top' ? a.x - b.x : a.y - b.y));
  wallCandidates.forEach((wc, idx) => { wc.id = `W${String(idx + 1).padStart(3, '0')}`; });

  return { imageSize: { width: w, height: h }, globalRowPitchPx, bandCount: bands.length, islands, wallCandidates };
}

