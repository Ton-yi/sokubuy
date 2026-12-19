import {
  DOUJIN_GLOSSARY_BY_KEY,
} from '../../i18n/glossary.ts';
import type { DemandPriority, EventPriorityMode } from '../../domain/priority.ts';
import type {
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
export const EXCEL_REFERENCE_SHEET_NAMES: Readonly<Record<ExcelLocale, string>> = Object.freeze({
  'zh-CN': '展厅与摊位参考',
  ja: 'ホール・配置参照',
});
export const EXCEL_DEFAULT_DATA_SHEET_NAMES: Readonly<Record<ExcelLocale, string>> = Object.freeze({
  'zh-CN': '任务清单',
  ja: '依頼一覧',
});

export const EXCEL_TASK_ID_HEADER = '_sokubuy_task_id';

export const EXCEL_COLUMN_ORDER: readonly ExcelColumnKey[] = Object.freeze([
  'day',
  'hall',
  'boothCode',
  'boothName',
  'boothInfoUrl',
  'customerName',
  'itemName',
  'quantity',
  'referencePrice',
  'maxPrice',
  'priority',
  'orderNote',
]);

export function getExcelColumnHeader(key: ExcelColumnKey, locale: ExcelLocale): string {
  switch (key) {
    case 'day':
      return locale === 'ja' ? '開催日' : '举办日';
    case 'hall':
      return glossaryTerm('venue.hall', locale, locale === 'ja' ? 'ホール' : '展厅');
    case 'boothCode':
      return glossaryTerm('venue.spaceNumber', locale, locale === 'ja' ? '配置番号' : '摊位编号');
    case 'boothName':
      return glossaryTerm('catalog.circleName', locale, locale === 'ja' ? 'サークル名' : '社团名');
    case 'boothInfoUrl':
      return locale === 'ja' ? 'サークルURL' : '摊位资讯链接';
    case 'customerName':
      return glossaryTerm('collaboration.client', locale, locale === 'ja' ? '依頼者' : '客户');
    case 'itemName':
      return glossaryTerm('catalog.item', locale, locale === 'ja' ? '頒布物' : '摊位商品');
    case 'quantity':
      return '数量';
    case 'referencePrice':
      return glossaryTerm('catalog.price', locale, locale === 'ja' ? '頒布価格' : '頒布价');
    case 'maxPrice':
      return locale === 'ja' ? '上限価格' : '单价上限';
    case 'priority':
      return locale === 'ja' ? '優先度' : '优先级';
    case 'orderNote':
      return locale === 'ja' ? '依頼メモ' : '订单备注';
  }
}

export type ExcelRecognizedHeader = ExcelColumnKey | 'taskId';

function normalizeHeaderToken(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000_\-・()/（）【】［］\[\]:：*＊]+/gu, '');
}

const HEADER_ALIAS_MAP: ReadonlyMap<string, ExcelRecognizedHeader> = (() => {
  const aliases: readonly [ExcelRecognizedHeader, readonly string[]][] = [
    ['day', ['举办日', '活動日', '活动日', '開催日', '日程', '日序', 'day', 'eventday', 'date']],
    ['hall', ['展厅', 'ホール', '展館', '展馆', '馆区', 'hall', 'hallname']],
    ['boothCode', ['摊位编号', '攤位編號', '配置番号', '配置', 'スペース番号', 'スペース', '摊位号', '摊位', 'booth', 'boothcode', 'space']],
    ['boothName', ['社团名', '社團名', 'サークル名', 'サークル', '摊主', 'circle', 'circlename', 'boothname']],
    ['boothInfoUrl', ['摊位资讯链接', '攤位資訊連結', '摊位链接', 'サークルurl', 'サークルリンク', '参考链接', 'url', 'boothurl', 'boothinfourl', 'link']],
    ['customerName', ['客户', '客戶', '依頼者', '客户名', '委托人', 'ご依頼者', 'customer', 'customername', 'client']],
    ['itemName', ['摊位商品', '攤位商品', '頒布物', '商品名', '商品', '品名', '作品名', 'item', 'itemname', 'product']],
    ['quantity', ['数量', '數量', '件数', '個数', '冊数', 'qty', 'quantity']],
    ['referencePrice', ['頒布价', '颁布价', '頒布価格', '参考单价', '参考价', '单价', '価格', '単価', 'price', 'unitprice', 'referenceprice']],
    ['maxPrice', ['单价上限', '單價上限', '上限価格', '最高单价', '预算上限', 'maxprice', 'maxunitprice']],
    ['priority', ['优先级', '優先級', '優先度', '重要度', 'priority']],
    ['orderNote', ['订单备注', '訂單備註', '依頼メモ', '备注', '備註', 'メモ', 'note', 'ordernote', 'memo']],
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
    }
  }
  return map;
})();

export function recognizeExcelHeader(raw: string): ExcelRecognizedHeader | null {
  const token = normalizeHeaderToken(raw);
  if (!token) return null;
  return HEADER_ALIAS_MAP.get(token) ?? null;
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

  // Check explicit metadata map first (e.g. "1日目" -> "2026-12-30")
  if (metaDayDates && Object.hasOwn(metaDayDates, text)) {
    const mapped = metaDayDates[text];
    const idx = days.indexOf(mapped);
    return { dayNumber: idx >= 0 ? idx + 1 : null, eventDay: mapped };
  }

  // ISO YYYY-MM-DD (also handle YYYY/MM/DD)
  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text);
  if (isoMatch) {
    const iso = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    const idx = days.indexOf(iso);
    return { dayNumber: idx >= 0 ? idx + 1 : null, eventDay: iso };
  }

  // N日目 / 第N天 / 第N日 / Day N / D1 / bare integer N
  const numMatch = /^(?:(\d+)\s*日目|第\s*(\d+)\s*[天日]|day\s*(\d+)|d\s*(\d+)|(\d+))$/iu.exec(text);
  if (numMatch) {
    const num = Number(numMatch[1] ?? numMatch[2] ?? numMatch[3] ?? numMatch[4] ?? numMatch[5]);
    if (Number.isSafeInteger(num) && num >= 1) {
      const eventDay = days[num - 1] ?? null;
      return { dayNumber: num, eventDay };
    }
  }

  return { dayNumber: null, eventDay: null };
}

export const EXCEL_PRIORITY_LABELS: Readonly<Record<ExcelLocale, Readonly<Record<DemandPriority, string>>>> = Object.freeze({
  'zh-CN': Object.freeze({ must: '必得', high: '高优先', normal: '普通', low: '低优先', casual: '随缘' }),
  ja: Object.freeze({ must: '必須', high: '高', normal: '普通', low: '低', casual: '任意' }),
});

const PRIORITY_PARSE_MAP: ReadonlyMap<string, DemandPriority> = (() => {
  const entries: readonly [DemandPriority, readonly string[]][] = [
    ['must', ['must', '必得', '必須', '最優先', '最高', '5']],
    ['high', ['high', '高优先', '高优先级', '高', '優先', '4']],
    ['normal', ['normal', '普通', '中', '標準', '通常', '3']],
    ['low', ['low', '低优先', '低优先级', '低', '2']],
    ['casual', ['casual', '随缘', '隨緣', '任意', '余裕があれば', '1']],
  ];
  const map = new Map<string, DemandPriority>();
  for (const [priority, words] of entries) {
    for (const word of words) map.set(word.normalize('NFKC').trim().toLowerCase(), priority);
  }
  return map;
})();

export function formatExcelPriority(priority: DemandPriority, locale: ExcelLocale): string {
  return EXCEL_PRIORITY_LABELS[locale][priority] ?? EXCEL_PRIORITY_LABELS[locale].normal;
}

export function parseExcelPriority(raw: string): DemandPriority | null {
  const key = raw.normalize('NFKC').trim().toLowerCase();
  if (!key) return null;
  return PRIORITY_PARSE_MAP.get(key) ?? null;
}

export function excelPriorityDropdownLabels(mode: EventPriorityMode, locale: ExcelLocale): string[] {
  if (mode === 'off') return [];
  const keys: readonly DemandPriority[] = mode === 'five_tier'
    ? ['must', 'high', 'normal', 'low', 'casual']
    : ['high', 'normal', 'low'];
  return keys.map(k => formatExcelPriority(k, locale));
}

export type ExcelSummaryCopy = {
  sheetName: string;
  refSheetName: string;
  title: string;
  modeLabel: string;
  modeTemplate: string;
  modeTasks: string;
  eventLabel: string;
  exportedAtLabel: string;
  scopeLabel: string;
  taskCountLabel: string;
  boothCountLabel: string;
  knownBudgetLabel: string;
  pendingPriceLabel: string;
  dayScheduleHeading: string;
  dayCodeCol: string;
  dayDateCol: string;
  guideHeading: string;
  guideLines: readonly string[];
  globalNoteHeading: string;
  globalNotePlaceholder: string;
  refHallHeader: string;
  refDayHeader: string;
  refPriorityHeader: string;
  refSampleBoothHeader: string;
};

export const GLOBAL_NOTE_PLACEHOLDERS: ReadonlySet<string> = new Set([
  '（可在此填写整份表格的统一说明、加急提醒或临时改单备注；导入时将自动弹窗提醒管理员）',
  '（表全体への連絡事項・優先購入の指示・変更メモなどを記入してください。取り込み時に管理者へ通知されます）',
]);

export function getExcelSummaryCopy(
  locale: ExcelLocale,
  flags: { assignmentEnabled: boolean; requireTaskProducts: boolean },
): ExcelSummaryCopy {
  if (locale === 'ja') {
    const guideLines = [
      '・開催日は「1日目」「2日目」の形式で記入してください（西暦日付は上の日程一覧を参照）。',
      '・頒布価格は「0」＝無料配布（¥0）、空欄＝価格未定（後で補完）として区別されます。',
      '・サークルURL欄は1行表示（折り返しなし）に設定されています。',
      ...(flags.requireTaskProducts
        ? ['・頒布物名と数量（1以上の整数）は必須です。']
        : ['・本イベントでは頒布物名を空欄にしたスペース単位の依頼行も取り込み可能です。']),
      ...(flags.assignmentEnabled
        ? ['・買い出し担当の割り当てはアプリ内のタスク管理画面で行ってください。']
        : []),
    ];
    return {
      sheetName: EXCEL_SUMMARY_SHEET_NAMES.ja,
      refSheetName: EXCEL_REFERENCE_SHEET_NAMES.ja,
      title: 'ソクバイ 依頼シート集計',
      modeLabel: '出力モード',
      modeTemplate: '新規入力用テンプレート',
      modeTasks: '絞り込み結果エクスポート',
      eventLabel: 'イベント名',
      exportedAtLabel: '出力日時',
      scopeLabel: '対象範囲',
      taskCountLabel: '依頼件数',
      boothCountLabel: 'スペース数',
      knownBudgetLabel: '確定予算合計',
      pendingPriceLabel: '価格未定件数',
      dayScheduleHeading: '開催日・西暦日付の対応',
      dayCodeCol: '開催日表記',
      dayDateCol: '西暦日付',
      guideHeading: '記入・取り込み時の注意事項',
      guideLines,
      globalNoteHeading: '全体メモ（2行・取り込み時に管理者へ確認表示）',
      globalNotePlaceholder: '（表全体への連絡事項・優先購入の指示・変更メモなどを記入してください。取り込み時に管理者へ通知されます）',
      refHallHeader: 'ホール一覧',
      refDayHeader: '開催日一覧',
      refPriorityHeader: '優先度一覧',
      refSampleBoothHeader: '配置番号の表記例',
    };
  }

  const guideLines = [
    '· 举办日统一使用「1日目」「2日目」格式（具体西历日期请对照上方举办日程表）。',
    '· 頒布价填写「0」代表无料配布（¥0），留空代表待补价（null），两者严格区分。',
    '· 摊位资讯链接列已设置为单行不换行，避免长链接撑高行高。',
    ...(flags.requireTaskProducts
      ? ['· 摊位商品名称与数量（≥ 1 整数）为必填项。']
      : ['· 本活动允许「纯摊位任务」：摊位商品留空亦可正常导入与往返。']),
    ...(flags.assignmentEnabled
      ? ['· 跑摊人指派请在任务管理界面统一维护，表格仅同步需求与备注字段。']
      : []),
  ];
  return {
    sheetName: EXCEL_SUMMARY_SHEET_NAMES['zh-CN'],
    refSheetName: EXCEL_REFERENCE_SHEET_NAMES['zh-CN'],
    title: 'ソクバイ 任务清单汇总',
    modeLabel: '导出模式',
    modeTemplate: '空白填单模板',
    modeTasks: '当前筛选任务导出',
    eventLabel: '活动名称',
    exportedAtLabel: '导出时间',
    scopeLabel: '导出范围',
    taskCountLabel: '任务总数',
    boothCountLabel: '涉及摊位数',
    knownBudgetLabel: '已知预算合计',
    pendingPriceLabel: '待补价项数',
    dayScheduleHeading: '举办日与西历日期对照',
    dayCodeCol: '表格举办日',
    dayDateCol: '对应西历日期',
    guideHeading: '填写与导入说明',
    guideLines,
    globalNoteHeading: '全局备注（两行输入区 · 导入时将醒目提醒管理员）',
    globalNotePlaceholder: '（可在此填写整份表格的统一说明、加急提醒或临时改单备注；导入时将自动弹窗提醒管理员）',
    refHallHeader: '展厅字典',
    refDayHeader: '举办日字典',
    refPriorityHeader: '优先级字典',
    refSampleBoothHeader: '摊位编号示例',
  };
}

export function isNonDataSheetName(sheetName: string): boolean {
  const trimmed = sheetName.trim();
  return trimmed === EXCEL_META_SHEET_NAME
    || trimmed === EXCEL_SUMMARY_SHEET_NAMES['zh-CN']
    || trimmed === EXCEL_SUMMARY_SHEET_NAMES.ja
    || trimmed === EXCEL_REFERENCE_SHEET_NAMES['zh-CN']
    || trimmed === EXCEL_REFERENCE_SHEET_NAMES.ja;
}

export function isSummarySheetName(sheetName: string): boolean {
  const trimmed = sheetName.trim();
  return trimmed === EXCEL_SUMMARY_SHEET_NAMES['zh-CN'] || trimmed === EXCEL_SUMMARY_SHEET_NAMES.ja;
}
