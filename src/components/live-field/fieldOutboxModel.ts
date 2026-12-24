import { version as appVersion } from '../../../package.json';
import type { CloudDemandTask } from '../../lib/cloud-demand.ts';
import type { FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import type { FieldTaskState } from '../../lib/field-operations.ts';
import type { BoothCompletionAttempt, BoothPurchaseAttempt } from '../../lib/field-booth-outbox.ts';
import type { PurchaseAttempt } from '../../lib/field-purchase-recovery.ts';
import type { ProductEditEntry } from '../../lib/field-booth-product-outbox.ts';
import {
  buildFieldEmergencyBackupPayload,
  exportFieldEmergencyBackup,
  summarizeFieldOutboxStatus,
  type EmergencyBackupExportResult,
} from '../../lib/field-outbox-backup.ts';
import type { FieldSettingsOutboxItem, FieldSettingsOutboxProps } from '../FieldSettingsPrimitives.tsx';

export type FieldOutboxModelInput = {
  teamId: string;
  eventId: string;
  eventName?: string | null;
  eventDay?: string | null;
  rows: readonly CloudDemandTask[];
  states: ReadonlyMap<string, FieldTaskState>;
  boothsById: ReadonlyMap<string, FieldBoothTodo>;
  boothPurchases: readonly BoothPurchaseAttempt[];
  boothCompletions: readonly BoothCompletionAttempt[];
  legacyPurchases: readonly PurchaseAttempt[];
  productEdits: readonly ProductEditEntry[];
  onRetryAll: () => void;
};

export function buildFieldSettingsOutboxModel(input: FieldOutboxModelInput): FieldSettingsOutboxProps {
  const summary = summarizeFieldOutboxStatus({
    boothPurchases: input.boothPurchases,
    boothCompletions: input.boothCompletions,
    legacyPurchases: input.legacyPurchases,
    productEdits: input.productEdits,
  });

  const rowsById = new Map(input.rows.map(row => [row.taskId, row]));
  const items: FieldSettingsOutboxItem[] = [];

  for (const entry of input.boothPurchases) {
    items.push({
      id: `bp:${entry.id}`,
      kind: 'purchase',
      boothCode: entry.rows[0]?.boothCode ?? '—',
      detail: entry.rejected ?? entry.error ?? entry.draft?.note ?? undefined,
      rejected: Boolean(entry.rejected),
    });
  }
  for (const entry of input.boothCompletions) {
    if (entry.acknowledged && !entry.rejected) continue;
    items.push({
      id: `bc:${entry.id}`,
      kind: 'completion',
      boothCode: entry.rows[0]?.boothCode ?? '—',
      detail: entry.rejected ?? entry.error ?? undefined,
      rejected: Boolean(entry.rejected),
    });
  }
  for (const attempt of input.legacyPurchases) {
    const row = rowsById.get(attempt.command.taskId);
    items.push({
      id: `lp:${attempt.id}`,
      kind: 'purchase',
      boothCode: row?.boothCode ?? '—',
      detail: attempt.error ?? row?.itemName ?? undefined,
      rejected: attempt.status === 'rejected',
    });
  }
  for (const entry of input.productEdits) {
    const group = input.boothsById.get(entry.groupId);
    const anchor = rowsById.get(entry.anchorTaskId);
    items.push({
      id: `pe:${entry.operationId}`,
      kind: 'edit',
      boothCode: group?.task.boothCode ?? anchor?.boothCode ?? '—',
      detail: entry.rejected ?? undefined,
      rejected: Boolean(entry.rejected),
    });
  }

  let recordedCount = 0;
  for (const row of input.rows) {
    if (input.states.get(row.taskId)?.purchase) recordedCount++;
  }

  async function onExportBackup(): Promise<EmergencyBackupExportResult> {
    const payload = buildFieldEmergencyBackupPayload({
      teamId: input.teamId,
      eventId: input.eventId,
      eventName: input.eventName,
      eventDay: input.eventDay,
      appVersion,
      rows: input.rows,
      states: input.states,
      boothsById: input.boothsById,
      boothPurchases: input.boothPurchases,
      boothCompletions: input.boothCompletions,
      legacyPurchases: input.legacyPurchases,
      productEdits: input.productEdits,
    });
    return exportFieldEmergencyBackup(payload);
  }

  return {
    summary,
    recordedCount,
    items,
    onRetryAll: input.onRetryAll,
    onExportBackup,
  };
}
