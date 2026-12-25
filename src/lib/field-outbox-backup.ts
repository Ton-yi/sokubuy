import type { CloudDemandTask } from './cloud-demand.ts';
import type { FieldBoothTodo } from './field-booth-todos.ts';
import type { FieldTaskState } from './field-operations.ts';
import type { BoothCompletionAttempt, BoothPurchaseAttempt } from './field-booth-outbox.ts';
import type { PurchaseAttempt } from './field-purchase-recovery.ts';
import type { ProductEditEntry } from './field-booth-product-outbox.ts';

export type FieldOutboxStatusSummary = {
  pendingBoothPurchases: number;
  pendingBoothCompletions: number;
  pendingLegacyPurchases: number;
  pendingProductEdits: number;
  pendingCount: number;
  rejectedCount: number;
  totalAttentionCount: number;
};

export type EmergencyBackupBoothPurchase = {
  operationId: string;
  groupId: string;
  boothCode: string;
  boothName: string | null;
  hallName: string | null;
  eventDay: string | null;
  status: 'pending' | 'rejected';
  error: string | null;
  outcome: string;
  amountMinor: number | null;
  amountSource: string | null;
  note: string;
  products: Array<{
    key: string;
    quantity: number;
    actualUnitPriceMinor: number | null;
  }>;
  tasks: Array<{
    taskId: string;
    itemName: string;
    unitLabel: string;
    customerName: string | null;
    quantityRequested: number;
  }>;
};

export type EmergencyBackupBoothCompletion = {
  operationId: string;
  groupId: string;
  boothCode: string;
  boothName: string | null;
  hallName: string | null;
  eventDay: string | null;
  completed: boolean;
  recordPurchase: boolean;
  status: 'pending' | 'rejected';
  error: string | null;
  taskCount: number;
};

export type EmergencyBackupLegacyPurchase = {
  operationId: string;
  taskId: string;
  boothCode: string | null;
  itemName: string | null;
  customerName: string | null;
  eventDay: string | null;
  status: 'pending' | 'rejected';
  error: string | null;
  quantity: number;
  unitPriceMinor: number | null;
  resultStatus: string;
  note: string;
  createdAt: string;
};

export type EmergencyBackupProductEdit = {
  operationId: string;
  groupId: string;
  boothCode: string | null;
  productKey: string;
  field: 'price' | 'quantity';
  value: number | null;
  status: 'pending' | 'rejected';
  error: string | null;
  createdAt: string;
};

export type EmergencyBackupRecordedPurchase = {
  taskId: string;
  boothCode: string;
  boothName: string | null;
  hallName: string | null;
  eventDay: string | null;
  itemName: string;
  unitLabel: string;
  customerName: string | null;
  quantityRequested: number;
  actualQuantity: number;
  unitPriceMinor: number | null;
  amountMinor: number | null;
  resultStatus: string;
  note: string;
  recordedAt: string;
};

export type FieldEmergencyBackupV1 = {
  format: 'stallrun.field-emergency-backup.v1';
  exportedAt: string;
  appVersion: string;
  event: {
    teamId: string;
    eventId: string;
    eventName: string | null;
    eventDay: string | null;
  };
  summary: {
    unsyncedTotal: number;
    pendingBoothPurchases: number;
    pendingBoothCompletions: number;
    pendingLegacyPurchases: number;
    pendingProductEdits: number;
    rejectedTotal: number;
    recordedPurchases: number;
  };
  unsynced: {
    boothPurchases: EmergencyBackupBoothPurchase[];
    boothCompletions: EmergencyBackupBoothCompletion[];
    legacyPurchases: EmergencyBackupLegacyPurchase[];
    productEdits: EmergencyBackupProductEdit[];
  };
  recordedPurchases: EmergencyBackupRecordedPurchase[];
};

const SECRET_PATTERNS: readonly RegExp[] = [
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /(?:access_token|refresh_token|apikey|authorization)\s*[:=]\s*[^\s,;]+/gi,
];

function sanitizeText(value: string | null | undefined): string {
  if (typeof value !== 'string') return '';
  let out = value;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

function sanitizeOptionalText(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return sanitizeText(value);
}

function isUnsyncedCompletion(entry: BoothCompletionAttempt): boolean {
  return !entry.acknowledged || Boolean(entry.rejected);
}

export function summarizeFieldOutboxStatus(input: {
  boothPurchases: readonly BoothPurchaseAttempt[];
  boothCompletions: readonly BoothCompletionAttempt[];
  legacyPurchases: readonly PurchaseAttempt[];
  productEdits: readonly ProductEditEntry[];
}): FieldOutboxStatusSummary {
  const activeCompletions = input.boothCompletions.filter(isUnsyncedCompletion);
  const pendingBoothPurchases = input.boothPurchases.filter(e => !e.rejected).length;
  const pendingBoothCompletions = activeCompletions.filter(e => !e.rejected).length;
  const pendingLegacyPurchases = input.legacyPurchases.filter(e => e.status === 'pending').length;
  const pendingProductEdits = input.productEdits.filter(e => !e.rejected).length;

  const rejectedCount =
    input.boothPurchases.filter(e => Boolean(e.rejected)).length
    + activeCompletions.filter(e => Boolean(e.rejected)).length
    + input.legacyPurchases.filter(e => e.status === 'rejected').length
    + input.productEdits.filter(e => Boolean(e.rejected)).length;

  const pendingCount = pendingBoothPurchases + pendingBoothCompletions + pendingLegacyPurchases + pendingProductEdits;
  return {
    pendingBoothPurchases,
    pendingBoothCompletions,
    pendingLegacyPurchases,
    pendingProductEdits,
    pendingCount,
    rejectedCount,
    totalAttentionCount: pendingCount + rejectedCount,
  };
}

/** Grace period (ms) before a healthy online outbox entry surfaces a quiet indicator on the Settings icon. */
export const FIELD_SETTINGS_BADGE_DELAY_MS = 12_000;

export type FieldSettingsOutboxIndicator = {
  /** 'hidden' during fast healthy online sync; 'subtle' once overdue/offline/errored; 'rejected' on server conflicts. */
  mode: 'hidden' | 'subtle' | 'rejected';
  totalAttentionCount: number;
  rejectedCount: number;
  /** Remaining ms before the oldest healthy online pending write crosses the overdue threshold, or null. */
  nextCheckInMs: number | null;
  /** Stable wall-clock ms timestamp when the oldest healthy online pending write becomes overdue, or null. */
  overdueAtMs: number | null;
};

/**
 * Derives whether the topbar Settings icon should stay completely quiet, show a subtle overdue/offline dot,
 * or surface a compact conflict indicator. Keeps fast normal online check-offs completely silent.
 */
export function deriveFieldSettingsOutboxIndicator(input: {
  boothPurchases: readonly BoothPurchaseAttempt[];
  boothCompletions: readonly BoothCompletionAttempt[];
  legacyPurchases: readonly PurchaseAttempt[];
  productEdits: readonly ProductEditEntry[];
  online: boolean;
  now?: number;
  delayMs?: number;
}): FieldSettingsOutboxIndicator {
  const summary = summarizeFieldOutboxStatus(input);
  if (summary.totalAttentionCount === 0) {
    return { mode: 'hidden', totalAttentionCount: 0, rejectedCount: 0, nextCheckInMs: null, overdueAtMs: null };
  }
  if (summary.rejectedCount > 0) {
    return {
      mode: 'rejected',
      totalAttentionCount: summary.totalAttentionCount,
      rejectedCount: summary.rejectedCount,
      nextCheckInMs: null,
      overdueAtMs: null,
    };
  }

  const activeCompletions = input.boothCompletions.filter(isUnsyncedCompletion);
  const pendingBoothPurchases = input.boothPurchases.filter(e => !e.rejected);
  const pendingCompletions = activeCompletions.filter(e => !e.rejected);
  const pendingLegacy = input.legacyPurchases.filter(e => e.status === 'pending');
  const pendingEdits = input.productEdits.filter(e => !e.rejected);

  const hasError =
    pendingBoothPurchases.some(e => Boolean(e.error))
    || pendingCompletions.some(e => Boolean(e.error))
    || pendingLegacy.some(e => Boolean(e.error));

  if (!input.online || hasError) {
    return {
      mode: 'subtle',
      totalAttentionCount: summary.totalAttentionCount,
      rejectedCount: 0,
      nextCheckInMs: null,
      overdueAtMs: null,
    };
  }

  const now = input.now ?? Date.now();
  const delayMs = input.delayMs ?? FIELD_SETTINGS_BADGE_DELAY_MS;
  const normalizeTs = (value?: number) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);
  let earliestQueuedAt = Number.POSITIVE_INFINITY;
  for (const entry of pendingBoothPurchases) earliestQueuedAt = Math.min(earliestQueuedAt, normalizeTs(entry.queuedAt));
  for (const entry of pendingCompletions) earliestQueuedAt = Math.min(earliestQueuedAt, normalizeTs(entry.queuedAt));
  for (const entry of pendingLegacy) earliestQueuedAt = Math.min(earliestQueuedAt, normalizeTs(entry.createdAt));
  for (const entry of pendingEdits) earliestQueuedAt = Math.min(earliestQueuedAt, normalizeTs(entry.created));

  const overdueAtMs = earliestQueuedAt + delayMs;
  const elapsed = now - earliestQueuedAt;
  if (elapsed >= delayMs || earliestQueuedAt > now + delayMs) {
    return {
      mode: 'subtle',
      totalAttentionCount: summary.totalAttentionCount,
      rejectedCount: 0,
      nextCheckInMs: null,
      overdueAtMs: null,
    };
  }
  return {
    mode: 'hidden',
    totalAttentionCount: summary.totalAttentionCount,
    rejectedCount: 0,
    nextCheckInMs: Math.max(50, overdueAtMs - now),
    overdueAtMs,
  };
}

export function buildFieldEmergencyBackupPayload(input: {
  teamId: string;
  eventId: string;
  eventName?: string | null;
  eventDay?: string | null;
  appVersion?: string;
  exportedAt?: string;
  rows: readonly CloudDemandTask[];
  states: ReadonlyMap<string, FieldTaskState>;
  boothsById?: ReadonlyMap<string, FieldBoothTodo>;
  boothPurchases: readonly BoothPurchaseAttempt[];
  boothCompletions: readonly BoothCompletionAttempt[];
  legacyPurchases: readonly PurchaseAttempt[];
  productEdits: readonly ProductEditEntry[];
}): FieldEmergencyBackupV1 {
  const rowsById = new Map(input.rows.map(row => [row.taskId, row]));
  const activeCompletions = input.boothCompletions.filter(isUnsyncedCompletion);

  const boothPurchases: EmergencyBackupBoothPurchase[] = input.boothPurchases.map(entry => {
    const firstRow = entry.rows[0];
    const rawProducts = Array.isArray(entry.draft?.products) ? entry.draft.products : [];
    return {
      operationId: entry.id,
      groupId: entry.groupId,
      boothCode: sanitizeText(firstRow?.boothCode ?? ''),
      boothName: sanitizeOptionalText(firstRow?.boothName),
      hallName: sanitizeOptionalText(firstRow?.hallName),
      eventDay: firstRow?.eventDay ?? null,
      status: entry.rejected ? 'rejected' : 'pending',
      error: sanitizeOptionalText(entry.rejected ?? entry.error),
      outcome: entry.draft?.outcome ?? 'purchased',
      amountMinor: typeof entry.draft?.amountMinor === 'number' ? entry.draft.amountMinor : null,
      amountSource: entry.draft?.amountSource ?? null,
      note: sanitizeText(entry.draft?.note ?? ''),
      products: rawProducts.map(item => ({
        key: sanitizeText(item.key),
        quantity: Number.isFinite(item.quantity) ? item.quantity : 0,
        actualUnitPriceMinor: typeof item.actualUnitPriceMinor === 'number' ? item.actualUnitPriceMinor : null,
      })),
      tasks: entry.rows.map(row => ({
        taskId: row.taskId,
        itemName: sanitizeText(row.itemName),
        unitLabel: sanitizeText(row.unitLabel),
        customerName: sanitizeOptionalText(row.customerName),
        quantityRequested: row.quantityRequested,
      })),
    };
  });

  const boothCompletions: EmergencyBackupBoothCompletion[] = activeCompletions.map(entry => {
    const firstRow = entry.rows[0];
    return {
      operationId: entry.id,
      groupId: entry.groupId,
      boothCode: sanitizeText(firstRow?.boothCode ?? ''),
      boothName: sanitizeOptionalText(firstRow?.boothName),
      hallName: sanitizeOptionalText(firstRow?.hallName),
      eventDay: firstRow?.eventDay ?? null,
      completed: Boolean(entry.completed),
      recordPurchase: Boolean(entry.recordPurchase),
      status: entry.rejected ? 'rejected' : 'pending',
      error: sanitizeOptionalText(entry.rejected ?? entry.error),
      taskCount: entry.rows.length,
    };
  });

  const legacyPurchases: EmergencyBackupLegacyPurchase[] = input.legacyPurchases.map(attempt => {
    const row = rowsById.get(attempt.command.taskId);
    return {
      operationId: attempt.id,
      taskId: attempt.command.taskId,
      boothCode: sanitizeOptionalText(row?.boothCode),
      itemName: sanitizeOptionalText(row?.itemName),
      customerName: sanitizeOptionalText(row?.customerName),
      eventDay: row?.eventDay ?? null,
      status: attempt.status,
      error: sanitizeOptionalText(attempt.error),
      quantity: attempt.command.quantity,
      unitPriceMinor: attempt.command.unitPriceMinor,
      resultStatus: attempt.command.resultStatus,
      note: sanitizeText(attempt.command.note),
      createdAt: new Date(attempt.createdAt).toISOString(),
    };
  });

  const productEdits: EmergencyBackupProductEdit[] = input.productEdits.map(entry => {
    const group = input.boothsById?.get(entry.groupId);
    const anchor = rowsById.get(entry.anchorTaskId);
    return {
      operationId: entry.operationId,
      groupId: entry.groupId,
      boothCode: sanitizeOptionalText(group?.task.boothCode ?? anchor?.boothCode),
      productKey: sanitizeText(entry.key),
      field: entry.field,
      value: entry.value,
      status: entry.rejected ? 'rejected' : 'pending',
      error: sanitizeOptionalText(entry.rejected),
      createdAt: new Date(entry.created).toISOString(),
    };
  });

  const recordedPurchases: EmergencyBackupRecordedPurchase[] = [];
  for (const row of input.rows) {
    const purchase = input.states.get(row.taskId)?.purchase;
    if (!purchase) continue;
    recordedPurchases.push({
      taskId: row.taskId,
      boothCode: sanitizeText(row.boothCode),
      boothName: sanitizeOptionalText(row.boothName),
      hallName: sanitizeOptionalText(row.hallName),
      eventDay: row.eventDay ?? null,
      itemName: sanitizeText(row.itemName),
      unitLabel: sanitizeText(row.unitLabel),
      customerName: sanitizeOptionalText(row.customerName),
      quantityRequested: row.quantityRequested,
      actualQuantity: purchase.quantity,
      unitPriceMinor: purchase.unitPriceMinor,
      amountMinor: purchase.amountMinor,
      resultStatus: purchase.resultStatus,
      note: sanitizeText(purchase.note),
      recordedAt: purchase.recordedAt,
    });
  }
  recordedPurchases.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));

  const counts = summarizeFieldOutboxStatus({
    boothPurchases: input.boothPurchases,
    boothCompletions: input.boothCompletions,
    legacyPurchases: input.legacyPurchases,
    productEdits: input.productEdits,
  });

  return {
    format: 'stallrun.field-emergency-backup.v1',
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    appVersion: input.appVersion ?? '0.7.1',
    event: {
      teamId: input.teamId,
      eventId: input.eventId,
      eventName: sanitizeOptionalText(input.eventName),
      eventDay: input.eventDay ?? null,
    },
    summary: {
      unsyncedTotal: counts.totalAttentionCount,
      pendingBoothPurchases: boothPurchases.length,
      pendingBoothCompletions: boothCompletions.length,
      pendingLegacyPurchases: legacyPurchases.length,
      pendingProductEdits: productEdits.length,
      rejectedTotal: counts.rejectedCount,
      recordedPurchases: recordedPurchases.length,
    },
    unsynced: {
      boothPurchases,
      boothCompletions,
      legacyPurchases,
      productEdits,
    },
    recordedPurchases,
  };
}

function formatBackupTimestamp(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const pick = (type: string) => parts.find(p => p.type === type)?.value ?? '00';
  return `${pick('year')}${pick('month')}${pick('day')}-${pick('hour')}${pick('minute')}${pick('second')}`;
}

export type EmergencyBackupExportResult =
  | { ok: true; method: 'share' | 'download'; filename: string; bytes: number }
  | { ok: false; cancelled?: boolean; error?: string };

export async function exportFieldEmergencyBackup(
  payload: FieldEmergencyBackupV1,
  options?: { preferShare?: boolean },
): Promise<EmergencyBackupExportResult> {
  const filename = `stallrun-field-backup-${formatBackupTimestamp()}.json`;
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const bytes = blob.size;

  const preferShare = options?.preferShare ?? (typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches);

  if (preferShare && typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File === 'function') {
    const file = new File([blob], filename, { type: 'application/json' });
    const canShareFiles = typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
    if (canShareFiles) {
      try {
        await navigator.share({
          files: [file],
          title: filename,
        });
        return { ok: true, method: 'share', filename, bytes };
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') {
          return { ok: false, cancelled: true };
        }
        // Fall through to standard file download if Web Share fails.
      }
    }
  }

  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return { ok: false, error: '当前环境不支持文件导出。' };
  }
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return { ok: true, method: 'download', filename, bytes };
  } catch (cause) {
    URL.revokeObjectURL(url);
    return { ok: false, error: cause instanceof Error ? cause.message : '导出备份失败。' };
  }
}
