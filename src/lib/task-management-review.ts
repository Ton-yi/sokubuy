export type TaskManagementReviewItem = { taskId: string; version: string };

export type TaskManagementReview = {
  confirmations: Readonly<Record<string, string>>;
  paused?: boolean;
};

export function taskManagementReviewKey(teamId: string, eventId: string, userId: string): string {
  return `stallrun-task-management-review.v1:${JSON.stringify([teamId, eventId, userId])}`;
}

export function startTaskManagementReview(): TaskManagementReview {
  return { confirmations: {} };
}

export function toggleTaskManagementReview(review: TaskManagementReview | null): TaskManagementReview {
  if (!review) return startTaskManagementReview();
  return { ...review, paused: !review.paused };
}

export function readTaskManagementReview(storage: Pick<Storage, 'getItem'> | null, key: string): TaskManagementReview | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as { confirmations?: unknown; paused?: unknown } | null;
    const confirmations = value?.confirmations;
    if (!confirmations || typeof confirmations !== 'object' || Array.isArray(confirmations)) return null;
    const entries = Object.entries(confirmations);
    if (entries.some(([taskId, version]) => !taskId || typeof version !== 'string' || !version)) return null;
    return { confirmations: Object.fromEntries(entries), ...(value?.paused === true && { paused: true }) };
  } catch {
    return null;
  }
}

export function writeTaskManagementReview(storage: Pick<Storage, 'setItem'> | null, key: string, review: TaskManagementReview): boolean {
  try {
    if (!storage) return false;
    storage.setItem(key, JSON.stringify(review));
    return true;
  } catch {
    return false;
  }
}

export function isTaskManagementConfirmed(review: TaskManagementReview | null, { taskId, version }: TaskManagementReviewItem): boolean {
  return review !== null && Object.hasOwn(review.confirmations, taskId) && review.confirmations[taskId] === version;
}

export function setTaskManagementConfirmation(
  review: TaskManagementReview,
  items: readonly TaskManagementReviewItem[],
  checked: boolean,
): TaskManagementReview {
  const confirmations = new Map(Object.entries(review.confirmations));
  for (const { taskId, version } of items) {
    if (checked) confirmations.set(taskId, version);
    else confirmations.delete(taskId);
  }
  return { ...review, confirmations: Object.fromEntries(confirmations) };
}
