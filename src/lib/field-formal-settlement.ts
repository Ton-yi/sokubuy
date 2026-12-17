import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ledgerMoney, type CorrectionResult, type ReconciliationLine } from './field-reconciliation.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type FormalSettlementScope = { client: SupabaseClient; userId: string; teamId: string; eventId: string };
export type FormalVersionSummary = {
  id: string;
  version: number;
  day: string | null;
  kind: 'freeze' | 'correction' | 'transfer';
  createdAt: string;
  createdByName: string;
  reason: string | null;
  previousId: string | null;
  plannedMinor: string | null;
  actualMinor: string;
  correctionMinor: string | null;
};

export type FormalAdjustment = {
  taskId: string;
  previousActualMinor: string;
  nextActualMinor: string;
  deltaMinor: string;
  kind: 'correction' | 'transfer_out' | 'transfer_in';
  previousBoothCode?: string | null;
  nextBoothCode?: string | null;
  sourceDay?: string | null;
  targetDay?: string | null;
  transferId?: string;
};

export type FormalVersion = FormalVersionSummary & {
  eventName: string;
  lines: ReconciliationLine[];
  adjustments: FormalAdjustment[];
};

export type FormalProposal = {
  id: string;
  day: string | null;
  taskId: string;
  baseVersionId: string;
  kind: 'correction' | 'transfer';
  reason: string;
  createdAt: string;
  createdByName: string;
  quantity: number;
  unitPriceMinor: number | null;
  resultStatus: ReconciliationLine['resultStatus'];
  previousActualMinor: string;
  nextActualMinor: string;
  deltaMinor: string;
  previousBoothCode?: string | null;
  nextBoothCode?: string | null;
  targetDay?: string | null;
  status: 'pending' | 'stale';
};

export type FormalDay = {
  day: string | null;
  dayNumber: number | null;
  latestVersion: FormalVersionSummary | null;
  blockers: { unrecorded: number; unpriced: number; unconfirmed: number };
};

export type FormalReport = {
  eventName: string;
  revision: string;
  canManage: boolean;
  legacyFinalized: boolean;
  days: FormalDay[];
  version: FormalVersion | null;
  versions: FormalVersionSummary[];
  proposals: FormalProposal[];
};

type ProposalFields = { day: string | null; taskId: string; baseVersionId: string; reason: string };
export type FormalCommand =
  | { type: 'freeze'; day: string | null; expectedRevision: string }
  | (ProposalFields & { type: 'propose'; resultStatus?: CorrectionResult; quantity: number; unitPriceMinor: number | null; cancelled: boolean; boothCode?: string })
  | (ProposalFields & { type: 'propose_transfer'; targetDay: string; boothCode?: string })
  | { type: 'approve' | 'reject'; proposalId: string };

export type FormalReceipt = { revision: string; versionId?: string; proposalId?: string };

export class FormalSettlementError extends Error {
  readonly reload: boolean;

  constructor(message: string, reload: boolean) {
    super(message);
    this.reload = reload;
  }
}

const revisionPattern = /^\d+$/u;
const minorPattern = /^-?\d+$/u;
const isMinor = (value: unknown) => value === null || (typeof value === 'string' && minorPattern.test(value));

function isSummary(value: unknown): value is FormalVersionSummary {
  if (!value || typeof value !== 'object') return false;
  const summary = value as FormalVersionSummary;
  return typeof summary.id === 'string' && Number.isInteger(summary.version) && summary.version > 0 &&
    typeof summary.createdAt === 'string' && typeof summary.actualMinor === 'string' && isMinor(summary.actualMinor) &&
    isMinor(summary.plannedMinor) && isMinor(summary.correctionMinor);
}

export async function loadFormalSettlement(
  { client, userId, teamId, eventId }: FormalSettlementScope,
  day: string | null, versionId: string | null, signal: AbortSignal,
): Promise<FormalReport> {
  const bearer = await mapRequestBearer(client, userId, signal);
  const { data, error } = await client.rpc('field_formal_settlement_report', {
    p_team_id: teamId, p_event_id: eventId, p_event_day: day, p_version_id: versionId,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, userId, signal);
  signal.throwIfAborted();
  if (error?.code === '42501') throw new FormalSettlementError('当前账号不能查看这份正式账目。', true);
  if (error || !data || typeof data.eventName !== 'string' || !revisionPattern.test(data.revision) ||
    typeof data.canManage !== 'boolean' || typeof data.legacyFinalized !== 'boolean' || !Array.isArray(data.days) || !Array.isArray(data.versions) ||
    !data.versions.every(isSummary) || !Array.isArray(data.proposals) ||
    !data.days.every((item: FormalDay) => item && item.blockers && (item.latestVersion === null || isSummary(item.latestVersion))) ||
    (data.version !== null && (!isSummary(data.version) || !Array.isArray(data.version.lines) || !Array.isArray(data.version.adjustments)))) {
    throw new Error('正式结算暂时无法读取。');
  }
  return data as FormalReport;
}

export async function submitFormalSettlement(
  { client, userId, teamId, eventId }: FormalSettlementScope,
  command: FormalCommand, operationId: string, signal: AbortSignal,
): Promise<FormalReceipt> {
  const bearer = await mapRequestBearer(client, userId, signal);
  const { data, error } = await client.rpc('field_formal_settlement_command', {
    p_team_id: teamId, p_event_id: eventId, p_operation_id: operationId, p_command: command,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, userId, signal);
  signal.throwIfAborted();
  if (error?.code === '42501') throw new FormalSettlementError('当前账号无权操作这份正式账目。', true);
  if (isConflictCode(error?.code)) throw new FormalSettlementError('账目刚刚更新，请重新核对后提交。', true);
  if (error?.code === '23514') throw new FormalSettlementError('账目当前不符合结算条件，请检查待处理项目。', true);
  if (error?.code === '23505') throw new FormalSettlementError('已有待处理的申请，请先核对申请列表。', true);
  if (error?.code === '22023' || error?.code === '22P02' || error?.code === '22003') {
    throw new FormalSettlementError('请核对更正内容、金额或目标日期。', false);
  }
  if (error || !data || typeof data.revision !== 'string' || !revisionPattern.test(data.revision)) {
    throw new Error('操作结果暂时无法确认。可重试同一次提交。');
  }
  return data as FormalReceipt;
}

export const formalVersionLabels: Record<FormalVersionSummary['kind'], string> = {
  freeze: '首次结算', correction: '账目更正', transfer: '跨日移账',
};
export function formalDayLabel(day: string | null, dayNumber?: number | null) {
  if (!day) return '未指定活动日';
  return dayNumber ? `第 ${dayNumber} 天 · ${day}` : day;
}

const tokyo = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short', hour12: false,
});
export const formalTime = (value: string) => tokyo.format(new Date(value));
export const signedFormalMoney = (value: string) => BigInt(value) > 0n ? `+${ledgerMoney(value)}` : ledgerMoney(value);
