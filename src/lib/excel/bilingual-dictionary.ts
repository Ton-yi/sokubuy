import { DOUJIN_GLOSSARY_BY_KEY } from '../../i18n/glossary.ts';
import {
  FIVE_TIER_PRIORITIES,
  normalizeResolvedPriorityDisplayStyle,
  resolvePriorityDisplayTier,
  THREE_TIER_PRIORITIES,
  type DemandPriority,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
} from '../../domain/priority.ts';
import type {
  ExcelAudience,
  ExcelColumnKey,
  ExcelLocale,
} from './types.ts';

function glossaryTerm(key: string, locale: ExcelLocale, fallback: string): string {
  const entry = DOUJIN_GLOSSARY_BY_KEY.get(key);
  if (!entry) return fallback;
  return locale === 'ja' ? entry.ja : entry.zhCN;
}

export const EXCEL_META_SHEET_NAME = '_sokubuy_meta';
export const EXCEL_SUMMARY_SHEET_NAMES: Readonly<Record<ExcelLocale, string>> = Object.freeze({
  'zh-CN': '汇总',
  ja: '集計',
});
export const EXCEL_CATALOG_SHEET_NAMES: Readonly<Record<ExcelLocale, string>> = Object.freeze({
  'zh-CN': '既有摊位与商品表',
  ja: '登録済スペース一覧',
});
export const EXCEL_DICTIONARY_SHEET_NAMES: Readonly<Record<ExcelLocale, string>> = Object.freeze({
  'zh-CN': '选项字典与输入技巧',
  ja: '選択肢・入力のコツ',
});
/** Legacy Sheet name retained for backward-compatible skip recognition on import. */
export const EXCEL_REFERENCE_SHEET_NAMES: Readonly<Record<ExcelLocale, string>> = Object.freeze({
  'zh-CN': '展厅与摊位参考',
  ja: 'ホール・配置参照',
});
export const EXCEL_DEFAULT_DATA_SHEET_NAMES: Readonly<Record<ExcelLocale, string>> = Object.freeze({
  'zh-CN': '任务批量导入表',
  ja: 'タスク一括取込',
});
export const EXCEL_CUSTOMER_DATA_SHEET_NAMES: Readonly<Record<ExcelLocale, string>> = Object.freeze({
  'zh-CN': '需求填写表',
  ja: '依頼入力シート',
});

export const EXCEL_TASK_ID_HEADER = '_sokubuy_task_id';
export const EXCEL_UNIQ_BOOTH_HEADER = '_UniqBooth';
export const EXCEL_EFF_QTY_HEADER = '_EffQty';
export const EXCEL_LINE_AMT_HEADER = '_LineAmt';
export const EXCEL_LOOKUP_KEY_HEADER = '_LookupKey';

/** Exact v3 locked column order. */
export const EXCEL_COLUMN_ORDER: readonly ExcelColumnKey[] = Object.freeze([
  'customerName',
  'day',
  'hall',
  'boothCode',
  'boothName',
  'boothInfoUrl',
  'itemName',
  'referencePrice',
  'quantity',
  'maxPrice',
  'priority',
  'orderNote',
  'boothNote',
]);

export function getExcelDefaultDataSheetName(locale: ExcelLocale, audience: ExcelAudience = 'admin'): string {
  return audience === 'customer'
    ? EXCEL_CUSTOMER_DATA_SHEET_NAMES[locale]
    : EXCEL_DEFAULT_DATA_SHEET_NAMES[locale];
}

export function getExcelColumnHeader(
  key: ExcelColumnKey,
  locale: ExcelLocale,
  options?: { audience?: ExcelAudience; required?: boolean },
): string {
  const audience = options?.audience ?? 'admin';
  const suffix = options?.required ? ' *' : '';
  switch (key) {
    case 'customerName':
      return `${locale === 'ja' ? '顧客名' : '客户名'}${suffix}`;
    case 'day':
      return `${locale === 'ja' ? '開催日' : '举办日'}${suffix}`;
    case 'hall':
      return `${glossaryTerm('venue.hall', locale, locale === 'ja' ? 'ホール' : '展厅')}${suffix}`;
    case 'boothCode':
      return `${locale === 'ja' ? 'スペースNo.' : '摊位号'}${suffix}`;
    case 'boothName':
      return glossaryTerm('catalog.circleName', locale, locale === 'ja' ? 'サークル名' : '社团名');
    case 'boothInfoUrl':
      return locale === 'ja' ? 'お品書きURL' : '摊位链接（X/品书网址）';
    case 'itemName':
      return `${locale === 'ja' ? '頒布物名' : '商品名'}${suffix}`;
    case 'referencePrice':
      return locale === 'ja' ? '参考価格(円)' : '参考单价(日元)';
    case 'quantity':
      return `${locale === 'ja' ? '希望数' : '需求数量'}${suffix}`;
    case 'maxPrice':
      return locale === 'ja' ? '上限価格(円)' : '单价上限(日元)';
    case 'priority':
      return locale === 'ja' ? '優先度' : '优先级';
    case 'orderNote':
      if (audience === 'customer') {
        return locale === 'ja' ? '注文備考（スペース共通）' : '订单备注（同摊共享）';
      }
      return locale === 'ja' ? '注文備考' : '订单备注';
    case 'boothNote':
      return locale === 'ja' ? 'スペース備考(内部用)' : '摊位备注（内部共享）';
  }
}

export function getExcelColumnHint(
  key: ExcelColumnKey,
  locale: ExcelLocale,
  flags: {
    audience: ExcelAudience;
    requireTaskProducts: boolean;
    priorityMode: EventPriorityMode;
    priorityDisplayStyle?: ResolvedPriorityDisplayStyle | null;
  },
): string {
  const priorityStyle = normalizeResolvedPriorityDisplayStyle(flags.priorityDisplayStyle);
  const priorityHint = (): string => {
    if (priorityStyle.preset === 'standard') {
      if (locale === 'ja') {
        return flags.priorityMode === 'five_tier' ? '必須〜任意（空欄=中）' : '高・中・低（空欄=中）';
      }
      return flags.priorityMode === 'five_tier' ? '必得〜随缘（留空=中）' : '高/中/低（留空=中）';
    }
    const labels = excelPriorityDropdownLabels(flags.priorityMode, locale, priorityStyle);
    const normalLabel = formatExcelPriority('normal', locale, { mode: flags.priorityMode, style: priorityStyle });
    if (labels.length === 0) return '';
    if (locale === 'ja') {
      return `${labels.join('・')}（空欄=${normalLabel}）`;
    }
    return `${labels.join('/')}（留空=${normalLabel}）`;
  };
  if (locale === 'ja') {
    switch (key) {
      case 'customerName': return '既存選択または新規入力';
      case 'day': return '1日目 / 2日目';
      case 'hall': return 'イベント原表記';
      case 'boothCode': return '例: A-01a / あ-12b';
      case 'boothName': return '自動表示・上書き可';
      case 'boothInfoUrl': return '1行表示・改行なし';
      case 'itemName': return flags.requireTaskProducts ? '候補選択または自由入力' : '空欄可（スペース単位依頼）';
      case 'referencePrice': return '0=無料 / 空欄=価格未定';
      case 'quantity': return '正の整数（空欄=1）';
      case 'maxPrice': return '任意の上限予算';
      case 'priority': return priorityHint();
      case 'orderNote': return flags.audience === 'customer' ? 'セル内改行は Alt+Enter' : '生成時は常時出力';
      case 'boothNote': return 'スタッフ間共有メモ';
    }
  }
  switch (key) {
    case 'customerName': return '下拉选已有或填新客户';
    case 'day': return '1日目 / 2日目';
    case 'hall': return '活动原展厅名';
    case 'boothCode': return '例 A-01a / あ-12b';
    case 'boothName': return '自动带出，可直接改写';
    case 'boothInfoUrl': return '单行显示不换行';
    case 'itemName': return flags.requireTaskProducts ? '下拉选已有或手打新品' : '可留空（纯摊位任务）';
    case 'referencePrice': return '0=无料 / 留空=待补价';
    case 'quantity': return '正整数，留空默认 1';
    case 'maxPrice': return '选填预算上限';
    case 'priority': return priorityHint();
    case 'orderNote': return flags.audience === 'customer' ? '格内换行按 Alt+Enter' : '生成模板强制保留此列';
    case 'boothNote': return '仅内部成员跑摊可见';
  }
}

export type ExcelRecognizedHeader = ExcelColumnKey | 'taskId';

function normalizeHeaderToken(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000_\-・()/（）【】［］\[\]:：*＊.。]+/gu, '');
}

const HEADER_ALIAS_MAP: ReadonlyMap<string, ExcelRecognizedHeader> = (() => {
  const aliases: readonly [ExcelRecognizedHeader, readonly string[]][] = [
    ['day', ['举办日', '活動日', '活动日', '開催日', '日程', '日序', 'day', 'eventday', 'date']],
    ['hall', ['展厅', 'ホール', '展館', '展馆', '馆区', 'hall', 'hallname']],
    ['boothCode', ['摊位号', '攤位號', '摊位编号', '攤位編號', '配置番号', '配置', 'スペースno', 'スペース番号', 'スペース', '摊位', 'booth', 'boothcode', 'space']],
    ['boothName', ['社团名', '社團名', 'サークル名', 'サークル', '摊主', 'circle', 'circlename', 'boothname']],
    ['boothInfoUrl', ['摊位链接x品书网址', '摊位链接', '攤位連結', '摊位资讯链接', '攤位資訊連結', 'お品書きurl', 'サークルurl', 'サークルリンク', '参考链接', 'url', 'boothurl', 'boothinfourl', 'link']],
    ['customerName', ['客户名', '客戶名', '客户', '客戶', '顧客名', '顧客', '依頼者', '委托人', 'ご依頼者', 'customer', 'customername', 'client']],
    ['itemName', ['商品名', '頒布物名', '摊位商品', '攤位商品', '頒布物', '商品', '品名', '作品名', 'item', 'itemname', 'product']],
    ['quantity', ['需求数量', '需求數量', '希望数', '希望數', '数量', '數量', '件数', '個数', '冊数', 'qty', 'quantity']],
    ['referencePrice', ['参考单价日元', '参考单价', '參考單價', '参考価格円', '参考価格', '頒布价', '颁布价', '頒布価格', '参考价', '单价', '価格', '単価', 'price', 'unitprice', 'referenceprice']],
    ['maxPrice', ['单价上限日元', '单价上限', '單價上限', '上限価格円', '上限価格', '最高单价', '预算上限', 'maxprice', 'maxunitprice']],
    ['priority', ['优先级', '優先級', '優先度', '重要度', 'priority']],
    ['orderNote', ['订单备注', '訂單備註', '订单备注同摊共享', '注文備考', '注文備考スペース共通', '依頼メモ', '备注', '備註', 'メモ', 'note', 'ordernote', 'memo']],
    ['boothNote', ['摊位备注内部共享', '摊位备注', '攤位備註', '攤位備註內部共享', 'スペース備考内部用', 'スペース備考', '内部备注', 'boothnote', 'internalnote']],
    ['taskId', [EXCEL_TASK_ID_HEADER, 'taskid', '任务标识', '任务id', 'タスクid']],
  ];
  const map = new Map<string, ExcelRecognizedHeader>();
  for (const [key, list] of aliases) {
    for (const label of list) {
      map.set(normalizeHeaderToken(label), key);
    }
    if (key !== 'taskId') {
      map.set(normalizeHeaderToken(getExcelColumnHeader(key, 'zh-CN')), key);
      map.set(normalizeHeaderToken(getExcelColumnHeader(key, 'ja')), key);
      map.set(normalizeHeaderToken(getExcelColumnHeader(key, 'zh-CN', { audience: 'customer' })), key);
      map.set(normalizeHeaderToken(getExcelColumnHeader(key, 'ja', { audience: 'customer' })), key);
    }
  }
  return map;
})();

export function recognizeExcelHeader(raw: string): ExcelRecognizedHeader | null {
  const token = normalizeHeaderToken(raw);
  if (!token) return null;
  return HEADER_ALIAS_MAP.get(token) ?? null;
}

/** Detects v3 Row 3 scrollable hint row immediately below the header so it is never imported as a task. */
export function isExcelHintRowValues(values: {
  rawDay: string;
  rawHall: string;
  boothCode: string;
  boothName: string;
  rawQuantity: string;
  quantityValue?: number | null;
  rawReferencePrice: string;
  referencePriceValue?: number | null;
  rawOrderNote: string;
}): boolean {
  // Never drop a row where the user typed an actual booth code, numeric quantity, or numeric price over Row 3.
  if (values.boothCode && !/^例[:：\s]/u.test(values.boothCode)) return false;
  if (values.quantityValue != null) return false;
  if (values.referencePriceValue != null) return false;

  let score = 0;
  if (/^1日目\s*\/\s*2日目$/u.test(values.rawDay)) score += 1;
  if (/^(?:活动原展厅名|イベント原表記)$/u.test(values.rawHall)) score += 1;
  if (/^例[:：\s]/u.test(values.boothCode)) score += 2;
  if (/自动带出|自動表示/u.test(values.boothName)) score += 1;
  if (/正整数|正の整数/u.test(values.rawQuantity)) score += 2;
  if (/无料.*待补价|無料.*未定|自动联动|自動表示/u.test(values.rawReferencePrice)) score += 1;
  if (/Alt\s*\+\s*Enter|生成模板强制保留|生成時は常時出力/u.test(values.rawOrderNote)) score += 1;
  return score >= 2;
}

/**
 * Day format invariant: ALWAYS `1日目`, `2日目`, `3日目` in BOTH zh-CN and ja workbooks.
 */
export function formatExcelDayLabel(dayNumber1Based: number): string {
  const safe = Number.isFinite(dayNumber1Based) && dayNumber1Based >= 1 ? Math.floor(dayNumber1Based) : 1;
  return `${safe}日目`;
}

export function formatEventDayToExcelLabel(eventDay: string | null | undefined, days: readonly string[]): string {
  if (!eventDay) return '';
  const idx = days.indexOf(eventDay);
  if (idx >= 0) return formatExcelDayLabel(idx + 1);
  return eventDay;
}

export function parseExcelDayLabel(
  raw: string,
  days: readonly string[],
  metaDayDates?: Readonly<Record<string, string>>,
): { dayNumber: number | null; eventDay: string | null } {
  const text = raw.normalize('NFKC').trim();
  if (!text) return { dayNumber: null, eventDay: null };

  if (metaDayDates && Object.hasOwn(metaDayDates, text)) {
    const mapped = metaDayDates[text];
    const idx = days.indexOf(mapped);
    return { dayNumber: idx >= 0 ? idx + 1 : null, eventDay: mapped };
  }

  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text);
  if (isoMatch) {
    const iso = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    const idx = days.indexOf(iso);
    return { dayNumber: idx >= 0 ? idx + 1 : null, eventDay: iso };
  }

  // Handle "1日目 (2026-12-30)" / "1日目" / "第1天" / "Day 1" / "D1" / "1"
  const numMatch = /^(?:(\d+)\s*日目(?:\s*\([^)]*\))?|第\s*(\d+)\s*[天日](?:\s*\([^)]*\))?|day\s*(\d+)|d\s*(\d+)|(\d+))$/iu.exec(text);
  if (numMatch) {
    const num = Number(numMatch[1] ?? numMatch[2] ?? numMatch[3] ?? numMatch[4] ?? numMatch[5]);
    if (Number.isSafeInteger(num) && num >= 1) {
      const eventDay = days[num - 1] ?? null;
      return { dayNumber: num, eventDay };
    }
  }

  return { dayNumber: null, eventDay: null };
}

/** Priority labels finalized by user: ja = 必須/高/中/低/任意, zh-CN = 必得/高/中/低/随缘. */
export const EXCEL_PRIORITY_LABELS: Readonly<Record<ExcelLocale, Readonly<Record<DemandPriority, string>>>> = Object.freeze({
  'zh-CN': Object.freeze({ must: '必得', high: '高', normal: '中', low: '低', casual: '随缘' }),
  ja: Object.freeze({ must: '必須', high: '高', normal: '中', low: '低', casual: '任意' }),
});

const PRIORITY_PARSE_MAP: ReadonlyMap<string, DemandPriority> = (() => {
  const entries: readonly [DemandPriority, readonly string[]][] = [
    ['must', ['must', '必得', '必須', '最優先', '最高', '5']],
    ['high', ['high', '高', '高优先', '高优先级', '優先', '4']],
    ['normal', ['normal', '中', '普通', '標準', '通常', '3']],
    ['low', ['low', '低', '低优先', '低优先级', '2']],
    ['casual', ['casual', '随缘', '隨緣', '任意', 'おまかせ', '余裕があれば', '1']],
  ];
  const map = new Map<string, DemandPriority>();
  for (const [priority, words] of entries) {
    for (const word of words) map.set(word.normalize('NFKC').trim().toLowerCase(), priority);
  }
  return map;
})();

export function formatExcelPriority(
  priority: DemandPriority,
  locale: ExcelLocale,
  options?: {
    mode?: EventPriorityMode;
    style?: ResolvedPriorityDisplayStyle | null;
  },
): string {
  if (options?.mode === 'off') return '';
  const normalized = normalizeResolvedPriorityDisplayStyle(options?.style);
  if (normalized.preset === 'standard') {
    return EXCEL_PRIORITY_LABELS[locale][priority] ?? EXCEL_PRIORITY_LABELS[locale].normal;
  }
  return resolvePriorityDisplayTier(priority, options?.mode ?? 'three_tier', normalized, locale).label;
}

function matchPriorityAgainstStyle(
  key: string,
  style: ResolvedPriorityDisplayStyle | null | undefined,
  mode: EventPriorityMode,
): DemandPriority | null {
  const normalized = normalizeResolvedPriorityDisplayStyle(style);
  if (normalized.preset === 'standard') return null;
  const effectiveMode: EventPriorityMode = mode === 'off' ? 'three_tier' : mode;
  const orderedTiers: readonly DemandPriority[] = effectiveMode === 'five_tier'
    ? FIVE_TIER_PRIORITIES
    : [...THREE_TIER_PRIORITIES, 'must', 'casual'];
  let matched: DemandPriority | null = null;
  for (const tier of orderedTiers) {
    const label = resolvePriorityDisplayTier(tier, effectiveMode, normalized, 'zh-CN')
      .label
      .normalize('NFKC')
      .trim()
      .toLowerCase();
    if (label && label === key) {
      // Ambiguous collision across multiple tiers in the same style: refuse to guess silently.
      if (matched !== null) return null;
      matched = tier;
    }
  }
  return matched;
}

export function parseExcelPriority(
  raw: string,
  options?: {
    mode?: EventPriorityMode;
    style?: ResolvedPriorityDisplayStyle | null;
    workbookMode?: EventPriorityMode;
    workbookStyle?: ResolvedPriorityDisplayStyle | null;
  },
): DemandPriority | null {
  const key = raw.normalize('NFKC').trim().toLowerCase();
  if (!key) return null;
  if (options?.workbookStyle) {
    const normalizedWorkbook = normalizeResolvedPriorityDisplayStyle(options.workbookStyle);
    if (normalizedWorkbook.preset === 'standard') {
      // Honor explicit standard workbook metadata before current event custom overrides.
      const fromWorkbookStandard = PRIORITY_PARSE_MAP.get(key);
      if (fromWorkbookStandard) return fromWorkbookStandard;
    } else {
      const fromWorkbook = matchPriorityAgainstStyle(
        key,
        normalizedWorkbook,
        options.workbookMode ?? options.mode ?? 'three_tier',
      );
      if (fromWorkbook) return fromWorkbook;
    }
  }
  if (options?.style) {
    const fromEvent = matchPriorityAgainstStyle(
      key,
      options.style,
      options.mode ?? 'three_tier',
    );
    if (fromEvent) return fromEvent;
  }
  const fromStandard = PRIORITY_PARSE_MAP.get(key);
  if (fromStandard) return fromStandard;
  // Also recognize star notation as a generic fallback when importing across presets.
  const starFallback = matchPriorityAgainstStyle(
    key,
    { preset: 'stars', styleId: null, styleName: null, tiers: null },
    options?.mode ?? 'five_tier',
  );
  if (starFallback) return starFallback;
  return null;
}

export function excelPriorityDropdownLabels(
  mode: EventPriorityMode,
  locale: ExcelLocale,
  style?: ResolvedPriorityDisplayStyle | null,
): string[] {
  if (mode === 'off') return [];
  const keys: readonly DemandPriority[] = mode === 'five_tier'
    ? FIVE_TIER_PRIORITIES
    : THREE_TIER_PRIORITIES;
  return keys.map(k => formatExcelPriority(k, locale, { mode, style }));
}

export type ExcelWorkbookCopy = {
  summarySheetName: string;
  catalogSheetName: string;
  dictionarySheetName: string;
  dataBanner: string;
  summaryBanner: string;
  grandTotalHeaders: readonly [string, string, string, string];
  grandTotalLabel: string;
  groupHeaders: readonly [string, string, string, string];
  globalNoteTitle: string;
  catalogBanner: string;
  catalogSubtitle: string;
  catalogHeaders: readonly string[];
  dictionaryBanner: string;
  dictionaryHeadersAdmin: readonly string[];
  dictionaryHeadersCustomer: readonly string[];
  keyboardTips: readonly string[];
};

export const GLOBAL_NOTE_PLACEHOLDERS: ReadonlySet<string> = new Set([
  '（可在此填写整份表格的统一说明、加急提醒或临时改单备注；导入时将自动弹窗提醒管理员）',
  '（表全体への連絡事項・優先購入の指示・変更メモなどを記入してください。取り込み時に管理者へ通知されます）',
]);

export function getExcelWorkbookCopy(
  locale: ExcelLocale,
  flags: {
    eventName: string;
    audience: ExcelAudience;
    mode: 'template' | 'tasks';
    assignmentEnabled: boolean;
    requireTaskProducts: boolean;
  },
): ExcelWorkbookCopy {
  const eventTag = flags.eventName ? ` · ${flags.eventName}` : '';
  if (locale === 'ja') {
    const dataBanner = flags.audience === 'customer'
      ? `ソクバイ ご依頼一括入力シート（お客様用${eventTag}） — 緑色の列は必須です。スペースNo.を入力するとサークル名・頒布物候補・参考価格が自動連動します`
      : `ソクバイ タスク一括取込シート（管理者用${eventTag}） — 緑色の列は必須です。開催日は 1日目/2日目 統一、ホールはイベント原表記、URLは1行表示（折り返しなし）`;
    const keyboardTips = [
      '【PC入力のコツ 1】同じセル内で改行する（備考・全体メモなど）： Alt + Enter （Macは Control + Option + Return）',
      '【PC入力のコツ 2】上の行と同じセル内容を素早くコピー（同じスペースで複数頒布物を頼む時）： Ctrl + D',
      '【PC入力のコツ 3】WebやX（旧Twitter）から書式なしで文字だけ貼り付け： Ctrl + Shift + V',
      '【PC入力のコツ 4】マウスを使わずセルのプルダウン候補を開く： Alt + ↓（下矢印キー）',
      '【PC入力のコツ 5】誤って自動数式を上書きした時に元に戻す： Ctrl + Z',
      '【価格ルール】参考価格「0」は無料配布（¥0）、空欄は価格未定（後で補完）として厳密に区別されます。',
      ...(flags.requireTaskProducts
        ? ['【頒布物ルール】頒布物名と希望数（1以上の整数）は必須です。']
        : ['【頒布物ルール】本イベントでは頒布物名を空欄にしたスペース単位の依頼行も取り込み可能です。']),
      ...(flags.assignmentEnabled
        ? ['【担当割当】買い出し担当の割り当てはアプリ内のタスク管理画面で行ってください。']
        : []),
      '【取込ルール】開催日は全言語共通で「1日目・2日目」表記（具体的な日付は集計シートに記載）、ホール名はイベント原表記をそのまま使用します。',
    ];
    return {
      summarySheetName: EXCEL_SUMMARY_SHEET_NAMES.ja,
      catalogSheetName: EXCEL_CATALOG_SHEET_NAMES.ja,
      dictionarySheetName: EXCEL_DICTIONARY_SHEET_NAMES.ja,
      dataBanner,
      summaryBanner: 'ご依頼内容 リアルタイム集計 ＆ 管理者への全体メモ（入力シートの内容から自動計算されます）',
      grandTotalHeaders: ['全体集計項目', '現在のスペース数', '希望頒布物合計(点)', '予想金額合計(円)'],
      grandTotalLabel: '全体合計（全日程・全ホール）',
      groupHeaders: ['開催日（第1階層） / ホール（第2階層）', 'スペース数', '希望数合計', '予想金額(円)'],
      globalNoteTitle: '【管理者へのメッセージ（全体メモ）】 ※下の枠内に入力した文章は、管理者がこのExcelを取り込んだ際にポップアップ画面で表示されます',
      catalogBanner: '登録済スペース・頒布物一覧（出力時点の最新データ・プライバシー保護のため他のお客様名や個別備考は一切含まれません）',
      catalogSubtitle: '※ 入力シートで下記のスペースNo.を入力すると、サークル名・お品書きURL・頒布物プルダウン・参考価格が自動的に補完されます。',
      catalogHeaders: ['開催日', 'ホール', 'スペースNo.', 'サークル名', 'お品書きURL', '登録済の頒布物名', '参考価格(円)', '_NormBooth', '_Key'],
      dictionaryBanner: '選択肢マスタ ＆ PCキーボード入力のコツ（システム出力時に自動生成）',
      dictionaryHeadersAdmin: ['開催日', 'ホール', '優先度', '登録済顧客', 'Excel PCキーボード便利ショートカット ＆ 入力ルール'],
      dictionaryHeadersCustomer: ['開催日', 'ホール', '優先度', 'Excel PCキーボード便利ショートカット ＆ 入力ルール'],
      keyboardTips,
    };
  }

  const dataBanner = flags.audience === 'customer'
    ? `ソクバイ 委托需求批量填写表（客户版${eventTag}） — 绿底列为必填；输入摊位号可自动带出社团名、下拉选已有商品并联动参考单价`
    : `ソクバイ 任务管理批量导入表（管理员版${eventTag}） — 绿底列为必填；举办日统一用 1日目/2日目，展厅原样读取活动字段，链接限定单行显示`;
  const keyboardTips = [
    '【键盘技巧 1】在同一单元格内换行（写多条订单备注或全局留言时常用）：按 Alt + Enter（Mac 电脑按 Control + Option + Return）',
    '【键盘技巧 2】同一摊位买多件商品时，快速复制上一行同列内容（举办日/展厅/摊位号）：选中下一格按 Ctrl + D',
    '【键盘技巧 3】从 X/网页复制文字粘贴不带杂乱字体底色：按 Ctrl + Shift + V（或粘贴后按 Ctrl 选只保留文本）',
    '【键盘技巧 4】双手不离键盘直接展开当前格的下拉菜单（选展厅/已有商品/优先级）：按 Alt + ↓（方向键下）',
    '【键盘技巧 5】如果不小心删掉了社团名/单价格子的自动联动公式：按 Ctrl + Z 撤销即可恢复；也可直接打字覆盖',
    '【价格规则】参考单价填「0」代表无料配布（¥0），留空代表待补价（null），两者严格区分。',
    ...(flags.requireTaskProducts
      ? ['【商品规则】商品名与需求数量（≥ 1 整数）为必填项。']
      : ['【商品规则】本活动允许「纯摊位任务」：商品名留空亦可正常导入与往返。']),
    ...(flags.assignmentEnabled
      ? ['【成员指派】跑摊人指派请在任务管理界面统一维护，表格仅同步需求与备注字段。']
      : []),
    '【规格说明】举办日在各语言表格内统一使用「1日目 / 2日目」（具体日期仅在汇总页展示），展厅直接采用活动原字段不做翻译。',
  ];
  return {
    summarySheetName: EXCEL_SUMMARY_SHEET_NAMES['zh-CN'],
    catalogSheetName: EXCEL_CATALOG_SHEET_NAMES['zh-CN'],
    dictionarySheetName: EXCEL_DICTIONARY_SHEET_NAMES['zh-CN'],
    dataBanner,
    summaryBanner: '需求实时汇总 ＆ 给管理员留言（全局备注） — 数据随填写表自动实时统计',
    grandTotalHeaders: ['汇总范围', '当前摊位数量', '需求商品合计(件)', '预计花费总额(日元)'],
    grandTotalLabel: '全场总计（全部日期 · 全部展厅）',
    groupHeaders: ['日期（第一级） / 展厅（第二级）', '摊位数量', '需求商品合计', '预计花费(日元)'],
    globalNoteTitle: '【给管理员留言（全局备注）】 说明：在下方框内输入的文字，将在管理员导入此表格后直接弹窗显示',
    catalogBanner: '本活动既有摊位与商品一览（导出时实时生成公开目录，严格不含任何其他客户姓名、数量与备注）',
    catalogSubtitle: '提示：在填写表输入下方任意摊位号，即可自动联动带出社团名、已有商品下拉菜单与参考单价。',
    catalogHeaders: ['举办日', '展厅', '摊位号', '社团名', '摊位链接', '已有商品名', '共识参考单价(日元)', '_NormBooth', '_Key'],
    dictionaryBanner: '本活动下拉选项字典 ＆ 电脑键盘 Excel 实用输入技巧（导出时动态注入）',
    dictionaryHeadersAdmin: ['可用举办日', '可用展厅', '可用优先级', '已有客户参考', 'Excel 电脑键盘输入技巧 ＆ 导入规则说明'],
    dictionaryHeadersCustomer: ['可用举办日', '可用展厅', '可用优先级', 'Excel 电脑键盘输入技巧 ＆ 填写规则说明'],
    keyboardTips,
  };
}

export function isNonDataSheetName(sheetName: string): boolean {
  const trimmed = sheetName.trim();
  return trimmed === EXCEL_META_SHEET_NAME
    || trimmed === EXCEL_SUMMARY_SHEET_NAMES['zh-CN']
    || trimmed === EXCEL_SUMMARY_SHEET_NAMES.ja
    || trimmed === EXCEL_CATALOG_SHEET_NAMES['zh-CN']
    || trimmed === EXCEL_CATALOG_SHEET_NAMES.ja
    || trimmed === EXCEL_DICTIONARY_SHEET_NAMES['zh-CN']
    || trimmed === EXCEL_DICTIONARY_SHEET_NAMES.ja
    || trimmed === EXCEL_REFERENCE_SHEET_NAMES['zh-CN']
    || trimmed === EXCEL_REFERENCE_SHEET_NAMES.ja;
}

export function isSummarySheetName(sheetName: string): boolean {
  const trimmed = sheetName.trim();
  return trimmed === EXCEL_SUMMARY_SHEET_NAMES['zh-CN'] || trimmed === EXCEL_SUMMARY_SHEET_NAMES.ja;
}
