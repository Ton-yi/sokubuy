import { isConflictCode } from './conflict-code.ts';
import type { DemandPriority } from '../domain/priority.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandFile, CloudDemandImage } from './cloud-demand-file.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type { CloudDemandImage } from './cloud-demand-file.ts';
export type FieldDemandImage = CloudDemandImage & { path?: string };
export type { DemandPriority, EventPriorityMode } from '../domain/priority.ts';
export type DemandSourceType = 'manual' | 'portal' | 'external_hub';
export type BoothTaskNote = { text: string; images: FieldDemandImage[]; version: string };
export type CloudDemandMatch = {
  eventBoothId: string;
  joinedBoothBId?: string;
  day?: number | null;
  eventDay?: string | null;
  venueName: string;
  hallName: string;
  boothCode: string;
};

export type CloudDemandPreviewRow = Omit<CloudDemandMatch, 'eventBoothId'> & {
  externalRequestId: string;
  boothRef: string;
  customerName: string;
  itemName: string;
  quantityRequested: number;
  unitLabel: string;
  maxUnitPriceMinor: number | null;
  status: 'ready' | 'duplicate' | 'unmatched' | 'ambiguous' | 'conflict';
  conflictReason?: string;
  eventBoothId: string | null;
  candidates: CloudDemandMatch[];
};

export type CloudDemandBoothRewrite = {
  boothCode: string;
  match: CloudDemandMatch;
  syncLocation?: boolean;
};

export type OccupiedHalfConflictInfo =
  | {
      direction: 'joined_to_single';
      importingBoothCode: string;
      occupiedHalves: CloudDemandMatch[];
      uniqueTarget: CloudDemandMatch | null;
    }
  | {
      direction: 'single_to_joined';
      importingBoothCode: string;
      existingJoined: CloudDemandMatch | null;
      collidesInBatch: boolean;
      uniqueTarget: CloudDemandMatch | null;
    };

export type OccupiedHalfAlignmentAction =
  | {
      kind: 'override_half';
      boothRef: string;
      target: CloudDemandMatch;
    }
  | {
      kind: 'rewrite_joined_code';
      boothRef: string;
      boothCode: string;
      target: CloudDemandMatch;
    };

export type OccupiedHalfAlignmentPlan = {
  byExternalRequestId: ReadonlyMap<string, OccupiedHalfConflictInfo>;
  actionsByBoothRef: ReadonlyMap<string, OccupiedHalfAlignmentAction>;
  alignableBoothCount: number;
  hasUnresolvedInLoadedTasks: boolean;
};

export type CloudDemandPreview = {
  batchId: string;
  basedOnRevision: string;
  expiresAt: string;
  canCommit: boolean;
  rows: CloudDemandPreviewRow[];
};

export type CloudDemandCommit = {
  batchId: string;
  added: number;
  duplicates: number;
  revision: string;
};

export type CloudDemandTask = CloudDemandMatch & {
  taskId: string;
  taskVersion?: string;
  requestId: string;
  eventMapId: string;
  sourceSystem?: string;
  sourceType?: DemandSourceType;
  externalOrderId?: string | null;
  externalItemId?: string | null;
  customerRef: string;
  customerName: string;
  itemName: string;
  quantityRequested: number;
  unitLabel: string;
  maxUnitPriceMinor: number | null;
  referenceUnitPriceMinor?: number | null;
  customerDemandId?: string | null;
  joinedBoothIds?: [string, string];
  joinedBoothCodes?: [string, string];
  priority: DemandPriority;
  catalogImages?: FieldDemandImage[];
  productImages?: FieldDemandImage[];
  boothPhoto?: FieldDemandImage | null;
  /** Compatibility with snapshots from before the image roles were split. */
  requestImage?: FieldDemandImage[];
  boothIsMapped?: boolean;
  note: string | null;
  boothCustomerNote: string | null;
  orderNoteCustomerId?: string;
  orderNoteImages?: FieldDemandImage[];
  importedOrderNote?: { customerId: string; customerName: string; text: string; images: FieldDemandImage[] };
  boothTaskNote?: BoothTaskNote | null;
  boothName?: string | null;
  /** Compatibility with old imported catalog images. */
  boothImage?: CloudDemandImage[];
  boothInfoUrl?: string | null;
  boothURL: string | null;
  executionStatus: 'assigned' | 'en_route' | 'queuing' | 'buying' | 'done';
  resultStatus: 'not_recorded' | 'purchased' | 'partial' | 'unavailable' | 'cancelled';
};

export function serializeCloudDemandOverrides(
  overrides: ReadonlyMap<string, CloudDemandMatch>,
): Record<string, string | { eventBoothId: string; joinedBoothBId: string }> {
  return Object.fromEntries(
    [...overrides].map(([ref, { eventBoothId, joinedBoothBId }]) => [
      ref,
      joinedBoothBId ? { eventBoothId, joinedBoothBId } : eventBoothId,
    ]),
  );
}

export function buildOccupiedHalfAlignmentPlan(
  rows: readonly CloudDemandPreviewRow[],
  existingTasks: readonly CloudDemandTask[],
): OccupiedHalfAlignmentPlan {
  const singleByBoothId = new Map<string, CloudDemandTask>();
  const joinedByHalfId = new Map<string, Map<string, CloudDemandTask>>();

  for (const task of existingTasks) {
    if (Array.isArray(task.joinedBoothIds) && task.joinedBoothIds.length === 2) {
      const pairKey = `${task.joinedBoothIds[0]}:${task.joinedBoothIds[1]}`;
      for (const halfId of task.joinedBoothIds) {
        let pairs = joinedByHalfId.get(halfId);
        if (!pairs) {
          pairs = new Map();
          joinedByHalfId.set(halfId, pairs);
        }
        if (!pairs.has(pairKey)) pairs.set(pairKey, task);
      }
      continue;
    }
    if (task.boothIsMapped !== false && !singleByBoothId.has(task.eventBoothId)) {
      singleByBoothId.set(task.eventBoothId, task);
    }
  }

  const boothRefsByHalfId = new Map<string, Set<string>>();
  for (const row of rows) {
    for (const halfId of [row.eventBoothId, row.joinedBoothBId]) {
      if (!halfId) continue;
      let refs = boothRefsByHalfId.get(halfId);
      if (!refs) {
        refs = new Set();
        boothRefsByHalfId.set(halfId, refs);
      }
      refs.add(row.boothRef);
    }
  }

  const byExternalRequestId = new Map<string, OccupiedHalfConflictInfo>();
  const actionsByBoothRef = new Map<string, OccupiedHalfAlignmentAction>();
  let hasUnresolvedInLoadedTasks = false;

  for (const row of rows) {
    if (row.status !== 'conflict' || row.conflictReason !== 'occupied_half') continue;
    const matchedCandidate = row.candidates?.find(
      candidate => candidate.eventBoothId === row.eventBoothId
        && (candidate.joinedBoothBId ?? null) === (row.joinedBoothBId ?? null),
    );
    const importingBoothCode = matchedCandidate?.boothCode || row.boothCode;

    if (row.joinedBoothBId) {
      const occupiedHalves: CloudDemandMatch[] = [];
      const seenIds = new Set<string>();
      for (const halfId of [row.eventBoothId, row.joinedBoothBId]) {
        if (!halfId || seenIds.has(halfId)) continue;
        seenIds.add(halfId);
        const task = singleByBoothId.get(halfId);
        if (!task) continue;
        occupiedHalves.push({
          eventBoothId: task.eventBoothId,
          day: row.day,
          eventDay: task.eventDay ?? row.eventDay,
          venueName: task.venueName || row.venueName,
          hallName: task.hallName || row.hallName,
          boothCode: task.boothCode,
        });
      }
      if (occupiedHalves.length === 0) hasUnresolvedInLoadedTasks = true;
      const uniqueTarget = occupiedHalves.length === 1 ? occupiedHalves[0]! : null;
      byExternalRequestId.set(row.externalRequestId, {
        direction: 'joined_to_single',
        importingBoothCode,
        occupiedHalves,
        uniqueTarget,
      });
      if (uniqueTarget && !actionsByBoothRef.has(row.boothRef)) {
        actionsByBoothRef.set(row.boothRef, {
          kind: 'override_half',
          boothRef: row.boothRef,
          target: uniqueTarget,
        });
      }
    } else {
      const joinedMap = row.eventBoothId ? joinedByHalfId.get(row.eventBoothId) : undefined;
      const joinedMatches = joinedMap ? [...joinedMap.values()] : [];
      if (joinedMatches.length === 1) {
        const task = joinedMatches[0]!;
        const joinedIds = task.joinedBoothIds!;
        const existingJoined: CloudDemandMatch = {
          eventBoothId: joinedIds[0],
          joinedBoothBId: joinedIds[1],
          day: row.day,
          eventDay: task.eventDay ?? row.eventDay,
          venueName: task.venueName || row.venueName,
          hallName: task.hallName || row.hallName,
          boothCode: task.boothCode,
        };
        const collidesInBatch = joinedIds.some(halfId => {
          const refs = boothRefsByHalfId.get(halfId);
          if (!refs) return false;
          for (const ref of refs) {
            if (ref !== row.boothRef) return true;
          }
          return false;
        });
        const validCode = task.boothCode.trim().length > 0 && [...task.boothCode].length <= 80;
        const uniqueTarget = !collidesInBatch && validCode ? existingJoined : null;
        byExternalRequestId.set(row.externalRequestId, {
          direction: 'single_to_joined',
          importingBoothCode,
          existingJoined,
          collidesInBatch,
          uniqueTarget,
        });
        if (uniqueTarget && !actionsByBoothRef.has(row.boothRef)) {
          actionsByBoothRef.set(row.boothRef, {
            kind: 'rewrite_joined_code',
            boothRef: row.boothRef,
            boothCode: uniqueTarget.boothCode,
            target: uniqueTarget,
          });
        }
      } else {
        if (joinedMatches.length === 0) hasUnresolvedInLoadedTasks = true;
        byExternalRequestId.set(row.externalRequestId, {
          direction: 'single_to_joined',
          importingBoothCode,
          existingJoined: null,
          collidesInBatch: false,
          uniqueTarget: null,
        });
      }
    }
  }

  return {
    byExternalRequestId,
    actionsByBoothRef,
    alignableBoothCount: actionsByBoothRef.size,
    hasUnresolvedInLoadedTasks,
  };
}

export function applyOccupiedHalfAlignmentAction(
  action: OccupiedHalfAlignmentAction,
  currentOverrides: ReadonlyMap<string, CloudDemandMatch>,
  currentRewrites: ReadonlyMap<string, CloudDemandBoothRewrite>,
): { overrides: Map<string, CloudDemandMatch>; rewrites: Map<string, CloudDemandBoothRewrite> } {
  const overrides = new Map(currentOverrides);
  const rewrites = new Map(currentRewrites);
  if (action.kind === 'override_half') {
    overrides.set(action.boothRef, action.target);
    rewrites.delete(action.boothRef);
  } else {
    const syncLocation = overrides.has(action.boothRef) || Boolean(rewrites.get(action.boothRef)?.syncLocation);
    overrides.delete(action.boothRef);
    rewrites.set(action.boothRef, {
      boothCode: action.boothCode,
      match: action.target,
      syncLocation,
    });
  }
  return { overrides, rewrites };
}

function isBoothRefDivergedFromAction(
  action: OccupiedHalfAlignmentAction,
  reviewedOverrides: ReadonlyMap<string, CloudDemandMatch>,
  reviewedRewrites: ReadonlyMap<string, CloudDemandBoothRewrite>,
  currentOverrides: ReadonlyMap<string, CloudDemandMatch>,
  currentRewrites: ReadonlyMap<string, CloudDemandBoothRewrite>,
): boolean {
  const ref = action.boothRef;
  const currentOverride = currentOverrides.get(ref);
  const currentRewrite = currentRewrites.get(ref);
  if (currentOverride === reviewedOverrides.get(ref) && currentRewrite === reviewedRewrites.get(ref)) {
    return false;
  }
  if (action.kind === 'override_half') {
    return currentOverride?.eventBoothId !== action.target.eventBoothId
      || Boolean(currentOverride?.joinedBoothBId)
      || currentRewrite !== undefined;
  }
  return currentRewrite?.boothCode !== action.boothCode || currentOverride !== undefined;
}

export function filterPendingOccupiedHalfPlan(
  plan: OccupiedHalfAlignmentPlan,
  reviewedOverrides: ReadonlyMap<string, CloudDemandMatch>,
  reviewedRewrites: ReadonlyMap<string, CloudDemandBoothRewrite>,
  currentOverrides: ReadonlyMap<string, CloudDemandMatch>,
  currentRewrites: ReadonlyMap<string, CloudDemandBoothRewrite>,
): OccupiedHalfAlignmentPlan {
  const actionsByBoothRef = new Map<string, OccupiedHalfAlignmentAction>();
  for (const [ref, action] of plan.actionsByBoothRef) {
    if (!isBoothRefDivergedFromAction(action, reviewedOverrides, reviewedRewrites, currentOverrides, currentRewrites)) {
      actionsByBoothRef.set(ref, action);
    }
  }
  return {
    ...plan,
    actionsByBoothRef,
    alignableBoothCount: actionsByBoothRef.size,
  };
}

export function applyAllOccupiedHalfAlignments(
  plan: OccupiedHalfAlignmentPlan,
  currentOverrides: ReadonlyMap<string, CloudDemandMatch>,
  currentRewrites: ReadonlyMap<string, CloudDemandBoothRewrite>,
): { overrides: Map<string, CloudDemandMatch>; rewrites: Map<string, CloudDemandBoothRewrite> } {
  let overrides = new Map(currentOverrides);
  let rewrites = new Map(currentRewrites);
  for (const action of plan.actionsByBoothRef.values()) {
    const next = applyOccupiedHalfAlignmentAction(action, overrides, rewrites);
    overrides = next.overrides;
    rewrites = next.rewrites;
  }
  return { overrides, rewrites };
}

export function buildCloudDemandPreviewDocument(
  document: CloudDemandFile,
  options?: {
    legacyDayNumber?: number;
    rewrites?: ReadonlyMap<string, CloudDemandBoothRewrite>;
    preservedBoothRefs?: ReadonlySet<string>;
  },
): CloudDemandFile {
  const legacyDayNumber = options?.legacyDayNumber;
  const rewrites = options?.rewrites;
  const hasRewrites = Boolean(rewrites && rewrites.size > 0);
  const needsLegacy = legacyDayNumber !== undefined
    && document.booths.some(booth => booth.day === undefined && booth.eventDay === undefined);
  if (!needsLegacy && !hasRewrites) return document;

  const referencedBoothRefs = hasRewrites ? new Set<string>([
    ...document.requests.map(request => request.boothRef),
    ...document.boothCustomerNotes.map(note => note.boothRef),
    ...(options?.preservedBoothRefs ?? []),
  ]) : null;
  const sourceBooths = referencedBoothRefs
    ? document.booths.filter(booth => referencedBoothRefs.has(booth.boothRef))
    : document.booths;

  return {
    ...document,
    booths: sourceBooths.map(booth => {
      const fillDay = legacyDayNumber !== undefined && booth.day === undefined && booth.eventDay === undefined;
      const rewrite = rewrites?.get(booth.boothRef);
      if (!fillDay && !rewrite) return booth;
      return {
        ...booth,
        ...(fillDay ? { day: legacyDayNumber } : {}),
        ...(rewrite ? {
          boothCode: rewrite.boothCode,
          // Keep the selected source half in the preview snapshot for exact replay.
          alignedFromBoothCode: booth.boothCode,
          ...(rewrite.syncLocation && rewrite.match.venueName ? { venueName: rewrite.match.venueName } : {}),
          ...(rewrite.syncLocation && rewrite.match.hallName ? { hallName: rewrite.match.hallName } : {}),
        } : {}),
      };
    }),
  };
}

export async function previewCloudDemand(
  client: SupabaseClient, teamId: string, eventId: string, document: CloudDemandFile,
  overrides: Record<string, string | { eventBoothId: string; joinedBoothBId: string }>, signal: AbortSignal,
): Promise<CloudDemandPreview> {
  const { data, error } = await client.rpc('preview_demand_import', {
    p_team_id: teamId, p_event_id: eventId, p_document: document, p_overrides: overrides,
  }).abortSignal(signal);
  if (error?.code === '42501') throw new Error('当前账号不能在这场活动导入需求。');
  if (error?.code === '22023') {
    if (error.message === 'Each booth in a multi-day activity requires a day number.') {
      throw new Error('多日活动的每个摊位都需要填写日序 day，或者明确选择旧清单的导入日。');
    }
    if (error.message === 'The booth day number does not match an activity day.') {
      throw new Error('清单中的日序超出活动的举办天数。请核对 day 字段和活动日期。');
    }
    throw new Error('云端校验未通过。请核对清单内容和手动选择的摊位。');
  }
  if (error || typeof data?.batchId !== 'string' || !Array.isArray(data.rows)) {
    throw new Error('暂时无法生成云端预览。请稍后重试。');
  }
  return data as CloudDemandPreview;
}

export async function commitCloudDemand(
  client: SupabaseClient, teamId: string, eventId: string, batchId: string, signal: AbortSignal,
): Promise<CloudDemandCommit> {
  const { data, error } = await client.rpc('commit_demand_import', {
    p_team_id: teamId, p_event_id: eventId, p_batch_id: batchId,
  }).abortSignal(signal);
  if (error?.code === '42501') throw new Error('当前账号不能确认这场活动的导入。');
  if (error?.code === '23P01') throw new Error('合摊任务与独立半摊任务重叠，请核对摊位后重新导入。');
  if (error && (isConflictCode(error.code) || ['22023', '23505'].includes(error.code))) {
    throw new Error('预览已过期或活动资料有变化，请重新预览并核对结果。');
  }
  if (error || data?.batchId !== batchId || !Number.isSafeInteger(data.added) || !Number.isSafeInteger(data.duplicates)) {
    throw new Error('暂时无法确认导入结果。可重试确认同一次导入，或刷新共享待办核对。');
  }
  return data as CloudDemandCommit;
}

export async function loadCloudDemandTasks(
  client: SupabaseClient, teamId: string, eventId: string, signal: AbortSignal, expectedUserId?: string,
): Promise<CloudDemandTask[]> {
  const tasks: CloudDemandTask[] = [];
  let after: string | null = null;
  while (true) {
    const bearer = expectedUserId ? await mapRequestBearer(client, expectedUserId, signal) : undefined;
    const request = client.rpc('list_demand_tasks', {
      p_team_id: teamId, p_event_id: eventId, p_after: after,
    }).abortSignal(signal);
    if (bearer) request.setHeader('Authorization', bearer);
    const result = await request;
    if (expectedUserId) await mapRequestBearer(client, expectedUserId, signal);
    if (result.error?.code === '42501') throw new Error('当前账号不能读取这场活动的共享待办。');
    if (result.error || !Array.isArray(result.data)) throw new Error('暂时无法读取共享待办，请刷新重试。');
    const rows = result.data as CloudDemandTask[];
    if (!rows.length) return tasks;
    const next = rows[rows.length - 1]?.taskId;
    if (typeof next !== 'string' || (after && next <= after)) throw new Error('共享待办读取不完整，请刷新重试。');
    tasks.push(...rows);
    if (rows.length < 100) return tasks;
    after = next;
  }
}
