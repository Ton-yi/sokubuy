import { matchBoothLabel } from './booths.ts';
import { assertDomain, canonicalPayload, DomainError, frozenCopy, integer, nonempty, timestamp } from './common.ts';
import { createPurchaseRequest } from './purchases.ts';
import type { DemoImportSourceRow, PurchaseTask, WorkbenchState } from './types.ts';

export const DEMO_IMPORT_FORMAT = 'stallrun.demo-import.v1';
export const DEMO_IMPORT_MAX_BYTES = 512 * 1024;
export const DEMO_IMPORT_MAX_ROWS = 200;

export interface DemoImportPreviewRow {
  index: number;
  ref: string;
  itemName: string;
  rawBoothCode: string;
  normalizedBoothCode: string | null;
  quantityRequested: number | null;
  maxUnitPriceJpy: number | null;
  status: 'ready' | 'unchanged' | 'invalid' | 'unmatched' | 'conflict';
  message: string;
}

export interface DemoImportPreview {
  rows: DemoImportPreviewRow[];
  readyCount: number;
  canCommit: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkFields(object: Record<string, unknown>, allowed: readonly string[]) {
  const unknown = Object.keys(object).find(key => !allowed.includes(key));
  assertDomain(unknown === undefined, 'INVALID_IMPORT', `无法识别字段「${unknown}」，请检查 JSON 格式。`);
}

function readDocument(state: WorkbenchState, input: string): unknown[] {
  assertDomain(typeof input === 'string' && input.length <= DEMO_IMPORT_MAX_BYTES &&
    new TextEncoder().encode(input).length <= DEMO_IMPORT_MAX_BYTES, 'INVALID_IMPORT', '每份 JSON 最大为 512 KiB。');
  let document: unknown;
  try {
    document = JSON.parse(input.replace(/^\uFEFF/, ''));
  } catch {
    throw new DomainError('INVALID_IMPORT', '无法读取 JSON，请检查引号、逗号和括号。');
  }
  assertDomain(isObject(document), 'INVALID_IMPORT', '文件必须包含 format、eventMapId、hallId 和 rows。');
  checkFields(document, ['format', 'eventMapId', 'hallId', 'rows']);
  assertDomain(document.format === DEMO_IMPORT_FORMAT, 'INVALID_IMPORT', `请使用 ${DEMO_IMPORT_FORMAT} 格式。`);
  assertDomain(state.map.eventId === state.eventId && document.eventMapId === state.map.id && document.hallId === state.map.hallId,
    'MAP_SCOPE_MISMATCH', '活动地图或展厅与当前演练不符，请核对 eventMapId 和 hallId。');
  assertDomain(Array.isArray(document.rows) && document.rows.length >= 1 && document.rows.length <= DEMO_IMPORT_MAX_ROWS,
    'INVALID_IMPORT', `rows 必须包含 1 至 ${DEMO_IMPORT_MAX_ROWS} 条需求。`);
  return document.rows;
}

function validateRow(value: unknown): asserts value is DemoImportSourceRow {
  assertDomain(isObject(value), 'INVALID_IMPORT', '每条需求必须是一个 JSON 对象。');
  checkFields(value, ['ref', 'boothCode', 'itemName', 'quantityRequested', 'maxUnitPriceJpy', 'note']);
  assertDomain(typeof value.ref === 'string' && value.ref.length > 0 && value.ref.length <= 120 &&
    value.ref.trim() === value.ref && !/[\u0000-\u001f\u007f]/u.test(value.ref),
    'INVALID_IMPORT', 'ref 须为 1 至 120 字的唯一编号，不能包含控制字符或首尾空白。');
  assertDomain(typeof value.boothCode === 'string', 'INVALID_IMPORT', 'boothCode 须为摊位号文本。');
  nonempty(value.boothCode, '摊位号');
  assertDomain(typeof value.itemName === 'string', 'INVALID_IMPORT', 'itemName 须为商品名文本。');
  nonempty(value.itemName, '商品名');
  assertDomain(typeof value.quantityRequested === 'number', 'INVALID_IMPORT', 'quantityRequested 须为正整数。');
  integer(value.quantityRequested, '需求数量', 1);
  assertDomain(value.maxUnitPriceJpy === null || typeof value.maxUnitPriceJpy === 'number', 'INVALID_IMPORT', '请填写整数单件预算，预算未定请填 null。');
  if (value.maxUnitPriceJpy !== null) integer(value.maxUnitPriceJpy, '单件预算');
  assertDomain(value.note === undefined || (typeof value.note === 'string' && value.note.length <= 2000), 'INVALID_IMPORT', '备注须为文字，最多 2000 字。');
}

function inspectImport(state: WorkbenchState, input: string) {
  const inputRows = readDocument(state, input);
  const counts = new Map<string, number>();
  for (const raw of inputRows) {
    if (isObject(raw) && typeof raw.ref === 'string') counts.set(raw.ref, (counts.get(raw.ref) ?? 0) + 1);
  }
  const imported = new Map(state.requests.filter(r => r.importSource).map(request => [request.importSource!.ref, request]));
  const occupiedRequests = new Set(state.requests.map(request => request.id));
  const occupiedTasks = new Set(state.tasks.map(task => task.id));
  const pending: { source: DemoImportSourceRow; boothCode: string }[] = [];
  const rows = inputRows.map((raw, index): DemoImportPreviewRow => {
    const value = isObject(raw) ? raw : {};
    const row: DemoImportPreviewRow = {
      index, ref: typeof value.ref === 'string' ? value.ref : '',
      itemName: typeof value.itemName === 'string' ? value.itemName : '',
      rawBoothCode: typeof value.boothCode === 'string' ? value.boothCode : '',
      quantityRequested: typeof value.quantityRequested === 'number' ? value.quantityRequested : null,
      maxUnitPriceJpy: typeof value.maxUnitPriceJpy === 'number' ? value.maxUnitPriceJpy : null,
      normalizedBoothCode: null, status: 'invalid', message: '',
    };
    try {
      validateRow(raw);
    } catch (error) {
      if (error instanceof DomainError) return { ...row, message: error.message };
      throw error;
    }
    if (counts.get(raw.ref)! > 1) return { ...row, status: 'conflict', message: '同一份清单内的 ref 重复，请逐条核对。' };
    const previous = imported.get(raw.ref);
    if (previous) {
      if (previous.eventId === state.eventId && previous.eventMapId === state.map.id && previous.hallId === state.map.hallId &&
        canonicalPayload(previous.importSource) === canonicalPayload(raw)) {
        return { ...row, normalizedBoothCode: previous.boothCode, status: 'unchanged', message: '相同来源和内容已导入，将跳过。' };
      }
      return { ...row, status: 'conflict', message: '该 ref 已关联其他内容，原始需求已保留。' };
    }
    if (occupiedRequests.has(requestId(raw.ref)) || occupiedTasks.has(taskId(raw.ref))) {
      return { ...row, status: 'conflict', message: '该编号与现有需求或任务冲突。' };
    }
    const unit = matchBoothLabel(state.map, raw.boothCode);
    if (!unit) return { ...row, status: 'unmatched', message: '当前地图没有匹配的摊位，请核对展厅、编号及 a／b 后缀。' };
    pending.push({ source: raw, boothCode: unit.code });
    return { ...row, normalizedBoothCode: unit.code, status: 'ready', message: '将新增一条需求和一项待领取任务。' };
  });
  const blocked = rows.some(row => row.status !== 'ready' && row.status !== 'unchanged');
  const frozen = state.settlements.some(s => s.status === 'finalized');
  return { preview: { rows, readyCount: pending.length, canCommit: pending.length > 0 && !blocked && !frozen }, pending, blocked, frozen };
}

function requestId(ref: string) { return `demo-import-request:${ref}`; }
function taskId(ref: string) { return `demo-import-task:${ref}`; }

export function previewDemoImport(state: WorkbenchState, input: string): DemoImportPreview {
  return inspectImport(state, input).preview;
}

/** Revalidates the exact previewed text against the state read by the caller's write transaction. */
export function commitDemoImport(state: WorkbenchState, input: string, expectedRevision: number, createdAt: string): WorkbenchState {
  integer(expectedRevision, '预览修订');
  assertDomain(expectedRevision === state.revision, 'VERSION_CONFLICT', '演练数据已变化，请重新预览后再确认。');
  timestamp(createdAt);
  const { pending, blocked, frozen } = inspectImport(state, input);
  assertDomain(!frozen, 'SETTLEMENT_FROZEN', '本活动已最终结算，不能再导入需求。');
  assertDomain(!blocked, 'IMPORT_BLOCKED', '清单仍有问题，请修正后重新预览。整批需求尚未写入。');
  if (pending.length === 0) return state;
  const revision = integer(state.revision + 1, '状态版本');
  const requests = pending.map(({ source, boothCode }) => createPurchaseRequest({
    id: requestId(source.ref), eventId: state.eventId, eventMapId: state.map.id, hallId: state.map.hallId,
    boothCode, itemName: source.itemName, quantityRequested: source.quantityRequested,
    maxUnitPriceJpy: source.maxUnitPriceJpy, note: source.note ?? '', createdAt, importSource: source,
  }));
  const tasks: PurchaseTask[] = pending.map(({ source }) => ({
    id: taskId(source.ref), requestId: requestId(source.ref), assignedTo: null, executionStatus: 'assigned', resultStatus: 'not_recorded', exceptionFlags: [],
  }));
  return frozenCopy({ ...state, revision, requests: [...state.requests, ...requests], tasks: [...state.tasks, ...tasks] });
}
