import { BOOTH_PREFIX_CHAR_CLASS, normalizeTolerantBoothCodeInput } from '../domain/booths.ts';
import type { CopilotProposal } from './ai-copilot.ts';
import { normalizeBoothInfoUrl } from './booth-info-url.ts';
import { operationId } from './id.ts';
import { cleanTaskEntryBoothLookup } from './task-entry-booth.ts';
import { managedTaskStatus, type ManagedTask } from './task-management.ts';

export const TASK_BULK_AI_MAX_IMAGES = 20;
export const TASK_BULK_AI_BATCH_SIZE = 3;

export type TaskBulkAiDraftStatus = 'pending' | 'saving' | 'saved' | 'error' | 'dismissed';

export type TaskBulkAiDuplicateHit = {
  taskId: string;
  boothCode: string;
  customerName: string;
  itemName: string;
  quantityRequested: number;
};

export type TaskBulkAiDraft = {
  id: string;
  operationId: string;
  proposal: CopilotProposal;
  status: TaskBulkAiDraftStatus;
  attachCatalogImages: boolean;
  savedTaskIds?: string[];
  savedBoothCode?: string;
  error?: string | null;
  duplicates: TaskBulkAiDuplicateHit[];
  sourceKind: 'tabular' | 'ai_batch' | 'chat';
};

export type TabularBulkParseResult = {
  recognized: boolean;
  proposals: CopilotProposal[];
  skippedRows: number;
};

export type BulkImageSlice = {
  batchIndex: number;
  totalBatches: number;
  imageOffset: number;
  files: File[];
};

const prefix = `([${BOOTH_PREFIX_CHAR_CLASS}]+)-?([0-9]+)`;
const single = new RegExp('^' + prefix + '([a-z]?)$', 'u');
const halves = new RegExp('^' + prefix + String.raw`a(?:[+.·・/,、&-](?:(?:\1-?)?\2)?)?b$`, 'u');
const pair = new RegExp('^' + prefix + String.raw`(?:[+.·・/-](?:\1-?)?|\1-?)(\d+)$`, 'u');
const combinedHall = new RegExp('^([東东西南北][0-9]{2,})[-·・/]?(' + prefix + '.*)$', 'u');
const unpad = (digits: string) => digits.replace(/^0+(?=\d)/, '');

function boothParts(raw: string) {
  const { cleanedCode, strippedCode, hallHint, dayOrdinal } = cleanTaskEntryBoothLookup(raw);
  // The shared lookup handles individual halls. A combined hall such as 東123 is also a hint.
  const combined = !strippedCode && combinedHall.exec(cleanedCode);
  const code = normalizeTolerantBoothCodeInput(strippedCode ?? (combined ? combined[2] : cleanedCode));
  const hint = combined ? combined[1] : hallHint;
  const joined = halves.exec(code);
  const increment = pair.exec(code);
  const match = joined ?? increment ?? single.exec(code);
  if (!match) return { boothCode: code, hallHint: hint, dayOrdinal, key: '' };
  const [, block, digits, tail] = match;
  const suffix = joined ? 'ab' : increment ? `·${tail}` : tail;
  return {
    boothCode: `${block}-${digits}${suffix}`, hallHint: hint, dayOrdinal,
    key: `${block}:${unpad(digits)}:${increment ? '·' + unpad(tail) : suffix}`,
  };
}

export function canonicalizeBulkBoothCode(raw: string) {
  const { boothCode, hallHint, dayOrdinal } = boothParts(raw);
  return { boothCode, hallHint, dayOrdinal };
}

export function boothComparisonKey(raw: string): string {
  return boothParts(raw).key;
}

const aliases = {
  booth: '摊位 摊位号 摊位编号 攤位 攤位號 攤位編號 スペース スペースno スペース番号 配置 配置番号 booth boothcode boothno space code',
  circle: '社团 社团名 社團 社團名 サークル サークル名 摊主 circle circlename boothname',
  item: '商品 商品名 商品名称 商品名稱 品名 颁布物 頒布物 頒布物名 摊位商品 攤位商品 作品名 item itemname product title name',
  qty: '数量 數量 数 需求数量 需求數量 依頼数量 希望数 希望數 点数 點數 件数 個数 冊数 qty quantity count',
  price: '单价 單價 参考单价 参考单价日元 參考單價 参考价 颁布价 頒布价 頒布価格 价格 價格 単価 価格 参考価格 参考価格円 参考単価 参考単価円 price unitprice referenceprice yen jpy',
  customer: '客户 客户名 客戶 客戶名 顾客 顧客 顧客名 委托人 委託人 依頼者 依頼者名 ご依頼者 customer customername client buyer',
  day: '日期 举办日 舉辦日 活动日 活動日 開催日 日程 日序 day date eventday',
  hall: '展厅 展廳 展馆 展館 馆区 ホール 地区 地區 hall hallname',
  note: '备注 備註 订单备注 訂單備註 订单备注同摊共享 注文備考 注文備考スペース共通 依頼メモ メモ note notes ordernote remark remarks memo',
  url: '链接 連結 摊位链接 攤位連結 摊位链接x品书网址 摊位资讯链接 攤位資訊連結 品书链接 参考链接 お品書きurl サークルurl サークルリンク boothurl boothinfourl url link',
};
type Column = keyof typeof aliases;
type Columns = Partial<Record<Column, number>>;
const labels = new Map<string, Column>();
for (const column of Object.keys(aliases) as Column[]) {
  for (const label of aliases[column].split(' ')) labels.set(label, column);
}
const fold = (value: string) => value.normalize('NFKC').trim().toLowerCase();
const headerToken = (value: string) => fold(value).replace(/[\s\u3000_\-・()/（）【】［］\[\]:：*＊.。]+/gu, '');
function header(row: string[]): Columns {
  const columns: Columns = {};
  row.forEach((value, i) => {
    const key = labels.get(headerToken(value));
    if (key) columns[key] ??= i;
  });
  return columns;
}

// A record can span physical lines. Only a quote at the beginning of a cell opens a quoted field.
function delimitedRows(text: string, delimiter: string) {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i] ?? '\n';
    if (quoted && char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
    else if (char === '"' && (quoted || !cell)) quoted = !quoted;
    else if (!quoted && (char === delimiter || char === '\n' || char === '\r')) {
      row.push(cell.trim());
      cell = '';
      if (char !== delimiter) {
        if (row.some(Boolean)) rows.push(row);
        row = [];
        if (char === '\r' && text[i + 1] === '\n') i++;
      }
    } else cell += char;
  }
  return rows;
}

const lineChat = /^ *(?:(?:午前|午後|上午|下午|am|pm) *)?\d{1,2}:\d{2}(?::\d{2})?(?: *(?:am|pm))? *\t/iu;
function readTable(raw: string) {
  if (!/[\r\n]/.test(raw) || !/[\t|,]/.test(raw)) return null;
  const text = raw.replace(/^\uFEFF/u, '');
  const lines = text.split(/\r\n?|\n/u).filter(line => line.trim() && !lineChat.test(line.normalize('NFKC')));
  if (lines.length < 2) return null;
  const first = lines.find(line => /[\t|,]/.test(line)) ?? '';
  if (first.includes('\t') || lines.filter(line => line.includes('\t')).length >= 3) {
    const rows = delimitedRows(lines.join('\n'), '\t');
    return { format: 'tsv', rows };
  }
  if (first.includes('|') && (!first.includes(',') || first.indexOf('|') < first.indexOf(','))) {
    const rows: string[][] = [];
    let pipeCount = 0, separator = false;
    for (const line of lines) {
      if (!line.includes('|')) continue;
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
      if (cells.length >= 2 && cells.every(cell => /^:?-{2,}:?$/.test(cell))) { separator = true; continue; }
      if (line.indexOf('|') !== line.lastIndexOf('|')) pipeCount++;
      rows.push(cells);
    }
    return { format: 'pipe', rows, pipeCount, separator };
  }
  if (first.includes(',')) return { format: 'csv', rows: delimitedRows(text, ',') };
  return null;
}

export function isTabularPasteText(raw: string): boolean {
  const table = readTable(raw);
  if (!table || table.rows.length < 2) return false;
  const { rows } = table;
  if (table.format === 'pipe') return (table.pipeCount ?? 0) >= 3 || Boolean(table.separator);
  const columns = header(rows[0]);
  if (table.format === 'tsv') {
    return rows.filter(row => row.length >= 3).length >= 3
      || (Object.keys(columns).length >= 2 && rows.filter(row => row.length >= 2).length >= 2);
  }
  return (columns.booth != null && columns.item != null && rows[1].length >= 2)
    || (rows.length >= 3 && rows.every(row => row.length >= 3 && boothComparisonKey(row[0])));
}

function price(value: string): number | null {
  const text = fold(value).replace(/\s+/g, '');
  if (/^(無料|免费|免費|free)$/.test(text)) return 0;
  if (!/^(?:¥|jpy|yen)?(?:\d+|\d{1,3}(?:,\d{3})+)(?:円|日元|元|jpy|yen)?$/.test(text)) return null;
  const amount = Number(text.replace(/(?:¥|円|日元|元|jpy|yen|,)/gu, ''));
  return Number.isSafeInteger(amount) ? amount : null;
}

const qtyUnit = '(?:[本份套个個枚点部冊册つ張张]|セット|set)';
const qtyRegex = new RegExp(`^(?:×|x)?\\s*(\\d+)\\s*${qtyUnit}?$`, 'u');
const qtyTaggedRegex = new RegExp(`^(?:[×x]\\s*\\d+|\\d+\\s*${qtyUnit})$`, 'u');
function quantity(value: string): number {
  const match = qtyRegex.exec(fold(value));
  return match ? Math.max(1, Math.min(999, Number(match[1]))) : 1;
}

function inferColumns(rows: string[][]): Columns {
  const columns: Columns = { booth: 0, item: 1 };
  const numeric: number[] = [];
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  for (let i = 2; i < width; i++) {
    const values = rows.map(row => row[i]).filter(Boolean);
    if (!values.length) continue;
    if (values.some(value => normalizeBoothInfoUrl(value))) columns.url ??= i;
    else if (values.some(value => qtyTaggedRegex.test(fold(value)))) columns.qty ??= i;
    else if (values.some(value => price(value) !== null && !/^\d+$/.test(fold(value)))) columns.price ??= i;
    else if (values.every(value => fold(value) === '0')) columns.price ??= i;
    else if (values.some(value => /^\d+$/.test(fold(value)))) numeric.push(i);
    else columns.customer ??= i;
  }
  // With two bare numeric columns prefer the larger amounts as prices. A lone small count is a quantity.
  const peak = (i: number) => rows.reduce((max, row) => {
    const num = Number(fold(row[i] ?? ''));
    return Number.isFinite(num) ? Math.max(max, num) : max;
  }, 0);
  numeric.sort((a, b) => peak(b) - peak(a));
  if (columns.price == null && numeric.length && (columns.qty != null || numeric.length > 1 || peak(numeric[0]) >= 100)) {
    columns.price = numeric.shift();
  }
  columns.qty ??= numeric[0];
  return columns;
}

const dayOrdRe = /^(?:第\s*([1-9])\s*[天日]|([1-9])\s*日目|day\s*([1-9])|d([1-9]))(?:\s*[（(][^）)]{1,12}[）)])?$/iu;
function resolveRowDay(rawDay: string, boothOrd: number | null, sortedDays: readonly string[], defaultDay: string | null) {
  const text = rawDay.trim();
  if (!text && boothOrd == null) return { eventDay: defaultDay, groupDay: defaultDay ?? '', note: '' };
  const iso = /^(\d{4})([/-])(\d{1,2})\2(\d{1,2})$/.exec(text);
  if (iso) {
    const y = Number(iso[1]), m = Number(iso[3]), d = Number(iso[4]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      const eventDay = `${iso[1]}-${iso[3].padStart(2, '0')}-${iso[4].padStart(2, '0')}`;
      return { eventDay, groupDay: eventDay, note: '' };
    }
  }
  const m = text ? dayOrdRe.exec(fold(text)) : null;
  const ord = m ? Number(m[1] ?? m[2] ?? m[3] ?? m[4]) : (!text ? boothOrd : null);
  if (ord != null && sortedDays[ord - 1]) return { eventDay: sortedDays[ord - 1], groupDay: sortedDays[ord - 1], note: '' };
  const label = text || `${boothOrd}日目`;
  return { eventDay: null, groupDay: ord != null ? `ord:${ord}` : `raw:${fold(label)}`, note: label };
}

export function parseTabularBulkOrders(raw: string, defaults: {
  teamId: string; eventId: string; eventName?: string | null; eventDays?: readonly string[]; defaultDay?: string | null; overrideCustomerName?: string | null;
}): TabularBulkParseResult {
  const result: TabularBulkParseResult = { recognized: false, proposals: [], skippedRows: 0 };
  const rows = readTable(raw)?.rows;
  if (!rows || rows.length < 2) return result;
  let columns = header(rows[0]);
  if (columns.booth != null && columns.item != null) rows.shift();
  else {
    const data = rows.filter(row => row[1] && boothComparisonKey(row[0]));
    if (data.length < 2) return result;
    columns = inferColumns(data);
  }
  result.recognized = true;
  const sortedDays = defaults.eventDays?.length ? [...new Set(defaults.eventDays.filter(Boolean))].sort() : [];
  const groups = new Map<string, CopilotProposal>();
  for (const row of rows) {
    const get = (column: Column) => row[columns[column] ?? -1] ?? '';
    const { boothCode, hallHint, dayOrdinal, key } = boothParts(get('booth'));
    const itemName = get('item');
    if (!key || !itemName) { result.skippedRows++; continue; }
    const customerName = defaults.overrideCustomerName?.trim() || get('customer') || null;
    const hallName = get('hall') || hallHint;
    const circleName = get('circle') || null;
    const { eventDay, groupDay, note: dayNote } = resolveRowDay(get('day'), dayOrdinal, sortedDays, defaults.defaultDay ?? null);
    const normalizedHall = fold(hallName ?? '').replace(/\s+/gu, '').replace(/东/g, '東');
    const group = JSON.stringify([groupDay, normalizedHall, key, fold(customerName ?? '')]);
    let proposal = groups.get(group);
    if (!proposal || proposal.items.length >= 30) {
      proposal = {
        kind: 'task_batch_proposal', teamId: defaults.teamId, eventId: defaults.eventId, eventName: defaults.eventName ?? null,
        eventDay, hallName, boothCode, boothName: circleName, ...(circleName ? { circleName } : {}),
        boothInfoUrl: null, customerName, priority: 'normal', orderNote: null, items: [],
      };
      result.proposals.push(proposal);
      groups.set(group, proposal);
    }
    if (circleName && !proposal.boothName) proposal.boothName = proposal.circleName = circleName;
    proposal.boothInfoUrl ??= normalizeBoothInfoUrl(get('url'));
    const notes = new Set([...(proposal.orderNote?.split('\n') ?? []), dayNote, get('note')]);
    proposal.orderNote = [...notes].filter(Boolean).join('\n') || null;
    proposal.items.push({ itemName, quantity: quantity(get('qty')), unitPriceMinor: price(get('price')) });
  }
  return result;
}

export function chunkLongChatForBulkAi(text: string, maxChars = 6400): string[] {
  if (!text.trim()) return [];
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new RangeError('INVALID_CHUNK_SIZE');
  const chunks: string[] = [];
  let start = 0;
  while (text.length - start > maxChars) {
    const windowText = text.slice(start, start + maxChars);
    let cut = Math.max(windowText.lastIndexOf('\n'), windowText.lastIndexOf('\r')) + 1;
    if (!cut) {
      for (const boundary of windowText.matchAll(/[。！？.!?\s]/gu)) cut = boundary.index + 1;
      if (!cut) cut = maxChars;
    }
    if (cut > 1 && /[\uD800-\uDBFF]/.test(windowText[cut - 1])) cut--;
    chunks.push(windowText.slice(0, cut));
    start += cut;
  }
  chunks.push(text.slice(start));
  return chunks;
}

export function sliceBulkAiImages(files: readonly File[], batchSize = TASK_BULK_AI_BATCH_SIZE): BulkImageSlice[] {
  if (files.length > TASK_BULK_AI_MAX_IMAGES) throw new RangeError('TOO_MANY_IMAGES');
  if (!files.length) return [];
  const perBatch = Number.isFinite(batchSize) ? Math.max(1, Math.floor(batchSize)) : TASK_BULK_AI_BATCH_SIZE;
  const totalBatches = Math.ceil(files.length / perBatch);
  const size = Math.floor(files.length / totalBatches), extra = files.length % totalBatches;
  return Array.from({ length: totalBatches }, (_, batchIndex) => {
    const imageOffset = batchIndex * size + Math.min(batchIndex, extra);
    const end = imageOffset + size + (batchIndex < extra ? 1 : 0);
    return { batchIndex, totalBatches, imageOffset, files: files.slice(imageOffset, end) };
  });
}

const itemKey = (name: string) => fold(name).replace(/\s+/gu, ' ');
export function findExistingTaskDuplicates(proposal: CopilotProposal, existingTasks: readonly ManagedTask[]): TaskBulkAiDuplicateHit[] {
  const booth = boothComparisonKey(proposal.boothCode ?? '');
  const customer = fold(proposal.customerName ?? '');
  if (!booth || !customer) return [];
  const names = proposal.items.map(item => itemKey(item.itemName)).filter(Boolean);
  const hits = new Map<string, TaskBulkAiDuplicateHit>();
  for (const task of existingTasks) {
    const row = task.row as ManagedTask['row'] & { archived?: boolean; archivedAt?: string | null };
    if (hits.has(row.taskId) || row.archived === true || row.archivedAt || managedTaskStatus(task) === 'cancelled') continue;
    if (proposal.eventDay && row.eventDay && proposal.eventDay !== row.eventDay) continue;
    if (customer !== fold(row.customerName) || booth !== boothComparisonKey(row.boothCode)) continue;
    const other = itemKey(row.itemName);
    if (names.some(name => name === other || (Math.min(name.length, other.length) >= 2 && (name.includes(other) || other.includes(name))))) {
      const { taskId, boothCode, customerName, itemName, quantityRequested } = row;
      hits.set(taskId, { taskId, boothCode, customerName, itemName, quantityRequested });
    }
  }
  return [...hits.values()];
}

export function createTaskBulkAiDraft(proposal: CopilotProposal, options: {
  sourceKind: TaskBulkAiDraft['sourceKind']; existingTasks?: readonly ManagedTask[]; hasSourceImages?: boolean;
}): TaskBulkAiDraft {
  return {
    id: `draft-${operationId()}`, operationId: operationId(), proposal, status: 'pending', error: null,
    attachCatalogImages: Boolean(options.hasSourceImages), sourceKind: options.sourceKind,
    duplicates: findExistingTaskDuplicates(proposal, options.existingTasks ?? []),
  };
}
