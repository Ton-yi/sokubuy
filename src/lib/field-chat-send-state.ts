/**
 * Optimistic send bookkeeping shared by the field chat and task comments.
 *
 * An entry stands in for a message the server has not confirmed yet. The
 * server row reuses the operation id, so a confirmed id removes the entry no
 * matter whether the original request succeeded, timed out, or failed after
 * the write was applied.
 */
export type OptimisticSendStatus = 'sending' | 'failed';

export type OptimisticSendEntry = {
  operationId: string;
  roomOrTaskKey: string;
  body: string;
  createdAt: string;
  imageCount: number;
  status: OptimisticSendStatus;
  errorMessage?: string;
};

export type CreateOptimisticSendInput = {
  operationId: string;
  roomOrTaskKey: string;
  body: string;
  createdAt: string;
  imageCount?: number;
};

export function createOptimisticSendEntry(input: CreateOptimisticSendInput): OptimisticSendEntry {
  return {
    operationId: input.operationId,
    roomOrTaskKey: input.roomOrTaskKey,
    body: input.body,
    createdAt: input.createdAt,
    imageCount: input.imageCount ?? 0,
    status: 'sending',
    errorMessage: undefined,
  };
}

export function markOptimisticSendFailed(
  entries: readonly OptimisticSendEntry[], operationId: string, errorMessage: string,
): OptimisticSendEntry[] {
  return entries.map((entry): OptimisticSendEntry => entry.operationId === operationId
    ? { ...entry, status: 'failed', errorMessage }
    : entry);
}

export function markOptimisticSendRetrying(entries: readonly OptimisticSendEntry[], operationId: string): OptimisticSendEntry[] {
  return entries.map((entry): OptimisticSendEntry => entry.operationId === operationId
    ? { ...entry, status: 'sending', errorMessage: undefined }
    : entry);
}

export function reconcileOptimisticSendEntries(
  entries: readonly OptimisticSendEntry[], confirmedIds: ReadonlySet<string>,
): OptimisticSendEntry[] {
  return entries.filter(entry => !confirmedIds.has(entry.operationId));
}
