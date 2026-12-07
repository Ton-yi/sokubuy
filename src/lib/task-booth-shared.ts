import { normalizeBoothInfoUrl } from './booth-info-url.ts';

export type BoothUrlDraftEvaluation = {
  value: string | null;
  valid: boolean;
  changed: boolean;
  error: string | null;
};

export const BOOTH_URL_INVALID_MESSAGE = '请输入有效的 http:// 或 https:// 链接（不支持含凭据或脚本协议）。';

/**
 * Evaluates a free-typed booth info URL string against the booth's stored URL.
 * Empty input cleanly clears the URL; valid http(s) input normalizes immediately;
 * non-empty invalid input preserves the raw text in the input while blocking save.
 */
export function evaluateBoothUrlDraft(
  rawInput: string,
  originalUrl: string | null | undefined,
): BoothUrlDraftEvaluation {
  const baseline = normalizeBoothInfoUrl(originalUrl);
  const trimmed = rawInput.replace(/^[ \u3000]+|[ \u3000]+$/g, '');
  if (!trimmed) {
    return {
      value: null,
      valid: true,
      changed: baseline !== null,
      error: null,
    };
  }
  const normalized = normalizeBoothInfoUrl(trimmed);
  if (!normalized) {
    return {
      value: null,
      valid: false,
      changed: trimmed !== (baseline ?? ''),
      error: BOOTH_URL_INVALID_MESSAGE,
    };
  }
  return {
    value: normalized,
    valid: true,
    changed: normalized !== baseline,
    error: null,
  };
}

export type CatalogMicroThumbsSummary = {
  visibleCount: number;
  overflowCount: number;
  totalCount: number;
};

export function summarizeCatalogMicroThumbs(
  totalCount: number,
  maxVisible = 3,
): CatalogMicroThumbsSummary {
  const total = Math.max(0, Math.floor(totalCount));
  const cap = Math.max(0, Math.floor(maxVisible));
  const visibleCount = Math.min(total, cap);
  return {
    visibleCount,
    overflowCount: Math.max(0, total - visibleCount),
    totalCount: total,
  };
}

export type DemandGroupSiblingCandidate = {
  row: {
    taskId: string;
    customerDemandId?: string | null;
  };
};

/**
 * Returns sibling tasks at the same booth sharing the same `customerDemandId`.
 * SQL `task_booth_edit` enforces that customer and priority stay identical across
 * all active tasks in a booth demand group.
 */
export function selectDemandGroupSiblings<T extends DemandGroupSiblingCandidate>(
  task: T,
  boothTasks: readonly T[],
): T[] {
  const demandId = task.row.customerDemandId;
  if (!demandId) return [];
  return boothTasks.filter(
    sibling => sibling.row.customerDemandId === demandId && sibling.row.taskId !== task.row.taskId,
  );
}

export type ManagedTaskBoothKeyInput = {
  joinedBoothIds?: readonly [string, string];
  eventBoothId: string;
  locationChanged: boolean;
  matchedJoinedIds?: readonly [string, string];
  matchedBoothId?: string;
};

/**
 * Resolves a stable cache key for `ManagedTaskEditor`'s per-booth shared drafts
 * (URL, note, catalog images). For mapped joined booths, uses `leftId/rightId`
 * both before and after `catalog` finishes loading so in-progress drafts never drop.
 */
export function resolveManagedTaskBoothKey(input: ManagedTaskBoothKeyInput): string {
  if (input.matchedJoinedIds) return `${input.matchedJoinedIds[0]}/${input.matchedJoinedIds[1]}`;
  if (input.matchedBoothId) return input.matchedBoothId;
  if (input.locationChanged) return '';
  return input.joinedBoothIds
    ? `${input.joinedBoothIds[0]}/${input.joinedBoothIds[1]}`
    : input.eventBoothId;
}

export type ManagedTaskSavePlanInput = {
  rowIsMapped: boolean;
  locationChanged: boolean;
  nameChanged: boolean;
  targetBoothMapped: boolean;
  unmatchedDateOnly: boolean;
  productFieldsChanged: boolean;
  orderChanged: boolean;
  customerChanged: boolean;
  rowOrderNoteCustomerId?: string;
  boothInfoUrlChanged: boolean;
  boothNoteChanged: boolean;
  catalogImagesChanged: boolean;
};

export type ManagedTaskSavePlan = {
  runPreMoveBoothStep: boolean;
  includeBoothMetaInPreMove: boolean;
  includeOrderInPreMove: boolean;
  includeProductInPreMove: boolean;
  runReloadBeforeLocation: boolean;
  runLocationStep: boolean;
  includeBoothInfoUrlInLocation: boolean;
  runPostMoveBoothStep: boolean;
  includeOrderInPostMove: boolean;
  includeBoothInfoUrlInPostMove: boolean;
  useAnchorForAppended: boolean;
};

/**
 * Plans the minimal ordered RPC steps for `ManagedTaskEditor` across same-booth edits,
 * cross-booth relocations, unmapped-to-mapped transitions, and inline appended products.
 */
export function resolveManagedTaskSavePlan(input: ManagedTaskSavePlanInput): ManagedTaskSavePlan {
  const boothMetaChanged = input.boothInfoUrlChanged || input.boothNoteChanged || input.catalogImagesChanged;
  const move = input.locationChanged || input.nameChanged;

  const includeBoothMetaInPreMove = !input.locationChanged && input.rowIsMapped && boothMetaChanged;
  const includeOrderInPreMove = input.rowIsMapped && input.orderChanged;
  const runPreMoveBoothStep = includeBoothMetaInPreMove || includeOrderInPreMove;
  const includeProductInPreMove = runPreMoveBoothStep
    && input.productFieldsChanged
    && (includeOrderInPreMove || !input.nameChanged);

  const runReloadBeforeLocation = runPreMoveBoothStep && move;
  const runLocationStep = move || (input.productFieldsChanged && !includeProductInPreMove);
  const includeBoothInfoUrlInLocation = input.locationChanged
    && input.boothInfoUrlChanged
    && input.targetBoothMapped
    && !input.unmatchedDateOnly;

  const includeOrderInPostMove = input.locationChanged && !input.rowIsMapped && input.targetBoothMapped && input.orderChanged;
  const includeBoothInfoUrlInPostMove = input.locationChanged
    && input.targetBoothMapped
    && input.boothInfoUrlChanged
    && !includeBoothInfoUrlInLocation;
  const runPostMoveBoothStep = input.locationChanged
    && input.targetBoothMapped
    && (input.boothNoteChanged || input.catalogImagesChanged || includeOrderInPostMove || includeBoothInfoUrlInPostMove);

  const useAnchorForAppended = !input.customerChanged && Boolean(input.rowOrderNoteCustomerId);

  return {
    runPreMoveBoothStep,
    includeBoothMetaInPreMove,
    includeOrderInPreMove,
    includeProductInPreMove,
    runReloadBeforeLocation,
    runLocationStep,
    includeBoothInfoUrlInLocation,
    runPostMoveBoothStep,
    includeOrderInPostMove,
    includeBoothInfoUrlInPostMove,
    useAnchorForAppended,
  };
}
