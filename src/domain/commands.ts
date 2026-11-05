import { assertDomain, canonicalPayload, DomainError, frozenCopy, integer, nonempty, timestamp } from './common.ts';
import { createPurchaseRecord, latestRecords, validateJpy } from './purchases.ts';
import type { Actor, Command, CommandResult, ExportEnvelope, PurchaseTask, SettlementSnapshot, WorkbenchState } from './types.ts';

function taskById(state: WorkbenchState, taskId: string): PurchaseTask {
  const task = state.tasks.find(item => item.id === taskId);
  assertDomain(task, 'TASK_NOT_FOUND', '找不到指定任务。'); return task;
}
function canWork(task: PurchaseTask, actor: Actor): void {
  assertDomain(actor.role === 'leader' || task.assignedTo === actor.id, 'FORBIDDEN', '只能操作自己领取的任务。');
}
function leaderOnly(actor: Actor): void { assertDomain(actor.role === 'leader', 'FORBIDDEN', '只有领队可以创建或确认结算。'); }
function latestRecordIds(state: WorkbenchState): string[] { return latestRecords(state.records).map(record => record.id).sort(); }
function ensureNotFinalized(state: WorkbenchState, requestId: string): void {
  assertDomain(!state.settlements.some(snapshot => snapshot.status === 'finalized' && snapshot.lines.some(line => line.requestId === requestId)), 'SETTLEMENT_FROZEN', '该需求已经最终结算，不能覆盖记录。');
}
/** Pure single-process command simulation. Real online authority, membership, and transactions belong on the server. */
export function applyCommand(state: WorkbenchState, command: Command, actor: Actor): CommandResult {
  nonempty(actor.id, '操作人 ID'); nonempty(command.opId, '操作 ID');
  assertDomain(actor.eventId === state.eventId && (actor.role === 'leader' || actor.role === 'runner'), 'FORBIDDEN', '当前成员没有本活动的操作权限。');
  integer(command.expectedVersion, '预期版本');
  const fingerprint = canonicalPayload({ command, actor });
  const existing = state.operations.find(item => item.opId === command.opId);
  if (existing) {
    assertDomain(existing.fingerprint === fingerprint, 'OP_ID_REUSED', '同一个操作 ID 不能用于不同内容或操作人。');
    return { state, duplicate: true };
  }
  assertDomain(command.expectedVersion === state.revision, 'VERSION_CONFLICT', '数据版本已变化，请刷新后重新确认操作。');
  const revision = integer(state.revision + 1, '状态版本');
  let next: WorkbenchState = state;
  if (command.type === 'claim_task') {
    const task = taskById(state, command.taskId);
    assertDomain(command.online === true, 'ONLINE_REQUIRED', '领取任务需要在线确认，离线时不能新领取任务。');
    assertDomain(task.executionStatus !== 'done', 'TASK_COMPLETED', '已结束的任务不能领取。');
    assertDomain(task.assignedTo === null || task.assignedTo === actor.id, 'ALREADY_CLAIMED', '任务已经由其他成员领取。');
    next = { ...state, tasks: state.tasks.map(item => item.id === task.id ? { ...item, assignedTo: actor.id } : item) };
  } else if (command.type === 'set_task_status') {
    const task = taskById(state, command.taskId); canWork(task, actor);
    assertDomain(['assigned', 'en_route', 'queuing', 'buying'].includes(command.status), 'INVALID_TASK_STATUS', '执行状态无效；结束状态由购买记录产生。');
    assertDomain(task.executionStatus !== 'done', 'TASK_COMPLETED', '已结束任务只能通过购买记录进行有历史的更正。');
    next = { ...state, tasks: state.tasks.map(item => item.id === task.id ? { ...item, executionStatus: command.status } : item) };
  } else if (command.type === 'record_purchase') {
    const task = taskById(state, command.taskId); canWork(task, actor); ensureNotFinalized(state, task.requestId);
    assertDomain(!state.records.some(item => item.id === command.recordId), 'DUPLICATE_RECORD', '购买记录 ID 已存在。');
    const request = state.requests.find(item => item.id === task.requestId);
    assertDomain(request && request.eventId === state.eventId && request.eventMapId === state.map.id && request.hallId === state.map.hallId, 'REQUEST_SCOPE_MISMATCH', '购买需求不属于当前活动地图。');
    const record = createPurchaseRecord(request, { id: command.recordId, taskId: task.id, quantity: command.quantity, unitPriceJpy: command.unitPriceJpy, result: command.result, reason: command.reason, note: command.note, recordedBy: actor.id, recordedAt: command.occurredAt, revision });
    next = { ...state, records: [...state.records, record], tasks: state.tasks.map(item => item.id === task.id ? { ...item, assignedTo: item.assignedTo ?? actor.id, executionStatus: 'done', resultStatus: record.result, exceptionFlags: record.exceptionFlags } : item) };
  } else if (command.type === 'create_settlement') {
    leaderOnly(actor); nonempty(command.settlementId, '结算 ID'); timestamp(command.occurredAt);
    assertDomain(!state.settlements.some(item => item.status === 'finalized'), 'SETTLEMENT_FROZEN', '本活动已有最终结算；更正须走未来独立调整流程。');
    assertDomain(!state.settlements.some(item => item.id === command.settlementId), 'DUPLICATE_SETTLEMENT', '结算 ID 已存在。');
    const records = latestRecords(state.records);
    assertDomain(records.length > 0, 'EMPTY_SETTLEMENT', '尚无购买记录可供结算。');
    const lines = records.map(record => {
      const request = state.requests.find(item => item.id === record.requestId);
      assertDomain(request, 'REQUEST_NOT_FOUND', '结算所需的原始需求不存在。');
      return { requestId: request.id, recordId: record.id, request: frozenCopy(request), record: frozenCopy(record) };
    });
    const totalJpy = lines.reduce<number | null>((sum, line) => sum === null || line.record.totalJpy === null ? null : validateJpy(sum + line.record.totalJpy), 0);
    const snapshot: SettlementSnapshot = { id: command.settlementId, status: 'draft', eventId: state.eventId, createdBy: actor.id, createdAt: command.occurredAt, finalizedBy: null, finalizedAt: null, lines, totalJpy };
    next = { ...state, settlements: [...state.settlements, snapshot] };
  } else if (command.type === 'finalize_settlement') {
    leaderOnly(actor); timestamp(command.occurredAt);
    const snapshot = state.settlements.find(item => item.id === command.settlementId);
    assertDomain(snapshot, 'SETTLEMENT_NOT_FOUND', '找不到指定结算草稿。');
    assertDomain(snapshot.status === 'draft', 'SETTLEMENT_FROZEN', '结算已最终确认，不能再次修改。');
    assertDomain(!state.settlements.some(item => item.status === 'finalized'), 'SETTLEMENT_FROZEN', '本活动已有最终结算；更正须走未来独立调整流程。');
    assertDomain(state.tasks.every(task => task.resultStatus !== 'not_recorded') && snapshot.lines.length === state.requests.length, 'INCOMPLETE_SETTLEMENT', '仍有需求没有购买结果，不能最终结算。');
    assertDomain(canonicalPayload(snapshot.lines.map(line => line.recordId).sort()) === canonicalPayload(latestRecordIds(state)), 'STALE_SETTLEMENT', '购买记录已更新，请创建新结算快照后确认。');
    assertDomain(snapshot.totalJpy !== null && snapshot.lines.every(line => line.record.totalJpy !== null), 'UNPRICED_SETTLEMENT', '仍有购买记录待补单价，可以保存草稿，补齐后再确认结算。');
    next = { ...state, settlements: state.settlements.map(item => item.id === snapshot.id ? { ...item, status: 'finalized', finalizedBy: actor.id, finalizedAt: command.occurredAt } : item) };
  } else {
    throw new DomainError('UNKNOWN_COMMAND', '不支持的操作类型。');
  }
  return { state: frozenCopy({ ...next, revision, operations: [...state.operations, { opId: command.opId, fingerprint, revision, actorId: actor.id }] }), duplicate: false };
}
/** A documented local export boundary, not a promise of compatibility with an unknown external system. */
export function createExportEnvelope(state: WorkbenchState, exportedAt: string): ExportEnvelope {
  timestamp(exportedAt);
  return frozenCopy({ schema_version: 1, kind: 'stallrun.foundation', exported_at: exportedAt, source: 'local-demo', event_id: state.eventId, revision: state.revision, payload: { event_map: state.map, requests: state.requests, tasks: state.tasks, purchase_records: state.records, settlement_snapshots: state.settlements } });
}
