import { formatBoothCodeForDisplay } from '../domain/booths.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import type { SummaryThumbnailSource } from './reconciliation-summary-thumbnails.ts';
import {
  computeSummaryFxTotals, createDefaultSummaryCustomOptions, deriveSummaryVerificationState,
  filterSummaryRowsForOptions, getSummaryCanvasCopy, normalizeSummaryCustomOptions,
  type SummaryImageCustomOptions, type SummaryRowFilterResult,
} from './reconciliation-summary-options.ts';
import type { ReconciliationLine } from './field-reconciliation.ts';

/*
 * Stage 8D purchase-reconciliation summary image.
 *
 * The module is split in three layers so that the layout can be tested in Node
 * without a browser:
 *   1. normalized input + converters (pure)
 *   2. layout planner: text measurement -> draw ops, pagination, DPR choice (pure,
 *      the measurer is injected)
 *   3. Canvas 2D renderer + share helpers (browser only, canvas is injectable)
 * Canvas drawing uses sRGB HEX colours only (no oklch(), color-mix() or CSS vars).
 */

// ───────────────────────────── Types ─────────────────────────────

export type SummaryImageTheme = 'pine' | 'sky' | 'terracotta' | 'indigo';
export type SummaryResult = 'purchased' | 'partial' | 'unavailable' | 'cancelled';

export type SummaryImageRow = {
  key: string;
  kind?: 'item' | 'product' | 'expense';
  plannedMinor?: number | null;
  confirmed?: boolean;
  boothThumbnail?: SummaryThumbnailSource | null;
  hallName: string | null;
  boothCode: string;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  boothKey?: string;
  itemName: string;
  unitLabel?: string | null;
  customerName?: string | null;
  plannedQty: number | null;
  plannedUnitMinor: number | null;
  actualQty: number | null;
  actualUnitMinor: number | null;
  actualMinor: number | null;
  result: SummaryResult | null;
  corrected?: boolean;
  dayLabel?: string | null;
  venueName?: string | null;
  /** Shared classification from the on-screen filters; wins over the derived one when present. */
  comparisonKind?: SummaryComparisonKind;
  /** Receipt product bought for several customers and not allocated yet. */
  pendingAllocation?: SummaryPendingAllocation | null;
};

export type SummaryComparisonKind = 'diff' | 'identical' | 'pending';
export type SummaryPendingAllocation = {
  groupKey: string;
  candidateCount: number;
  productQty: number | null;
  productAmountMinor: number | null;
  productUnitMinor?: number | null;
};

export type SummaryScopeChip = { key: string; label: string; tone?: 'default' | 'accent' | 'warn' };

export type SummaryImageInput = {
  mapBoothHyphenated?: boolean;
  locale?: SupportedLocale;
  verified?: boolean;
  customOptions?: Partial<SummaryImageCustomOptions>;
  boothThumbnails?: ReadonlyMap<string, { width: number; height: number; bitmap?: CanvasImageSource }>;
  eventName: string;
  dayLabel?: string | null;
  teamName?: string | null;
  theme?: SummaryImageTheme;
  scopeChips?: SummaryScopeChip[];
  rows: SummaryImageRow[];
  fileKey?: string;
  generatedAt?: number | Date | string;
};

export type SummaryBadgeKind =
  'full' | 'short' | 'unavailable' | 'over' | 'price' | 'correction' | 'expense' | 'cancelled' | 'pending' | 'allocation' | 'diff';

export type SummaryTone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';

export type SummaryBooth = {
  boothThumbnail?: SummaryThumbnailSource | null;
  key: string;
  hallName: string | null;
  boothCode: string;
  boothName: string | null;
  boothInfoUrl: string | null;
  dayLabel: string | null;
  venueName: string | null;
  items: SummaryImageRow[];
  expenses: SummaryImageRow[];
  subtotalMinor: number | null;
};

export type SummaryStats = {
  boothCount: number;
  itemCount: number;
  plannedQty: number;
  actualQty: number;
  productMinor: number;
  expenseMinor: number;
  hasExpense: boolean;
  totalMinor: number;
  unknownAmountCount: number;
  pendingCount: number;
  diffCount: number;
};

export type SummaryMeasure = (text: string, font: string) => number;
export type SummaryTextAlign = 'left' | 'right' | 'center';
export type SummaryDrawOp =
  // Legacy palette checks read .color on all non-rect/line ops. Images have no ink.
  | { op: 'image'; key: string; x: number; y: number; w: number; h: number; r: number; angleDeg?: number; color?: never }
  | { op: 'stamp'; x: number; y: number; text: string; font: string; color: string; bg: string; border: string; angleDeg: number; w: number; h: number }
  | { op: 'rect'; x: number; y: number; w: number; h: number; r: number; fill?: string; stroke?: string; lineWidth?: number }
  | { op: 'line'; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { op: 'text'; x: number; y: number; text: string; font: string; color: string; align: SummaryTextAlign };

export type SummaryPageLayout = {
  index: number;
  count: number;
  width: number;
  height: number;
  ops: SummaryDrawOp[];
};

export type SummaryLayoutMode = 'full' | 'compact' | 'paged';

export type SummaryPlan = {
  mode: SummaryLayoutMode;
  compact: boolean;
  pages: SummaryPageLayout[];
  stats: SummaryStats;
};

// ───────────────────────────── Constants / palette ─────────────────────────────

export const SUMMARY_BRAND = '即売会オーダーメイド · ソクバイ';
export const SUMMARY_IMAGE_LOGICAL_W = 750;
export const SUMMARY_IMAGE_MAX_CANVAS_AREA = 16_777_216;
export const SUMMARY_IMAGE_MAX_CANVAS_SIDE = 16_384;
export const SUMMARY_IMAGE_AREA_MARGIN = 0.98;
export const SUMMARY_IMAGE_DPR_LADDER = [2, 1.75, 1.5, 1.25, 1] as const;
export const SUMMARY_IMAGE_COMPACT_ABOVE_H = 11_000;
export const SUMMARY_IMAGE_MAX_PAGE_H = 11_000;
export const SUMMARY_IMAGE_FILE_PREFIX = 'stallrun-reconciliation';

export const SUMMARY_PAPER = '#FBF8F2';
export const SUMMARY_INK = '#1A1F1D';
export const SUMMARY_INK_SECONDARY = '#595F5A';
export const SUMMARY_INK_SUBTLE = '#8A8F8A';
export const SUMMARY_HAIRLINE = '#E4DFD4';
export const SUMMARY_RULE = '#D6D0C2';
export const SUMMARY_CARD = '#FFFFFF';
export const SUMMARY_CHIP_BG = '#F0ECE2';
export const SUMMARY_CHIP_FG = '#3F443F';

export const SUMMARY_ACCENTS: Record<SummaryImageTheme, { accent: string; soft: string; softFg: string }> = {
  pine: { accent: '#3A6B5F', soft: '#E7EFEA', softFg: '#2C5247' },
  sky: { accent: '#3758B5', soft: '#E4EAF6', softFg: '#28408C' },
  terracotta: { accent: '#B16A2E', soft: '#F3E7D9', softFg: '#874C1D' },
  indigo: { accent: '#5A4CB2', soft: '#E9E5F3', softFg: '#3F348C' },
};

export const SUMMARY_TONES: Record<SummaryTone, { bg: string; fg: string }> = {
  ok: { bg: '#DFF2E3', fg: '#1F6B36' },
  warn: { bg: '#FBEBD0', fg: '#7A4A0D' },
  danger: { bg: '#F8DDD7', fg: '#8F3123' },
  info: { bg: '#DDE7F6', fg: '#294E90' },
  neutral: { bg: SUMMARY_CHIP_BG, fg: SUMMARY_CHIP_FG },
};

export const SUMMARY_BADGES: Record<SummaryBadgeKind, { label: string; tone: SummaryTone }> = {
  full: { label: '买全', tone: 'ok' },
  short: { label: '少货', tone: 'warn' },
  unavailable: { label: '无货', tone: 'danger' },
  over: { label: '超买', tone: 'warn' },
  price: { label: '价变', tone: 'warn' },
  correction: { label: '补正', tone: 'warn' },
  expense: { label: '摊位费', tone: 'info' },
  cancelled: { label: '取消', tone: 'danger' },
  pending: { label: '待记录', tone: 'neutral' },
  allocation: { label: '待分配', tone: 'info' },
  diff: { label: '有差异', tone: 'warn' },
};

const DIFF_BADGES: readonly SummaryBadgeKind[] = ['short', 'unavailable', 'over', 'price', 'correction', 'cancelled', 'diff'];

const FONT_SANS = '"Inter", "Noto Sans JP", "Noto Sans TC", "Microsoft JhengHei", "Hiragino Sans", "PingFang TC", sans-serif';
const FONT_MONO = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const sans = (weight: number, size: number) => `${weight} ${size}px ${FONT_SANS}`;
const mono = (weight: number, size: number) => `${weight} ${size}px ${FONT_MONO}`;

export function resolveSummaryTheme(theme: unknown): SummaryImageTheme {
  return typeof theme === 'string' && Object.prototype.hasOwnProperty.call(SUMMARY_ACCENTS, theme)
    ? theme as SummaryImageTheme : 'pine';
}

export function summaryAccent(theme: unknown) {
  return SUMMARY_ACCENTS[resolveSummaryTheme(theme)];
}

// ───────────────────────────── Formatting ─────────────────────────────

export function formatSummaryYen(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const whole = Math.trunc(value);
  const digits = String(Math.abs(whole)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${whole < 0 ? '-' : ''}¥${digits}`;
}

function toDate(value: number | Date | string | undefined): Date {
  const date = value === undefined ? new Date() : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function jstParts(value: number | Date | string | undefined) {
  const shifted = new Date(toDate(value).getTime() + 9 * 3_600_000);
  const p = (n: number, width = 2) => String(n).padStart(width, '0');
  return {
    date: `${p(shifted.getUTCFullYear(), 4)}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}`,
    time: `${p(shifted.getUTCHours())}:${p(shifted.getUTCMinutes())}`,
  };
}

export function formatSummaryTimestamp(value?: number | Date | string): string {
  const { date, time } = jstParts(value);
  return `${date} ${time} JST`;
}

function filenameSlug(source: string | undefined): string {
  const slug = (source ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
  return slug || 'event';
}

export function buildSummaryImageFilename(options: {
  fileKey?: string; eventName?: string; generatedAt?: number | Date | string; pageIndex?: number; pageCount?: number;
}): string {
  const slug = filenameSlug(options.fileKey ?? options.eventName);
  const day = jstParts(options.generatedAt).date.replaceAll('-', '');
  const count = options.pageCount ?? 1;
  const suffix = count > 1 ? `-${(options.pageIndex ?? 0) + 1}of${count}` : '';
  return `${SUMMARY_IMAGE_FILE_PREFIX}-${slug}-${day}${suffix}.png`;
}

export function filterSummaryScopeChips(
  chips: readonly SummaryScopeChip[] | undefined,
  showBoothInfo: boolean,
): SummaryScopeChip[] {
  const valid = (chips ?? []).filter(chip => Boolean(chip.label));
  if (showBoothInfo) return valid;
  return valid.filter(chip => chip.key !== 'hall' && !chip.key.startsWith('hall'));
}

export function summaryScopeChipsText(chips: readonly SummaryScopeChip[] | undefined): string {
  return (chips ?? []).map(chip => chip.label).filter(Boolean).join(' / ');
}

export function formatSummaryFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Hostname hint for the booth link, e.g. `x.com/@circle` or `example.com`. */
export function boothLinkHint(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, '').replace(/^(mobile\.)?twitter\.com$/i, 'x.com');
    if (!host) return null;
    if (host === 'x.com') {
      const first = parsed.pathname.split('/').filter(Boolean)[0];
      if (first && !['i', 'intent', 'search', 'hashtag', 'home', 'share'].includes(first.toLowerCase())) return `x.com/@${first}`;
    }
    return host;
  } catch {
    return null;
  }
}

// ───────────────────────────── Text measurement helpers ─────────────────────────────

const NO_LINE_START = new Set(Array.from('、。，．,.）)」』】〕〉》！？!?…・：；:;ー'));

function tokenize(text: string): string[] {
  return text.replace(/\s+/g, ' ').trim().match(/[A-Za-z0-9\u00C0-\u024F'’_\-.,:;!?/&+#@%()]+| |[\s\S]/gu) ?? [];
}

export function ellipsizeText(text: string, maxWidth: number, measure: (s: string) => number, ellipsis = '…'): string {
  const chars = Array.from(text.trimEnd());
  while (chars.length > 0) {
    const candidate = chars.join('') + ellipsis;
    if (measure(candidate) <= maxWidth) return candidate;
    chars.pop();
  }
  return ellipsis;
}

export function truncateText(text: string, maxWidth: number, measure: (s: string) => number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (measure(clean) <= maxWidth) return clean;
  return ellipsizeText(clean, maxWidth, measure);
}

/**
 * Greedy line wrapping for mixed CJK/Latin text. Latin words stay whole unless
 * wider than the box; closing punctuation never starts a line; text beyond
 * `maxLines` is cut and the last line ends in an ellipsis.
 */
export function wrapCanvasText(text: string, maxWidth: number, measure: (s: string) => number, maxLines = 2): string[] {
  const source = text.slice(0, 600);
  if (maxWidth <= 0 || maxLines < 1) return [''];
  const lines: string[] = [];
  let cur = '';
  const flush = () => { lines.push(cur.trimEnd()); cur = ''; };
  for (const token of tokenize(source)) {
    if (cur === '' && token === ' ') continue;
    if (measure(cur + token) <= maxWidth) { cur += token; continue; }
    if (cur !== '' && NO_LINE_START.has(token) && measure(cur) <= maxWidth) { cur += token; continue; }
    if (cur !== '') flush();
    if (token === ' ') continue;
    if (measure(token) <= maxWidth) { cur = token; continue; }
    for (const ch of Array.from(token)) {
      if (cur === '' || measure(cur + ch) <= maxWidth) cur += ch;
      else { flush(); cur = ch; }
    }
  }
  if (cur !== '') flush();
  if (lines.length === 0) return [''];
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = ellipsizeText(kept[maxLines - 1], maxWidth, measure);
  return kept;
}

// ───────────────────────────── Row normalisation / converters ─────────────────────────────

function safeMinor(value: string | number | bigint | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  try {
    const number = typeof value === 'bigint' ? Number(value) : Number(value);
    return Number.isSafeInteger(number) ? number : null;
  } catch {
    return null;
  }
}

function finiteInt(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

export function summaryRowsFromLedgerLines(
  lines: readonly ReconciliationLine[],
  getComparisonKind?: (line: ReconciliationLine) => SummaryComparisonKind,
): SummaryImageRow[] {
  return lines.map(line => {
    const pricing = line.boothPricing;
    const expense = Boolean(line.boothExpenseId);
    const original = line.originalActualMinor;
    const corrected = Boolean(line.proposal) ||
      (original !== undefined && original !== null && original !== line.actualMinor);
    const allocating = !expense && Boolean(pricing?.pendingAllocation);
    const pendingAllocation: SummaryPendingAllocation | null = allocating && pricing ? {
      groupKey: JSON.stringify([pricing.receiptId, pricing.productKey]),
      candidateCount: pricing.pendingRequestCount,
      productQty: finiteInt(pricing.productQuantity),
      productAmountMinor: finiteInt(pricing.productAmountMinor),
      productUnitMinor: finiteInt(pricing.actualUnitPriceMinor),
    } : null;
    const dayLabel = line.dayNumber !== null && line.dayNumber !== undefined ? `第 ${line.dayNumber} 日` : line.eventDay;
    const row: SummaryImageRow = {
      key: line.taskId ?? line.requestId,
      kind: expense ? 'expense' : 'item',
      hallName: line.hallName,
      boothCode: line.boothCode || '未定位摊位',
      boothName: line.boothName ?? null,
      boothInfoUrl: line.boothInfoUrl ?? null,
      boothKey: JSON.stringify([line.eventDay, line.venueName, line.hallName, line.boothCode]),
      dayLabel,
      venueName: line.venueName,
      itemName: line.itemName,
      unitLabel: line.unitLabel,
      customerName: line.customerName,
      plannedQty: expense ? null : finiteInt(line.quantityRequested),
      plannedUnitMinor: expense ? null : finiteInt(pricing?.referenceUnitPriceMinor ?? line.referencePriceMinor),
      actualQty: expense || allocating ? null : finiteInt(line.quantity),
      // A receipt product price is the shop price; line.unitPriceMinor can be a prorated allocation spend.
      actualUnitMinor: expense || allocating ? null : pricing ? finiteInt(pricing.actualUnitPriceMinor) : finiteInt(line.unitPriceMinor),
      actualMinor: allocating ? null : safeMinor(line.actualMinor),
      result: expense || allocating ? null : line.resultStatus,
      corrected,
      pendingAllocation,
    };
    if (getComparisonKind) row.comparisonKind = getComparisonKind(line);
    return row;
  });
}

export type FieldComparisonSummarySource = {
  confirmed?: boolean;
  boothThumbnail?: SummaryThumbnailSource | null;
  taskId: string;
  boothCode: string;
  boothName?: string | null;
  hallName: string | null;
  boothInfoUrl?: string | null;
  itemName: string;
  unitLabel?: string | null;
  customerName?: string | null;
  quantityRequested: number;
  referenceUnitPriceMinor: number | null;
  purchase?: {
    quantity: number;
    unitPriceMinor: number | null;
    amountMinor: number | null;
    resultStatus: SummaryResult;
  } | null;
  receiptProduct?: { referenceUnitPriceMinor?: number | null; actualUnitPriceMinor?: number | null } | null;
  corrected?: boolean;
  boothKey?: string;
  dayLabel?: string | null;
  venueName?: string | null;
  comparisonKind?: SummaryComparisonKind;
  pendingAllocation?: SummaryPendingAllocation | null;
};

export function summaryRowFromFieldComparison(src: FieldComparisonSummarySource): SummaryImageRow {
  const allocating = Boolean(src.pendingAllocation);
  const purchase = allocating ? null : src.purchase ?? null;
  const product = src.receiptProduct ?? null;
  const row: SummaryImageRow = {
    key: src.taskId,
    kind: 'item',
    hallName: src.hallName,
    boothCode: src.boothCode || '未定位摊位',
    boothName: src.boothName ?? null,
    boothInfoUrl: src.boothInfoUrl ?? null,
    dayLabel: src.dayLabel ?? null,
    venueName: src.venueName ?? null,
    itemName: src.itemName,
    unitLabel: src.unitLabel,
    customerName: src.customerName,
    plannedQty: finiteInt(src.quantityRequested),
    plannedUnitMinor: finiteInt(product?.referenceUnitPriceMinor ?? src.referenceUnitPriceMinor),
    actualQty: purchase ? finiteInt(purchase.quantity) : null,
    // With a receipt product the shop price is authoritative; purchase.unitPriceMinor may be a prorated allocation.
    actualUnitMinor: purchase ? finiteInt(product ? product.actualUnitPriceMinor : purchase.unitPriceMinor) : null,
    actualMinor: purchase ? finiteInt(purchase.amountMinor) : null,
    result: purchase ? purchase.resultStatus : null,
    corrected: src.corrected,
    pendingAllocation: src.pendingAllocation ?? null,
  };
  if (src.confirmed !== undefined) row.confirmed = src.confirmed;
  if (src.boothThumbnail !== undefined) row.boothThumbnail = src.boothThumbnail;
  if (src.boothKey !== undefined) row.boothKey = src.boothKey;
  if (src.comparisonKind !== undefined) row.comparisonKind = src.comparisonKind;
  return row;
}

export function deriveSummaryRowBadges(row: SummaryImageRow): SummaryBadgeKind[] {
  if (row.kind === 'expense') return ['expense'];
  const badges = deriveBaseBadges(row);
  if (row.comparisonKind === 'identical') {
    return badges.filter(badge => badge !== 'short' && badge !== 'over' && badge !== 'price');
  }
  if (row.comparisonKind === 'diff' && !badges.some(badge => DIFF_BADGES.includes(badge))) badges.push('diff');
  return badges;
}

function deriveBaseBadges(row: SummaryImageRow): SummaryBadgeKind[] {
  const badges: SummaryBadgeKind[] = [];
  if (row.pendingAllocation) badges.push('allocation');
  else if (row.result === 'cancelled') badges.push('cancelled');
  else if (row.result === 'unavailable') badges.push('unavailable');
  else if (row.actualQty === null && row.result === null) badges.push('pending');
  else {
    const planned = row.plannedQty;
    const actual = row.actualQty ?? 0;
    if (row.result === 'partial') badges.push('short');
    else if (planned !== null && actual < planned) badges.push('short');
    else if (planned !== null && actual > planned) badges.push('over');
    else if (planned !== null) badges.push('full');
    if (row.plannedUnitMinor !== null && row.actualUnitMinor !== null && row.plannedUnitMinor !== row.actualUnitMinor) {
      badges.push('price');
    }
  }
  if (row.corrected) badges.push('correction');
  return badges;
}

export function isSummaryDiffRow(row: SummaryImageRow): boolean {
  if (row.kind !== 'expense' && row.comparisonKind) return row.comparisonKind === 'diff';
  return deriveSummaryRowBadges(row).some(badge => DIFF_BADGES.includes(badge));
}

/**
 * Receipt products bought for several customers and not allocated yet. Mirrors
 * `ledgerTotal`: the product money/quantity counts once, and only when every
 * candidate row of the receipt is present; otherwise the amount stays unknown.
 */
export function summaryAllocationTotals(rows: readonly SummaryImageRow[]) {
  const groups = new Map<string, SummaryImageRow[]>();
  for (const row of rows) {
    if (row.kind === 'expense' || !row.pendingAllocation) continue;
    const group = groups.get(row.pendingAllocation.groupKey);
    if (group) group.push(row);
    else groups.set(row.pendingAllocation.groupKey, [row]);
  }
  let qty = 0;
  let minor = 0;
  let unknown = 0;
  for (const group of groups.values()) {
    const info = group[0].pendingAllocation!;
    if (group.length === info.candidateCount && info.productAmountMinor !== null) {
      minor += info.productAmountMinor;
      qty += info.productQty ?? 0;
    } else unknown++;
  }
  return { qty, minor, unknown, groups: groups.size };
}

export function groupSummaryBooths(rows: readonly SummaryImageRow[]): SummaryBooth[] {
  const booths = new Map<string, SummaryBooth>();
  const members = new Map<string, SummaryImageRow[]>();
  for (const row of rows) {
    const key = row.boothKey ?? JSON.stringify([row.dayLabel ?? '', row.venueName ?? '', row.hallName ?? '', row.boothCode]);
    let booth = booths.get(key);
    if (!booth) {
      booth = { key, hallName: row.hallName, boothCode: row.boothCode, boothName: null, boothInfoUrl: null,
        dayLabel: row.dayLabel ?? null, venueName: row.venueName ?? null, items: [], expenses: [], subtotalMinor: null };
      booths.set(key, booth);
      members.set(key, []);
    }
    if (!booth.boothThumbnail && (row.boothThumbnail?.path?.trim() || row.boothThumbnail?.url?.trim())) {
      booth.boothThumbnail = row.boothThumbnail;
    }
    if (!booth.boothName && row.boothName) booth.boothName = row.boothName;
    if (!booth.boothInfoUrl && row.boothInfoUrl) booth.boothInfoUrl = row.boothInfoUrl;
    (row.kind === 'expense' ? booth.expenses : booth.items).push(row);
    members.get(key)!.push(row);
    if (row.actualMinor !== null) booth.subtotalMinor = (booth.subtotalMinor ?? 0) + row.actualMinor;
  }
  for (const [key, booth] of booths) {
    const allocation = summaryAllocationTotals(members.get(key)!);
    // A customer filter can exclude other candidates from a priced receipt.
    // None of that known payment is attributable to this subset.
    if (allocation.groups > allocation.unknown || members.get(key)!.some(row => row.pendingAllocation?.productAmountMinor != null)) {
      booth.subtotalMinor = (booth.subtotalMinor ?? 0) + allocation.minor;
    }
  }
  return [...booths.values()];
}

export function computeSummaryStats(rows: readonly SummaryImageRow[]): SummaryStats {
  const stats: SummaryStats = { boothCount: groupSummaryBooths(rows).length, itemCount: 0, plannedQty: 0, actualQty: 0,
    productMinor: 0, expenseMinor: 0, hasExpense: false, totalMinor: 0, unknownAmountCount: 0, pendingCount: 0, diffCount: 0 };
  for (const row of rows) {
    if (row.kind === 'expense') {
      stats.hasExpense = true;
      if (row.actualMinor === null) stats.unknownAmountCount++;
      stats.expenseMinor += row.actualMinor ?? 0;
      continue;
    }
    stats.itemCount++;
    stats.plannedQty += row.plannedQty ?? 0;
    stats.actualQty += row.actualQty ?? 0;
    stats.productMinor += row.actualMinor ?? 0;
    if (row.actualMinor === null && !row.pendingAllocation
      && ((row.actualQty ?? 0) > 0 || row.result === 'purchased' || row.result === 'partial')) stats.unknownAmountCount++;
    if (isSummaryDiffRow(row)) stats.diffCount++;
    const badges = deriveSummaryRowBadges(row);
    if (badges.includes('pending') || badges.includes('allocation')) stats.pendingCount++;
  }
  const allocation = summaryAllocationTotals(rows);
  stats.actualQty += allocation.qty;
  stats.productMinor += allocation.minor;
  stats.unknownAmountCount += allocation.unknown;
  stats.totalMinor = stats.productMinor + stats.expenseMinor;
  return stats;
}

export function isSummaryInputEmpty(input: Pick<SummaryImageInput, 'rows'>): boolean {
  return input.rows.length === 0;
}

/** Stable content signature (ignores `generatedAt`) used to decide when to regenerate. */
export function summaryInputSignature(input: SummaryImageInput): string {
  return JSON.stringify([input.eventName, input.dayLabel ?? null, input.teamName ?? null, input.theme ?? null,
    input.fileKey ?? null, input.scopeChips ?? [], input.rows, input.locale ?? null, input.verified ?? null, input.mapBoothHyphenated ?? null,
    input.customOptions === undefined ? null : normalizeSummaryCustomOptions(input.customOptions),
    [...(input.boothThumbnails?.keys() ?? [])].sort()]);
}

// ───────────────────────────── DPR / canvas size ─────────────────────────────

export function pickSummaryImageDpr(logicalH: number, logicalW = SUMMARY_IMAGE_LOGICAL_W, preferred = 2): number {
  for (const dpr of SUMMARY_IMAGE_DPR_LADDER) {
    if (dpr > preferred) continue;
    const { pixelWidth, pixelHeight } = summaryCanvasSize(logicalW, logicalH, dpr);
    if (pixelWidth * pixelHeight <= SUMMARY_IMAGE_MAX_CANVAS_AREA * SUMMARY_IMAGE_AREA_MARGIN
      && pixelHeight <= SUMMARY_IMAGE_MAX_CANVAS_SIDE) return dpr;
  }
  return 1;
}

export function nextLowerSummaryImageDpr(dpr: number): number | null {
  for (const candidate of SUMMARY_IMAGE_DPR_LADDER) if (candidate < dpr) return candidate;
  return null;
}

export function summaryCanvasSize(logicalW: number, logicalH: number, dpr: number) {
  return { pixelWidth: Math.ceil(logicalW * dpr), pixelHeight: Math.ceil(logicalH * dpr) };
}

// ───────────────────────────── Layout planner ─────────────────────────────

const GUTTER_X = 36;
const CONTENT_W = SUMMARY_IMAGE_LOGICAL_W - GUTTER_X * 2;
const GUTTER_TOP = 32;
const CARD_RADIUS = 20;
const KPI_RADIUS = 16;
const CARD_GAP = 16;
const FOOTER_H = 72;
const CONT_HEADER_H = 64;
const BADGE_H = 22;
const BADGE_GAP = 6;
const BADGE_ROW_GAP = 4;
const baseline = (top: number, size: number) => top + size * 0.82;

type Block = { height: number; emit: (ops: SummaryDrawOp[], y: number) => void };
type RowPlan = { height: number; emit: (ops: SummaryDrawOp[], y: number) => void };
type Ctx = {
  custom: SummaryImageCustomOptions;
  copy: ReturnType<typeof getSummaryCanvasCopy>;
  filtered: SummaryRowFilterResult;
  measure: SummaryMeasure;
  compact: boolean;
  input: SummaryImageInput;
  stats: SummaryStats;
  accent: ReturnType<typeof summaryAccent>;
  timestamp: string;
  multiDay: boolean;
  multiVenue: boolean;
};

function fontOf(ctx: Ctx) {
  const d = ctx.compact ? 1 : 0;
  return {
    brand: sans(500, 18), h1: sans(700, 30), small: sans(500, 12), smallBold: sans(600, 12),
    h3: sans(700, 16 - d), body: sans(500, 15 - d), cust: sans(500, 12 - d), detail: sans(500, 12 - d),
    detailStrong: sans(600, 13 - d), badge: sans(700, 11), monoRow: mono(600, 15 - d), monoSub: mono(700, 18 - d),
    monoExp: mono(600, 14 - d), monoLg: mono(600, 22), monoXl: mono(700, 36), kpiLabel: sans(600, 12), foot: sans(500, 12),
  };
}

function rect(ops: SummaryDrawOp[], x: number, y: number, w: number, h: number, r: number, fill?: string, stroke?: string, lineWidth = 1) {
  ops.push({ op: 'rect', x, y, w, h, r, fill, stroke, lineWidth });
}
function line(ops: SummaryDrawOp[], x1: number, y: number, x2: number, color: string, width = 1) {
  ops.push({ op: 'line', x1, y1: y, x2, y2: y, color, width });
}
function text(ops: SummaryDrawOp[], x: number, y: number, value: string, font: string, color: string, align: SummaryTextAlign = 'left') {
  ops.push({ op: 'text', x, y, text: value, font, color, align });
}

function badgeWidth(ctx: Ctx, label: string) {
  return Math.ceil(ctx.measure(label, fontOf(ctx).badge)) + 16;
}

type BadgeItem = { label: string; tone: SummaryTone };

/** Wrap badges into rows (max `perRow` per row and `maxWidth` wide). */
function layoutBadges(ctx: Ctx, items: BadgeItem[], maxWidth: number, perRow: number) {
  const rows: { item: BadgeItem; x: number; w: number }[][] = [];
  let row: { item: BadgeItem; x: number; w: number }[] = [];
  let x = 0;
  for (const item of items) {
    const w = badgeWidth(ctx, item.label);
    if (row.length > 0 && (row.length >= perRow || x + w > maxWidth)) { rows.push(row); row = []; x = 0; }
    row.push({ item, x, w });
    x += w + BADGE_GAP;
  }
  if (row.length > 0) rows.push(row);
  return rows;
}
const badgeBlockHeight = (rowCount: number) => rowCount === 0 ? 0 : rowCount * BADGE_H + (rowCount - 1) * BADGE_ROW_GAP;

function emitBadges(ctx: Ctx, ops: SummaryDrawOp[], rows: ReturnType<typeof layoutBadges>, x: number, y: number) {
  const f = fontOf(ctx);
  rows.forEach((row, ri) => {
    const top = y + ri * (BADGE_H + BADGE_ROW_GAP);
    for (const { item, x: bx, w } of row) {
      const tone = SUMMARY_TONES[item.tone];
      rect(ops, x + bx, top, w, BADGE_H, BADGE_H / 2, tone.bg);
      text(ops, x + bx + w / 2, baseline(top + 5, 11) + 0.5, item.label, f.badge, tone.fg, 'center');
    }
  });
}

function planHeader(ctx: Ctx): Block {
  const f = fontOf(ctx);
  const { input, custom, copy } = ctx;
  const state = custom.showVerifiedStamp && deriveSummaryVerificationState(input.rows, input.verified);
  const reserve = state ? 148 : 0;
  const nameWidth = CONTENT_W - reserve;
  const measureName = (s: string) => ctx.measure(s, f.h1);
  const nameLines = wrapCanvasText(input.eventName || copy.unnamedEvent, nameWidth, measureName, 2);
  const meta = [input.dayLabel, input.teamName].filter((v): v is string => Boolean(v));
  const metaH = meta.length > 0 ? 36 : 0;
  const height = GUTTER_TOP + 22 + 8 + nameLines.length * 35 + 6 + metaH + 14;
  return {
    height,
    emit(ops, y) {
      const accent = ctx.accent;
      rect(ops, 0, y, SUMMARY_IMAGE_LOGICAL_W, 6, 0, accent.accent);
      const brandTop = y + GUTTER_TOP;
      text(ops, GUTTER_X, baseline(brandTop, 18), SUMMARY_BRAND, f.brand, SUMMARY_INK_SECONDARY);
      text(ops, SUMMARY_IMAGE_LOGICAL_W - GUTTER_X, baseline(brandTop + 3, 12), ctx.timestamp, f.small, SUMMARY_INK_SUBTLE, 'right');
      let cursor = brandTop + 22 + 8;
      if (state === 'verified') {
        ops.push({ op: 'stamp', x: GUTTER_X + CONTENT_W - 124, y: cursor, w: 120, h: 38,
          text: copy.verifiedStamp, font: sans(800, 18), angleDeg: -8, color: '#B83B2A', bg: '#FDF2EF', border: '#D46A5B' });
      } else if (state === 'unverified') {
        const w = Math.ceil(ctx.measure(copy.unverifiedPill, f.smallBold)) + 28;
        const x = GUTTER_X + CONTENT_W - w;
        rect(ops, x, cursor + 2, w, 28, 14, SUMMARY_CHIP_BG, SUMMARY_RULE);
        text(ops, x + w / 2, baseline(cursor + 10, 12), copy.unverifiedPill, f.smallBold, SUMMARY_INK_SECONDARY, 'center');
      }
      for (const value of nameLines) {
        text(ops, GUTTER_X, baseline(cursor, 30), state ? truncateText(value, nameWidth, measureName) : value, f.h1, SUMMARY_INK);
        cursor += 35;
      }
      cursor += 6;
      if (meta.length > 0) {
        let x = GUTTER_X;
        meta.forEach((value, index) => {
          const available = state ? (CONTENT_W - reserve - 8 * (meta.length - 1)) / meta.length : CONTENT_W;
          const label = truncateText(value, available - 24, s => ctx.measure(s, f.smallBold));
          const w = Math.ceil(ctx.measure(label, f.smallBold)) + 24;
          rect(ops, x, cursor, w, 28, 14, index === 0 ? accent.soft : SUMMARY_CHIP_BG);
          text(ops, x + 12, baseline(cursor + 7, 12), label, f.smallBold, index === 0 ? accent.softFg : SUMMARY_CHIP_FG);
          x += w + 8;
        });
      }
    },
  };
}

function planChips(ctx: Ctx): Block | null {
  const chips = filterSummaryScopeChips(ctx.input.scopeChips, ctx.custom.showBoothInfo);
  if (chips.length === 0) return null;
  const f = fontOf(ctx);
  const rows: { chip: SummaryScopeChip; x: number; w: number; label: string }[][] = [];
  let row: (typeof rows)[number] = [];
  let x = 0;
  let consumed = 0;
  const widthOf = (label: string) => Math.ceil(ctx.measure(label, f.smallBold)) + 24;
  for (const chip of chips) {
    const label = truncateText(chip.label, CONTENT_W - 24, s => ctx.measure(s, f.smallBold));
    const w = widthOf(label);
    if (row.length > 0 && x + w > CONTENT_W) {
      if (rows.length === 2) break;
      rows.push(row); row = []; x = 0;
    }
    row.push({ chip, x, w, label });
    x += w + 8;
    consumed++;
  }
  rows.push(row);
  let hidden = chips.length - consumed;
  if (hidden > 0) {
    const last = rows[rows.length - 1];
    const widest = widthOf(`…+${chips.length}`);
    const used = last.length ? last[last.length - 1].x + last[last.length - 1].w + 8 : 0;
    if (used + widest > CONTENT_W && last.length > 1) { last.pop(); hidden++; }
    const label = `…+${hidden}`;
    const w = widthOf(label);
    const start = last.length ? last[last.length - 1].x + last[last.length - 1].w + 8 : 0;
    last.push({ chip: { key: '__more', label, tone: 'default' }, x: start, w, label });
  }
  const height = rows.length * 28 + (rows.length - 1) * 10 + 18;
  return {
    height,
    emit(ops, y) {
      rows.forEach((r, ri) => {
        const top = y + ri * 38;
        for (const { chip, x: cx, w, label } of r) {
          const tone = chip.tone === 'warn' ? SUMMARY_TONES.warn
            : chip.tone === 'accent' ? { bg: ctx.accent.soft, fg: ctx.accent.softFg } : SUMMARY_TONES.neutral;
          rect(ops, GUTTER_X + cx, top, w, 28, 14, tone.bg);
          text(ops, GUTTER_X + cx + 12, baseline(top + 7, 12), label, f.smallBold, tone.fg);
        }
      });
    },
  };
}

/** Sub-label of the 差异项 KPI: "all identical" is only claimed when nothing is pending. */
export function diffSubLabel(stats: Pick<SummaryStats, 'diffCount' | 'pendingCount' | 'itemCount'>): string {
  return localizedDiff(stats, getSummaryCanvasCopy());
}

function localizedDiff(stats: Pick<SummaryStats, 'diffCount' | 'pendingCount' | 'itemCount'>, copy: Ctx['copy']) {
  if (stats.diffCount > 0) return copy.diffAttention;
  if (stats.itemCount > 0 && stats.pendingCount >= stats.itemCount) return copy.diffUnrecorded;
  if (stats.pendingCount > 0) return copy.diffPendingMore(stats.pendingCount);
  return stats.itemCount > 0 ? copy.diffAllMatch : '';
}

function planKpis(ctx: Ctx): Block {
  const f = fontOf(ctx);
  const { stats, copy } = ctx;
  const rows = ctx.input.rows;
  const allocations = summaryAllocationTotals(rows);
  const hasProductAmount = rows.some(row => row.kind !== 'expense' && row.actualMinor !== null)
    || allocations.groups > allocations.unknown;
  const hasExpenseAmount = rows.some(row => row.kind === 'expense' && row.actualMinor !== null);
  const cols = stats.hasExpense ? 4 : 3;
  const gap = 10;
  const colW = (CONTENT_W - gap * (cols - 1)) / cols;
  const rowA = 96;
  const rowB = 112;
  type Cell = { label: string; value: string; sub?: string; col: number; span: number; row: 0 | 1; strong?: boolean; font?: string };
  const cells: Cell[] = [
    { label: copy.kpiBooths, value: String(stats.boothCount), sub: copy.kpiItemsSuffix(stats.itemCount), col: 0, span: 1, row: 0 },
    { label: copy.kpiQty, value: `${stats.actualQty}/${stats.plannedQty}`, col: 1, span: 1, row: 0 },
    { label: copy.kpiGoodsSubtotal, value: formatSummaryYen(hasProductAmount ? stats.productMinor : null), col: 2, span: 1, row: 0 },
  ];
  if (stats.hasExpense) cells.push({ label: copy.kpiBoothFee, value: formatSummaryYen(hasExpenseAmount ? stats.expenseMinor : null), col: 3, span: 1, row: 0 });
  cells.push({ label: copy.kpiDiff, value: String(stats.diffCount), sub: localizedDiff(stats, copy), col: 0, span: 1, row: 1 });
  cells.push({ label: copy.kpiTotalJpy, value: formatSummaryYen(hasProductAmount || hasExpenseAmount ? stats.totalMinor : null),
    sub: stats.unknownAmountCount > 0 ? copy.kpiUnknownAmount(stats.unknownAmountCount) : undefined,
    col: 1, span: cols - 1, row: 1, strong: true });
  return {
    height: rowA + gap + rowB,
    emit(ops, y) {
      for (const cell of cells) {
        const top = y + (cell.row === 0 ? 0 : rowA + gap);
        const h = cell.row === 0 ? rowA : rowB;
        const x = GUTTER_X + cell.col * (colW + gap);
        const w = colW * cell.span + gap * (cell.span - 1);
        if (cell.strong) rect(ops, x, top, w, h, KPI_RADIUS, SUMMARY_INK);
        else rect(ops, x, top, w, h, KPI_RADIUS, SUMMARY_CARD, SUMMARY_HAIRLINE);
        const labelColor = cell.strong ? '#C9CDC8' : SUMMARY_INK_SUBTLE;
        text(ops, x + 14, baseline(top + 14, 12), cell.label, f.kpiLabel, labelColor);
        if (cell.strong) {
          const value = truncateText(cell.value, w - 28, s => ctx.measure(s, f.monoXl));
          text(ops, x + 14, baseline(top + 40, 36), value, f.monoXl, '#FFFFFF');
        } else {
          const value = truncateText(cell.value, w - 28, s => ctx.measure(s, f.monoLg));
          text(ops, x + 14, baseline(top + 38, 22), value, f.monoLg, SUMMARY_INK);
        }
        if (cell.sub) text(ops, x + 14, baseline(top + (cell.strong ? 86 : 70), 12), cell.sub, f.small, labelColor);
      }
    },
  };
}

type Column = { ix: number; innerW: number };

function planItemRow(ctx: Ctx, row: SummaryImageRow, { ix, innerW }: Column): RowPlan {
  const f = fontOf(ctx);
  const { copy } = ctx;
  const detailW = 150;
  const nameW = innerW - 112 - detailW - 8;
  const lineH = ctx.compact ? 18 : 20;
  const nameSize = ctx.compact ? 14 : 15;
  const nameLines = wrapCanvasText(row.itemName.trim() || copy.boothOnlyTask, nameW, s => ctx.measure(s, f.body), 2);
  const customer = row.customerName ? truncateText(copy.customerPrefix(row.customerName), nameW, s => ctx.measure(s, f.cust)) : null;
  const badges = layoutBadges(ctx, deriveSummaryRowBadges(row).map(kind => ({
    label: copy.badges[kind], tone: SUMMARY_BADGES[kind].tone,
  })), nameW, 3);
  const leftH = nameLines.length * lineH + (customer ? 17 : 0) + (badges.length ? 6 + badgeBlockHeight(badges.length) : 0);
  const height = 10 + Math.max(leftH, 40) + 10;
  const qtyUnit = row.unitLabel ?? '';
  const planned = row.plannedQty === null ? copy.plannedEmpty
    : `${copy.plannedPrefix} ${row.plannedQty}${qtyUnit}${row.plannedUnitMinor !== null ? '×' + formatSummaryYen(row.plannedUnitMinor) : ''}`;
  const actual = row.pendingAllocation ? copy.actualAlloc : row.result === 'unavailable' ? copy.actualUnavailable
    : row.result === 'cancelled' ? copy.actualCancelled
    : row.actualQty === null ? copy.actualPending
      : `${copy.actualPrefix} ${row.actualQty}${qtyUnit}${row.actualUnitMinor !== null ? '×' + formatSummaryYen(row.actualUnitMinor) : ''}`;
  return {
    height,
    emit(ops, y) {
      let cursor = y + 10;
      for (const value of nameLines) {
        text(ops, ix, baseline(cursor + (lineH - nameSize) / 2, nameSize), value, f.body, SUMMARY_INK);
        cursor += lineH;
      }
      if (customer) { text(ops, ix, baseline(cursor + 1, 12), customer, f.cust, SUMMARY_INK_SUBTLE); cursor += 17; }
      if (badges.length) emitBadges(ctx, ops, badges, ix, cursor + 6);
      const detailRight = ix + innerW - 112;
      text(ops, detailRight, baseline(y + 10, 12), truncateText(planned, detailW, s => ctx.measure(s, f.detail)),
        f.detail, SUMMARY_INK_SUBTLE, 'right');
      const missing = row.result === null && row.actualQty === null;
      text(ops, detailRight, baseline(y + 28, 13), truncateText(actual, detailW, s => ctx.measure(s, f.detailStrong)),
        f.detailStrong, missing ? SUMMARY_INK_SUBTLE : SUMMARY_INK, 'right');
      text(ops, ix + innerW, baseline(y + 11, 15), formatSummaryYen(row.actualMinor), f.monoRow, SUMMARY_INK, 'right');
    },
  };
}

function planCompactOverview(ctx: Ctx, booth: SummaryBooth, { ix, innerW }: Column): RowPlan {
  const f = fontOf(ctx);
  const counts = new Map<SummaryBadgeKind, number>();
  for (const row of booth.items) for (const kind of deriveSummaryRowBadges(row)) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const items: BadgeItem[] = [...counts.entries()].map(([kind, n]) => ({ label: `${ctx.copy.badges[kind]} ×${n}`, tone: SUMMARY_BADGES[kind].tone }));
  const badges = layoutBadges(ctx, items, innerW, 99);
  const qty = booth.items.reduce((s, r) => s + (r.actualQty ?? 0), 0) + summaryAllocationTotals(booth.items).qty;
  const planned = booth.items.reduce((s, r) => s + (r.plannedQty ?? 0), 0);
  const summary = ctx.copy.compactSummary(booth.items.length, qty, planned);
  const height = 8 + 18 + (badges.length ? 6 + badgeBlockHeight(badges.length) : 0) + 10;
  return {
    height,
    emit(ops, y) {
      text(ops, ix, baseline(y + 8, 13), summary, f.detailStrong, SUMMARY_INK_SECONDARY);
      if (badges.length) emitBadges(ctx, ops, badges, ix, y + 8 + 18 + 6);
    },
  };
}

function matchThumbnail(ctx: Ctx, booth: SummaryBooth) {
  const map = ctx.input.boothThumbnails;
  if (!ctx.custom.includeOshinagaki || !map) return null;
  for (const key of [booth.key, booth.boothCode]) {
    const thumb = map.get(key);
    if (thumb && thumb.width > 0 && thumb.height > 0) return { key, thumb };
  }
  return null;
}

function boothLabel(ctx: Ctx, code: string) {
  return !code || code === '未定位摊位' ? ctx.copy.unlocatedBooth
    : ctx.input.mapBoothHyphenated === undefined ? code : formatBoothCodeForDisplay(code, ctx.input.mapBoothHyphenated);
}

function planStrip(ctx: Ctx, booths: SummaryBooth[]): Block[] {
  const covers = booths.flatMap(booth => {
    const match = matchThumbnail(ctx, booth);
    return match ? [{ key: match.key, label: boothLabel(ctx, booth.boothCode) }] : [];
  });
  const blocks: Block[] = [];
  const font = fontOf(ctx).smallBold;
  for (let start = 0; start < covers.length; start += 5) {
    const row = covers.slice(start, start + 5);
    blocks.push({
      height: ctx.custom.showBoothInfo ? 164 : 142,
      emit(ops, y) {
        row.forEach(({ key, label }, i) => {
          const x = GUTTER_X + (CONTENT_W - row.length * 130) / 2 + i * 130 + 13;
          ops.push({ op: 'image', key, x, y: y + 6, w: 104, h: 120, r: 12, angleDeg: (start + i) % 2 ? 2 : -2 });
          if (ctx.custom.showBoothInfo) {
            text(ops, x + 52, baseline(y + 136, 12), truncateText(label, 118, s => ctx.measure(s, font)), font, SUMMARY_INK_SECONDARY, 'center');
          }
        });
      },
    });
  }
  return blocks;
}

function planExpense(ctx: Ctx, expense: SummaryImageRow, { ix, innerW }: Column): RowPlan {
  const f = fontOf(ctx);
  const badge = ctx.copy.badges.expense;
  const bw = badgeWidth(ctx, badge);
  const label = truncateText(expense.itemName || badge, innerW - Math.max(190, bw + 120), s => ctx.measure(s, f.detailStrong));
  const bx = ix + Math.ceil(ctx.measure(label, f.detailStrong)) + 8;
  return {
    height: 30,
    emit(ops, y) {
      text(ops, ix, baseline(y + 8, 13), label, f.detailStrong, SUMMARY_INK_SECONDARY);
      rect(ops, bx, y + 4, bw, BADGE_H, BADGE_H / 2, SUMMARY_TONES.info.bg);
      text(ops, bx + bw / 2, baseline(y + 9, 11) + 0.5, badge, f.badge, SUMMARY_TONES.info.fg, 'center');
      text(ops, ix + innerW, baseline(y + 7, 14), formatSummaryYen(expense.actualMinor), f.monoExp, SUMMARY_INK, 'right');
    },
  };
}

// A null booth is the single receipt list, ordered by input with expenses last.
function planCard(ctx: Ctx, booth: SummaryBooth | null, continued = false) {
  const { custom, copy, filtered } = ctx;
  const f = fontOf(ctx);
  const pad = ctx.compact ? 12 : 18;
  const cover = booth && !continued && custom.layout === 'oshinagaki' ? matchThumbnail(ctx, booth) : null;
  const offset = cover ? 110 : 0;
  const column = { ix: GUTTER_X + pad + offset, innerW: CONTENT_W - pad * 2 - offset };
  const { ix, innerW } = column;
  const showInfo = booth && custom.showBoothInfo;
  const hint = showInfo && boothLinkHint(booth.boothInfoUrl);
  const hintText = hint ? truncateText(`↗ ${hint}`, 190, s => ctx.measure(s, f.small)) : null;
  const hintW = hintText ? Math.ceil(ctx.measure(hintText, f.small)) + 12 : 0;
  const title = !booth ? copy.itemsListTitle : showInfo ? [
    ctx.multiDay ? booth.dayLabel : null, ctx.multiVenue ? booth.venueName : null,
    booth.hallName, boothLabel(ctx, booth.boothCode),
  ].filter(Boolean).join(' · ') : null;
  const circle = showInfo && booth.boothName ? truncateText(booth.boothName, innerW, s => ctx.measure(s, f.body)) : null;
  const headerH = title ? pad - 2 + 22 + (circle ? 24 : 0) + 8 : pad;
  const items = booth?.items ?? filtered.visibleRows.filter(row => row.kind !== 'expense');
  const expenses = booth?.expenses ?? filtered.visibleRows.filter(row => row.kind === 'expense');
  const rows = ctx.compact && booth && custom.showBoothInfo
    ? (items.length ? [planCompactOverview(ctx, booth, column)] : [])
    : items.map(row => planItemRow(ctx, row, column));
  const expenseStart = rows.length;
  for (const expense of expenses) rows.push(planExpense(ctx, expense, column));

  // Count the divider before the first expense once, including when it moves to a new page.
  function height(from: number, to: number, bodyH: number) {
    const last = to === rows.length;
    const rule = (from <= expenseStart && to > expenseStart) || (last && showInfo && !expenses.length);
    const footer = last && showInfo ? 46 : 0;
    return Math.max(cover ? pad * 2 + 112 : 0, headerH + bodyH + Number(rule) + footer + 6) + CARD_GAP;
  }

  function block(from: number, to: number, bodyH: number): Block {
    const h = height(from, to, bodyH);
    return {
      height: h,
      emit(ops, y) {
        rect(ops, GUTTER_X, y, CONTENT_W, h - CARD_GAP, CARD_RADIUS, SUMMARY_CARD, SUMMARY_HAIRLINE);
        if (cover) {
          ops.push({ op: 'image', key: cover.key, x: GUTTER_X + pad, y: y + pad, w: 96, h: 112, r: 11 });
          rect(ops, GUTTER_X + pad, y + pad, 96, 112, 11, undefined, SUMMARY_RULE);
        }
        if (title) {
          const label = title + (from ? copy.boothContinuedSuffix : '');
          text(ops, ix, baseline(y + pad - 2, 16), truncateText(label, innerW - hintW, s => ctx.measure(s, f.h3)), f.h3, ctx.accent.softFg);
          if (hintText) text(ops, ix + innerW, baseline(y + pad, 12), hintText, f.small, ctx.accent.accent, 'right');
          if (circle) text(ops, ix, baseline(y + pad + 22, 15), circle, f.body, SUMMARY_INK);
        }
        let cursor = y + headerH;
        for (let i = from; i < to; i++) {
          if (i === expenseStart) {
            line(ops, ix, cursor + 0.5, ix + innerW, SUMMARY_HAIRLINE);
            cursor++;
          } else if (i < expenseStart && (title || i > from)) {
            line(ops, ix, cursor + 0.5, ix + innerW, '#EFEBE0');
          }
          rows[i].emit(ops, cursor);
          cursor += rows[i].height;
        }
        if (to === rows.length && showInfo) {
          if (!expenses.length) {
            line(ops, ix, cursor + 0.5, ix + innerW, SUMMARY_HAIRLINE);
            cursor++;
          }
          text(ops, ix, baseline(cursor + 14, 14), copy.boothSubtotal, sans(700, ctx.compact ? 13 : 14), SUMMARY_INK);
          text(ops, ix + innerW, baseline(cursor + 12, 18), formatSummaryYen(booth.subtotalMinor), f.monoSub, SUMMARY_INK, 'right');
        }
      },
    };
  }
  return { rows, cover, height, block };
}

function omittedBlock(ctx: Ctx): Block {
  const { copy, filtered } = ctx;
  const { omittedShortCount: short, omittedPendingCount: pending } = filtered;
  const message = short && pending ? copy.omittedBoth(short, pending)
    : short ? copy.omittedShortOnly(short) : copy.omittedPendingOnly(pending);
  const empty = !filtered.visibleRows.length;
  const h = empty ? 76 : 46;
  const f = fontOf(ctx);
  return {
    height: h + CARD_GAP,
    emit(ops, y) {
      rect(ops, GUTTER_X, y, CONTENT_W, h, 14, SUMMARY_CHIP_BG, SUMMARY_HAIRLINE);
      if (empty) text(ops, GUTTER_X + 18, baseline(y + 16, 16), copy.allRowsHiddenNotice, f.h3, SUMMARY_INK);
      text(ops, GUTTER_X + 18, baseline(y + (empty ? 44 : 16), 13), message, f.detailStrong, SUMMARY_INK_SECONDARY);
    },
  };
}

function fxBlock(ctx: Ctx): Block {
  const { stats, copy, accent } = ctx;
  const rows = ctx.input.rows;
  const allocations = summaryAllocationTotals(rows);
  const hasProductAmount = rows.some(row => row.kind !== 'expense' && row.actualMinor !== null)
    || allocations.groups > allocations.unknown;
  const hasExpenseAmount = rows.some(row => row.kind === 'expense' && row.actualMinor !== null);
  const hasAnyKnownAmount = hasProductAmount || hasExpenseAmount;
  const suppressFinalDue = !hasAnyKnownAmount && stats.unknownAmountCount > 0;
  const fx = computeSummaryFxTotals(stats.totalMinor, ctx.custom);
  const f = fontOf(ctx);
  const x = GUTTER_X + 20;
  const right = GUTTER_X + CONTENT_W - 20;
  const expenseExtraH = stats.hasExpense ? 27 : 0;
  const caveatExtraH = stats.unknownAmountCount > 0 ? 18 : 0;
  const h = 196 + expenseExtraH + caveatExtraH;
  return {
    height: h + CARD_GAP,
    emit(ops, y) {
      rect(ops, GUTTER_X, y, CONTENT_W, h, 16, '#F5F2EA', SUMMARY_RULE);
      text(ops, x, baseline(y + 18, 16), copy.fxHeading, f.h3, accent.softFg);
      let rowY = y + 51;
      text(ops, x, baseline(rowY, 15), copy.fxGoodsSubtotal, f.body, SUMMARY_INK_SECONDARY);
      text(ops, right, baseline(rowY, 15), formatSummaryYen(hasProductAmount ? stats.productMinor : null), f.monoRow, SUMMARY_INK, 'right');
      rowY += 27;
      if (stats.hasExpense) {
        text(ops, x, baseline(rowY, 15), copy.kpiBoothFee, f.body, SUMMARY_INK_SECONDARY);
        text(ops, right, baseline(rowY, 15), formatSummaryYen(hasExpenseAmount ? stats.expenseMinor : null), f.monoRow, SUMMARY_INK, 'right');
        rowY += 27;
      }
      text(ops, x, baseline(rowY, 15), copy.fxServiceFee, f.body, SUMMARY_INK_SECONDARY);
      text(ops, right, baseline(rowY, 15), `+ ${formatSummaryYen(fx.serviceFeeJpy)}`, f.monoRow, SUMMARY_INK, 'right');
      const sepY = rowY + 31;
      line(ops, x, sepY, right, SUMMARY_RULE);
      text(ops, x, baseline(sepY + 13, 13), copy.fxTotalJpy, f.detailStrong, SUMMARY_INK_SECONDARY);
      text(ops, x, baseline(sepY + 33, 18), suppressFinalDue ? '—' : formatSummaryYen(fx.totalJpy), f.monoSub, SUMMARY_INK);
      text(ops, x, baseline(sepY + 59, 12), copy.fxRateCaption(fx.fxRate, fx.currency), f.small, SUMMARY_INK_SECONDARY);
      if (stats.unknownAmountCount > 0) {
        text(ops, x, baseline(sepY + 77, 12), copy.fxPartialCaveat(stats.unknownAmountCount), f.small, SUMMARY_TONES.warn.fg);
      }
      const convertedDisplay = suppressFinalDue ? '—' : fx.formattedConverted;
      const measuredW = Math.max(1, ctx.measure(convertedDisplay, mono(700, 28)));
      const size = Math.min(28, Math.floor(28 * 360 / measuredW));
      text(ops, right, baseline(sepY + 42 - size / 2, size), convertedDisplay, mono(700, size), accent.accent, 'right');
    },
  };
}

function footerNoteBlock(ctx: Ctx): Block {
  const f = fontOf(ctx);
  const measure = (s: string) => ctx.measure(s, f.body);
  const width = CONTENT_W - 40;
  const lines = ctx.custom.footerNote.trim().split(/\r\n?|\n/).flatMap(part => wrapCanvasText(part, width, measure, 7));
  if (lines.length > 6) {
    lines.length = 6;
    lines[5] = ellipsizeText(lines[5], width, measure);
  }
  const h = 60 + lines.length * 22;
  return {
    height: h + CARD_GAP,
    emit(ops, y) {
      rect(ops, GUTTER_X, y, CONTENT_W, h, 14, '#FBF2E2', '#E5CFA8');
      text(ops, GUTTER_X + 20, baseline(y + 16, 16), ctx.copy.footerNoteHeading, f.h3, '#7A4A0D');
      lines.forEach((value, i) => text(ops, GUTTER_X + 20, baseline(y + 45 + i * 22, 15), value, f.body, SUMMARY_INK));
    },
  };
}

type PageDraft = { blocks: Block[]; used: number };

function planPages(ctx: Ctx, maxPageH: number): SummaryPageLayout[] {
  const capacity = Math.floor(maxPageH) - FOOTER_H;
  let current: PageDraft = { blocks: [], used: 0 };
  const pages = [current];
  const startPage = () => {
    const header = planContinuationHeader(ctx);
    current = { blocks: [header], used: header.height };
    pages.push(current);
  };
  const remaining = () => capacity - current.used;
  const fresh = () => !current.used || (pages.length > 1 && current.blocks.length === 1);
  const append = (block: Block) => {
    if (!fresh() && block.height > remaining()) startPage();
    current.blocks.push(block);
    current.used += block.height;
  };

  append(planHeader(ctx));
  const chips = planChips(ctx);
  if (chips) append(chips);
  const kpis = planKpis(ctx);
  append({
    height: kpis.height + 36,
    emit(ops, y) {
      line(ops, GUTTER_X, y + 8, GUTTER_X + CONTENT_W, SUMMARY_RULE, 2);
      kpis.emit(ops, y + 18);
      line(ops, GUTTER_X, y + 26 + kpis.height, GUTTER_X + CONTENT_W, SUMMARY_RULE, 2);
    },
  });

  const { custom, filtered } = ctx;
  const booths = groupSummaryBooths(filtered.visibleRows);
  if (custom.layout === 'receipt' && custom.includeOshinagaki) {
    for (const strip of planStrip(ctx, booths)) append(strip);
  }
  const streamlined = custom.layout === 'receipt' && !custom.showBoothInfo;
  const cards = streamlined && booths.length ? [null] : booths;
  for (const booth of cards) {
    let card = planCard(ctx, booth);
    const total = card.rows.reduce((sum, row) => sum + row.height, 0);
    const whole = card.block(0, card.rows.length, total);
    if (whole.height <= Math.max(remaining(), capacity - CONT_HEADER_H)) {
      append(whole);
      continue;
    }
    // Split only oversized cards. Expenses paginate like items and the subtotal stays with the last row.
    let from = 0;
    while (from < card.rows.length) {
      let to = from;
      let body = 0;
      while (to < card.rows.length) {
        const next = body + card.rows[to].height;
        if (card.height(from, to + 1, next) > remaining() && (to > from || !fresh())) break;
        body = next;
        to++;
      }
      if (to === from) {
        startPage();
        continue;
      }
      append(card.block(from, to, body));
      from = to;
      if (from < card.rows.length) {
        startPage();
        if (card.cover) card = planCard(ctx, booth, true);
      }
    }
  }
  if (filtered.omittedTotalCount) append(omittedBlock(ctx));
  if (custom.showFxSummary) append(fxBlock(ctx));
  if (custom.showFooterNote && custom.footerNote.trim()) append(footerNoteBlock(ctx));

  return pages.map((page, index) => {
    const height = Math.ceil(page.used + FOOTER_H);
    const ops: SummaryDrawOp[] = [];
    let y = 0;
    for (const block of page.blocks) {
      block.emit(ops, y);
      y += block.height;
    }
    return { index, count: pages.length, width: SUMMARY_IMAGE_LOGICAL_W, height, ops };
  });
}

function planContinuationHeader(ctx: Ctx): Block {
  const f = fontOf(ctx);
  return {
    height: CONT_HEADER_H,
    emit(ops, y) {
      rect(ops, 0, y, SUMMARY_IMAGE_LOGICAL_W, 6, 0, ctx.accent.accent);
      text(ops, GUTTER_X, baseline(y + 26, 14), SUMMARY_BRAND, sans(500, 14), SUMMARY_INK_SECONDARY);
      const title = truncateText(ctx.input.eventName, 300, s => ctx.measure(s, f.smallBold));
      text(ops, SUMMARY_IMAGE_LOGICAL_W - GUTTER_X, baseline(y + 28, 12), title, f.smallBold, SUMMARY_INK_SUBTLE, 'right');
    },
  };
}

function emitFooters(ctx: Ctx, pages: SummaryPageLayout[]) {
  const f = fontOf(ctx);
  for (const page of pages) {
    const y = page.height - FOOTER_H;
    const ops = page.ops;
    line(ops, GUTTER_X, y + 12, SUMMARY_IMAGE_LOGICAL_W - GUTTER_X, SUMMARY_RULE, 2);
    const credit = `${ctx.copy.footerCreditPrefix}${ctx.input.teamName ? ' · ' + ctx.input.teamName : ''} · ${ctx.copy.generatedAt} ${ctx.timestamp}`;
    const reserve = pages.length > 1 ? 70 : 0;
    text(ops, GUTTER_X, baseline(y + 26, 12), truncateText(credit, CONTENT_W - reserve, s => ctx.measure(s, f.foot)), f.foot, SUMMARY_INK_SUBTLE);
    if (pages.length > 1) {
      text(ops, SUMMARY_IMAGE_LOGICAL_W - GUTTER_X, baseline(y + 25, 13), `${page.index + 1}/${pages.length}`,
        sans(700, 13), SUMMARY_INK_SECONDARY, 'right');
    }
    text(ops, GUTTER_X, baseline(y + 46, 12), ctx.copy.currencyNotice, f.foot, SUMMARY_INK_SUBTLE);
  }
}

// Very short previews can be smaller than a single unsplittable block plus page furniture.
// Scale that page as a unit so text, borders and image crops retain their alignment.
function fitOversizePage(page: SummaryPageLayout, limit: number) {
  if (page.height <= limit) return;
  const scale = limit / page.height;
  const left = (page.width - page.width * scale) / 2;
  for (const op of page.ops) {
    if (op.op === 'line') {
      op.x1 = left + op.x1 * scale;
      op.x2 = left + op.x2 * scale;
      op.y1 *= scale;
      op.y2 *= scale;
      op.width *= scale;
      continue;
    }
    op.x = left + op.x * scale;
    op.y *= scale;
    if (op.op !== 'text') {
      op.w *= scale;
      op.h *= scale;
    }
    if (op.op === 'image' || op.op === 'rect') op.r *= scale;
    if (op.op === 'rect' && op.lineWidth) op.lineWidth *= scale;
    if (op.op === 'text' || op.op === 'stamp') {
      op.font = op.font.replace(/([\d.]+)px/, (_, size) => `${Number(size) * scale}px`);
    }
  }
  page.height = limit;
}

export function measureSummaryImageLayout(
  input: SummaryImageInput,
  measure: SummaryMeasure,
  options: { compact?: boolean; maxPageHeight?: number } = {},
): { pages: SummaryPageLayout[]; stats: SummaryStats } {
  const custom = input.customOptions === undefined
    ? { ...createDefaultSummaryCustomOptions(), includeOshinagaki: false, showVerifiedStamp: false }
    : normalizeSummaryCustomOptions(input.customOptions);
  const filtered = filterSummaryRowsForOptions(input.rows, custom.showUnfulfilled);
  const ctx: Ctx = {
    measure, compact: Boolean(options.compact), input, custom, filtered, copy: getSummaryCanvasCopy(input.locale),
    stats: computeSummaryStats(input.rows),
    accent: summaryAccent(input.theme), timestamp: formatSummaryTimestamp(input.generatedAt),
    multiDay: new Set(filtered.visibleRows.map(r => r.dayLabel ?? '')).size > 1,
    multiVenue: new Set(filtered.visibleRows.map(r => r.venueName ?? '')).size > 1,
  };
  const limit = options.maxPageHeight && options.maxPageHeight > 0 ? Math.floor(options.maxPageHeight) : Infinity;
  const pages = planPages(ctx, limit);
  emitFooters(ctx, pages);
  for (const page of pages) fitOversizePage(page, limit);
  return { pages, stats: ctx.stats };
}

/** Full -> compact (logicalH > 11 000) -> paged (still > 11 000). */
export function planSummaryImage(input: SummaryImageInput, measure: SummaryMeasure): SummaryPlan {
  const full = measureSummaryImageLayout(input, measure);
  if (full.pages[0].height <= SUMMARY_IMAGE_COMPACT_ABOVE_H) {
    return { mode: 'full', compact: false, pages: full.pages, stats: full.stats };
  }
  const compact = measureSummaryImageLayout(input, measure, { compact: true });
  if (compact.pages[0].height <= SUMMARY_IMAGE_COMPACT_ABOVE_H) {
    return { mode: 'compact', compact: true, pages: compact.pages, stats: compact.stats };
  }
  const paged = measureSummaryImageLayout(input, measure, { compact: true, maxPageHeight: SUMMARY_IMAGE_MAX_PAGE_H });
  return { mode: 'paged', compact: true, pages: paged.pages, stats: paged.stats };
}

// ───────────────────────────── Canvas 2D renderer ─────────────────────────────

export class SummaryImageError extends Error {
  readonly code: 'empty' | 'canvas-unavailable' | 'encode-failed' | 'aborted';

  constructor(code: SummaryImageError['code'], message: string) {
    super(message);
    this.name = 'SummaryImageError';
    this.code = code;
  }
}

export type SummaryCanvasLike = {
  width: number;
  height: number;
  getContext(type: '2d'): CanvasRenderingContext2D | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string, quality?: number): void;
};

export type SummaryImagePage = {
  blob: Blob;
  filename: string;
  logicalWidth: number;
  logicalHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  dpr: number;
  byteSize: number;
};

export type SummaryImageResult = {
  mode: SummaryLayoutMode;
  pages: SummaryImagePage[];
  stats: SummaryStats;
  generatedAt: number;
};

export type SummaryRenderOptions = {
  signal?: AbortSignal;
  preferredDpr?: number;
  createCanvas?: () => SummaryCanvasLike;
  waitForFonts?: boolean;
};

export function traceRoundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function paintDecoration(
  ctx: CanvasRenderingContext2D, op: Extract<SummaryDrawOp, { op: 'image' | 'stamp' }>,
  thumbnails: SummaryImageInput['boothThumbnails'],
) {
  const { x, y, w, h } = op;
  ctx.save?.();
  try {
    if (op.angleDeg && ctx.translate && ctx.rotate) {
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate(op.angleDeg * Math.PI / 180);
      ctx.translate(-x - w / 2, -y - h / 2);
    }
    if (op.op === 'image') {
      const thumb = thumbnails?.get(op.key);
      if (!thumb?.bitmap || !ctx.drawImage) return;
      const scale = Math.max(w / thumb.width, h / thumb.height);
      const sw = w / scale;
      const sh = h / scale;
      traceRoundRect(ctx, x, y, w, h, op.r);
      ctx.clip?.();
      ctx.drawImage(thumb.bitmap, (thumb.width - sw) / 2, (thumb.height - sh) / 2, sw, sh, x, y, w, h);
      // Strip borders rotate with the cover. Upright covers have a separate border op.
      if (op.angleDeg) {
        ctx.strokeStyle = SUMMARY_RULE;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    } else {
      traceRoundRect(ctx, x, y, w, h, 8);
      ctx.fillStyle = op.bg;
      ctx.fill();
      ctx.strokeStyle = op.border;
      ctx.lineWidth = 2;
      ctx.stroke();
      traceRoundRect(ctx, x + 4, y + 4, w - 8, h - 8, 5);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = op.font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = op.color;
      ctx.fillText(op.text, x + w / 2, y + h / 2);
    }
  } finally {
    ctx.restore?.();
  }
}

export function paintSummaryOps(
  ctx: CanvasRenderingContext2D, ops: readonly SummaryDrawOp[], thumbnails?: SummaryImageInput['boothThumbnails'],
) {
  ctx.textBaseline = 'alphabetic';
  for (const op of ops) {
    if (op.op === 'rect') {
      if (op.r > 0) traceRoundRect(ctx, op.x, op.y, op.w, op.h, op.r);
      else { ctx.beginPath(); ctx.rect(op.x, op.y, op.w, op.h); }
      if (op.fill) { ctx.fillStyle = op.fill; ctx.fill(); }
      if (op.stroke) { ctx.strokeStyle = op.stroke; ctx.lineWidth = op.lineWidth ?? 1; ctx.stroke(); }
    } else if (op.op === 'line') {
      ctx.beginPath();
      ctx.moveTo(op.x1, op.y1);
      ctx.lineTo(op.x2, op.y2);
      ctx.strokeStyle = op.color;
      ctx.lineWidth = op.width;
      ctx.stroke();
    } else if (op.op === 'image' || op.op === 'stamp') {
      paintDecoration(ctx, op, thumbnails);
    } else {
      ctx.font = op.font;
      ctx.fillStyle = op.color;
      ctx.textAlign = op.align;
      ctx.fillText(op.text, op.x, op.y);
    }
  }
}

function defaultCanvas(): SummaryCanvasLike {
  if (typeof document === 'undefined') throw new SummaryImageError('canvas-unavailable', '当前环境无法绘制图片。');
  return document.createElement('canvas');
}

function encodePng(canvas: SummaryCanvasLike): Promise<Blob | null> {
  return new Promise(resolve => {
    try { canvas.toBlob(blob => resolve(blob), 'image/png'); } catch { resolve(null); }
  });
}

async function paintPageOnce(
  createCanvas: () => SummaryCanvasLike, page: SummaryPageLayout, dpr: number, thumbnails: SummaryImageInput['boothThumbnails'],
) {
  const canvas = createCanvas();
  const { pixelWidth, pixelHeight } = summaryCanvasSize(page.width, page.height, dpr);
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = SUMMARY_PAPER;
    ctx.fillRect(0, 0, pixelWidth, pixelHeight);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintSummaryOps(ctx, page.ops, thumbnails);
    const blob = await encodePng(canvas);
    return blob && blob.size > 0 ? { blob, pixelWidth, pixelHeight } : null;
  } catch {
    return null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function ensureFonts(signal?: AbortSignal) {
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
  if (!fonts?.ready) return;
  await Promise.race([fonts.ready.catch(() => undefined), new Promise(resolve => setTimeout(resolve, 1500))]);
  if (signal?.aborted) throw new SummaryImageError('aborted', '已取消生成。');
}

export async function renderReconciliationSummaryImages(
  input: SummaryImageInput,
  options: SummaryRenderOptions = {},
): Promise<SummaryImageResult> {
  if (isSummaryInputEmpty(input)) throw new SummaryImageError('empty', '当前筛选下无可对照数据。');
  const createCanvas = options.createCanvas ?? defaultCanvas;
  const throwIfAborted = () => {
    if (options.signal?.aborted) throw new SummaryImageError('aborted', '已取消生成。');
  };
  if (options.waitForFonts !== false) await ensureFonts(options.signal);
  throwIfAborted();
  return renderPages(input, options, createCanvas, throwIfAborted);
}

async function renderPages(
  input: SummaryImageInput, options: SummaryRenderOptions, createCanvas: () => SummaryCanvasLike, throwIfAborted: () => void,
): Promise<SummaryImageResult> {
  const measureCanvas = createCanvas();
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) throw new SummaryImageError('canvas-unavailable', '当前浏览器无法绘制图片。');
  const cache = new Map<string, number>();
  const measure: SummaryMeasure = (value, font) => {
    const key = font + '\u0000' + value;
    let width = cache.get(key);
    if (width === undefined) {
      measureCtx.font = font;
      width = measureCtx.measureText(value).width;
      cache.set(key, width);
    }
    return width;
  };
  const generatedAt = toDate(input.generatedAt).getTime();
  const plan = planSummaryImage({ ...input, generatedAt }, measure);
  measureCanvas.width = 0;
  measureCanvas.height = 0;

  const pages: SummaryImagePage[] = [];
  for (const page of plan.pages) {
    throwIfAborted();
    let dpr = pickSummaryImageDpr(page.height, page.width, options.preferredDpr ?? 2);
    let painted = await paintPageOnce(createCanvas, page, dpr, input.boothThumbnails);
    if (!painted) {
      // Retry once, one DPR step lower (the same step when already at 1x).
      dpr = nextLowerSummaryImageDpr(dpr) ?? dpr;
      painted = await paintPageOnce(createCanvas, page, dpr, input.boothThumbnails);
    }
    throwIfAborted();
    if (!painted) throw new SummaryImageError('encode-failed', '生成失败，请重试。');
    pages.push({
      blob: painted.blob,
      filename: buildSummaryImageFilename({ fileKey: input.fileKey, eventName: input.eventName, generatedAt,
        pageIndex: page.index, pageCount: plan.pages.length }),
      logicalWidth: page.width, logicalHeight: page.height,
      pixelWidth: painted.pixelWidth, pixelHeight: painted.pixelHeight, dpr, byteSize: painted.blob.size,
    });
  }
  return { mode: plan.mode, pages, stats: plan.stats, generatedAt };
}

// ───────────────────────────── Share helpers ─────────────────────────────

type ShareNavigator = {
  canShare?: (data?: ShareData) => boolean;
  share?: (data?: ShareData) => Promise<void>;
};

export function canShareSummaryImageFiles(nav: ShareNavigator | undefined, files?: File[]): boolean {
  if (!nav || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return false;
  try {
    const probe = files ?? (typeof File === 'undefined' ? undefined
      : [new File([new Blob([''], { type: 'image/png' })], 'probe.png', { type: 'image/png' })]);
    return probe ? Boolean(nav.canShare({ files: probe })) : false;
  } catch {
    return false;
  }
}

export function isShareAbort(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

export async function shareSummaryImageFiles(
  nav: ShareNavigator,
  files: File[],
  data: { title?: string; text?: string } = {},
): Promise<'shared' | 'cancelled'> {
  try {
    await nav.share!({ files, title: data.title, text: data.text });
    return 'shared';
  } catch (error) {
    if (isShareAbort(error)) return 'cancelled';
    throw error;
  }
}

export function summaryImageFiles(pages: readonly SummaryImagePage[]): File[] {
  return pages.map(page => new File([page.blob], page.filename, { type: 'image/png' }));
}
