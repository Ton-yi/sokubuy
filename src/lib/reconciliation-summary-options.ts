import type { SupportedLocale } from '../i18n/index.ts';
import type { SummaryImageRow } from './reconciliation-summary-image.ts';

export type SummaryCardLayout = 'receipt' | 'oshinagaki';
export type SummaryFxCurrency = 'CNY' | 'TWD' | 'HKD' | 'USD';
export const SUMMARY_FX_CURRENCIES: readonly SummaryFxCurrency[] = ['CNY', 'TWD', 'HKD', 'USD'];
export const SUMMARY_CUSTOM_OPTIONS_STORAGE_KEY = 'sokubuy.reconciliation-summary-options.v1';
export const DEFAULT_FX_RATES: Record<SummaryFxCurrency, number> = { CNY: 0.048, TWD: 0.21, HKD: 0.052, USD: 0.0066 };

export interface SummaryImageCustomOptions {
  layout: SummaryCardLayout;
  includeOshinagaki: boolean;
  showBoothInfo: boolean;
  showUnfulfilled: boolean;
  showFxSummary: boolean;
  fxCurrency: SummaryFxCurrency;
  fxRate: number;
  serviceFeeJpy: number;
  showFooterNote: boolean;
  footerNote: string;
  showVerifiedStamp: boolean;
}

export function createDefaultSummaryCustomOptions(): SummaryImageCustomOptions {
  return {
    layout: 'receipt', includeOshinagaki: true, showBoothInfo: true, showUnfulfilled: true,
    showFxSummary: false, fxCurrency: 'CNY', fxRate: DEFAULT_FX_RATES.CNY, serviceFeeJpy: 0,
    showFooterNote: false, footerNote: '', showVerifiedStamp: true,
  };
}

function normalizeRate(rate: unknown, currency: SummaryFxCurrency) {
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? Math.min(100, rate) : DEFAULT_FX_RATES[currency];
}

function normalizeFee(fee: unknown) {
  return typeof fee === 'number' && Number.isFinite(fee) ? Math.max(0, Math.min(10_000_000, Math.trunc(fee))) : 0;
}

export function normalizeSummaryCustomOptions(raw: unknown): SummaryImageCustomOptions {
  const defaults = createDefaultSummaryCustomOptions();
  if (!raw || typeof raw !== 'object') return defaults;
  const source = raw as Record<string, unknown>;
  const flag = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback;
  const fxCurrency = SUMMARY_FX_CURRENCIES.find(code => source.fxCurrency === code) ?? defaults.fxCurrency;
  return {
    layout: source.layout === 'oshinagaki' ? 'oshinagaki' : 'receipt',
    includeOshinagaki: flag(source.includeOshinagaki, defaults.includeOshinagaki),
    showBoothInfo: flag(source.showBoothInfo, defaults.showBoothInfo),
    showUnfulfilled: flag(source.showUnfulfilled, defaults.showUnfulfilled),
    showFxSummary: flag(source.showFxSummary, defaults.showFxSummary),
    fxCurrency,
    fxRate: normalizeRate(source.fxRate, fxCurrency),
    serviceFeeJpy: normalizeFee(source.serviceFeeJpy),
    showFooterNote: flag(source.showFooterNote, defaults.showFooterNote),
    footerNote: typeof source.footerNote === 'string' ? source.footerNote.slice(0, 200) : '',
    showVerifiedStamp: flag(source.showVerifiedStamp, defaults.showVerifiedStamp),
  };
}

function browserStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      const candidate = (globalThis as { localStorage?: Storage }).localStorage;
      if (candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function') return candidate;
    }
  } catch { /* Storage access may throw in restricted origins or Node without --localstorage-file. */ }
  return null;
}

function optionsStorageKey(scopeKey?: string | null): string {
  const trimmed = scopeKey?.trim();
  return trimmed ? `${SUMMARY_CUSTOM_OPTIONS_STORAGE_KEY}:${trimmed}` : SUMMARY_CUSTOM_OPTIONS_STORAGE_KEY;
}

export function loadSummaryCustomOptions(
  storage?: Pick<Storage, 'getItem'> | null,
  scopeKey?: string | null,
): SummaryImageCustomOptions {
  try {
    const raw = (storage === undefined ? browserStorage() : storage)?.getItem(optionsStorageKey(scopeKey));
    if (raw) return normalizeSummaryCustomOptions(JSON.parse(raw));
  } catch { /* Storage may be blocked or the saved JSON damaged. */ }
  return createDefaultSummaryCustomOptions();
}

export function saveSummaryCustomOptions(
  options: SummaryImageCustomOptions,
  storage?: Pick<Storage, 'setItem'> | null,
  scopeKey?: string | null,
): void {
  try {
    const target = storage === undefined ? browserStorage() : storage;
    target?.setItem(optionsStorageKey(scopeKey), JSON.stringify(normalizeSummaryCustomOptions(options)));
  } catch { /* Export still works without persistent preferences. */ }
}

export interface SummaryFxTotals {
  goodsJpy: number;
  serviceFeeJpy: number;
  totalJpy: number;
  currency: SummaryFxCurrency;
  fxRate: number;
  convertedAmount: number;
  formattedConverted: string;
}

const decimals = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function computeSummaryFxTotals(
  goodsJpy: number,
  options: Pick<SummaryImageCustomOptions, 'fxCurrency' | 'fxRate' | 'serviceFeeJpy'>,
): SummaryFxTotals {
  const goods = Number.isFinite(goodsJpy) ? Math.trunc(goodsJpy) : 0;
  const serviceFeeJpy = normalizeFee(options.serviceFeeJpy);
  const currency = options.fxCurrency;
  const fxRate = normalizeRate(options.fxRate, currency);
  const totalJpy = goods + serviceFeeJpy;
  // Scaled integer arithmetic prevents binary FP drift at half-cent boundaries (e.g. 1225 * 0.0066 = 8.085 -> 8.09).
  const scaledRate = BigInt(Math.round(fxRate * 1_000_000));
  const numerator = BigInt(totalJpy) * scaledRate;
  const sign = numerator < 0n ? -1n : 1n;
  const abs = numerator < 0n ? -numerator : numerator;
  const convertedCents = Number(((abs + 5_000n) / 10_000n) * sign);
  const convertedAmount = convertedCents / 100;
  const formattedConverted = `≈ ${decimals.format(convertedAmount || 0)} ${currency}`;
  return { goodsJpy: goods, serviceFeeJpy, totalJpy, currency, fxRate, convertedAmount, formattedConverted };
}

export type SummaryVerificationState = 'verified' | 'unverified';

export function deriveSummaryVerificationState(rows: readonly SummaryImageRow[], explicitVerified?: boolean): SummaryVerificationState {
  if (explicitVerified !== undefined) return explicitVerified ? 'verified' : 'unverified';
  const items = rows.filter(row => row.kind !== 'expense');
  return items.length && items.every(row => row.confirmed === true && !row.pendingAllocation && row.result !== null)
    ? 'verified' : 'unverified';
}

export interface SummaryRowFilterResult {
  visibleRows: SummaryImageRow[];
  omittedShortCount: number;
  omittedPendingCount: number;
  omittedTotalCount: number;
}

export function filterSummaryRowsForOptions(rows: readonly SummaryImageRow[], showUnfulfilled: boolean): SummaryRowFilterResult {
  let omittedShortCount = 0;
  let omittedPendingCount = 0;
  const visibleRows = showUnfulfilled ? [...rows] : rows.filter(row => {
    if (row.kind === 'expense' || ((row.actualQty ?? 0) > 0 && row.result !== 'unavailable'
      && row.result !== 'cancelled' && !row.pendingAllocation)) return true;
    if (row.pendingAllocation || (row.result === null && row.actualQty === null)) omittedPendingCount++;
    else omittedShortCount++;
    return false;
  });
  return { visibleRows, omittedShortCount, omittedPendingCount, omittedTotalCount: omittedShortCount + omittedPendingCount };
}

export function getSummaryCanvasCopy(locale: SupportedLocale = 'zh-CN') {
  const t = (zh: string, ja: string, en: string) => locale === 'ja' ? ja : locale === 'en' ? en : zh;
  return {
    unnamedEvent: t('未命名活动', '名称未設定のイベント', 'Untitled event'),
    footerCreditPrefix: t('ソクバイ · 现场帐', 'ソクバイ · 現地帳', 'ソクバイ · Field Ledger'),
    generatedAt: t('生成于', '作成', 'Generated'),
    currencyNotice: t('金额以 JPY 最小货币单位核算，¥ 显示为整数', '金額は JPY の最小単位で計算し、¥ は整数で表示します',
      'Amounts are calculated in whole JPY units.'),
    kpiBooths: t('摊位数', 'スペース数', 'Booths'),
    kpiItemsSuffix: (n: number) => t(`${n} 项`, `${n} 件`, `${n} item${n === 1 ? '' : 's'}`),
    kpiQty: t('件数 实购/原需', '点数 購入/希望', 'Qty bought/requested'),
    kpiGoodsSubtotal: t('商品小计', '商品小計', 'Goods subtotal'),
    kpiBoothFee: t('摊位费', 'スペース費', 'Booth fee'),
    kpiDiff: t('差异项', '差異のある項目', 'Differences'),
    kpiTotalJpy: t('实付合计 JPY', '支払合計 JPY', 'Total paid (JPY)'),
    kpiUnknownAmount: (n: number) => t(`另有 ${n} 项未计价`, `ほか ${n} 件は価格未定`, `${n} unpriced`),
    diffAttention: t('需留意', '要確認', 'Needs attention'),
    diffUnrecorded: t('尚未记录', '未記録', 'Not recorded'),
    diffPendingMore: (n: number) => t(`另有 ${n} 项待记录`, `ほか ${n} 件は未記録`, `${n} more pending`),
    diffAllMatch: t('全部一致', 'すべて一致', 'All match'),
    badges: {
      full: t('买全', '全数購入', 'Bought in full'),
      short: t('少货', '不足', 'Short'),
      unavailable: t('无货', '在庫なし', 'Unavailable'),
      over: t('超买', '超過', 'Extra'),
      price: t('价变', '価格変更', 'Price changed'),
      correction: t('补正', '訂正', 'Corrected'),
      expense: t('摊位费', 'スペース費', 'Booth fee'),
      cancelled: t('取消', 'キャンセル', 'Cancelled'),
      pending: t('待记录', '未記録', 'Pending'),
      allocation: t('待分配', '配分待ち', 'Unallocated'),
      diff: t('有差异', '差異あり', 'Mismatch'),
    },
    unlocatedBooth: t('未定位摊位', 'スペース未定', 'Unknown booth'),
    boothOnlyTask: t('纯摊位任务', 'スペースのみ', 'Booth task'),
    customerPrefix: (name: string) => t(`客户 ${name}`, `依頼者 ${name}`, `Customer ${name}`),
    plannedEmpty: t('要买 —', '希望 —', 'Requested —'),
    plannedPrefix: t('要买', '希望', 'Requested'),
    actualPending: t('尚未记录', '未記録', 'Not recorded'),
    actualAlloc: t('待分配', '配分待ち', 'Unallocated'),
    actualUnavailable: t('无货', '在庫なし', 'Unavailable'),
    actualCancelled: t('已取消', 'キャンセル済み', 'Cancelled'),
    actualPrefix: t('实购', '購入', 'Bought'),
    boothSubtotal: t('摊位小计', 'スペース小計', 'Booth subtotal'),
    boothContinuedSuffix: t('（续）', '（続き）', ' (continued)'),
    compactSummary: (items: number, actual: number, planned: number) => t(
      `共 ${items} 项 · 实购/原需 ${actual}/${planned} 件`, `全 ${items} 件 · 購入/希望 ${actual}/${planned} 点`,
      `${items} item${items === 1 ? '' : 's'} · Bought/requested ${actual}/${planned}`),
    itemsListTitle: t('商品清单', '頒布物リスト', 'Items'),
    verifiedStamp: t('已核对', '照合済み', 'VERIFIED'),
    unverifiedPill: t('待核对', '照合待ち', 'UNVERIFIED'),
    fxHeading: t('费用与汇率折算', '為替・手数料の換算', 'FX & Fee Summary'),
    fxGoodsSubtotal: t('商品小计', '商品小計', 'Goods subtotal'),
    fxServiceFee: t('手续费与运费', '手数料・送料', 'Service & shipping'),
    fxTotalJpy: t('应付合计 JPY', 'お支払い合計 JPY', 'Total due (JPY)'),
    fxRateCaption: (rate: number, currency: SummaryFxCurrency) => `1 JPY = ${rate} ${currency}`,
    fxPartialCaveat: (n: number) => t(`另有 ${n} 项未计价，此为已知部分`, `価格未定 ${n} 件を除く判明分のみ`, `Partial total (${n} unpriced)`),
    footerNoteHeading: t('寄送与收款备注', '発送・お支払いメモ', 'Shipping & payment note'),
    omittedShortOnly: (n: number) => t(`另有 ${n} 项没买到，已隐藏`, `ほか ${n} 種は購入なしのため省略`, `${n} not bought, hidden here`),
    omittedPendingOnly: (n: number) => t(`另有 ${n} 项待处理或待分配，暂未列出`, `ほか ${n} 種は未処理・配分待ちのため省略`,
      `${n} pending or unallocated, omitted here`),
    omittedBoth: (short: number, pending: number) => t(`另有 ${short} 项没买到、${pending} 项待处理/待分配，未列出`,
      `ほか ${short} 種未購入・${pending} 種未処理/配分待ちを省略`, `${short} not bought and ${pending} pending/unallocated omitted`),
    allRowsHiddenNotice: t('已隐藏全部少货/未处理项目', '不足・未処理の項目はすべて非表示です', 'All unbought or pending items are hidden.'),
  };
}
