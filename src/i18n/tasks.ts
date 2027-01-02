import { createScopedTranslator, useLocale, type SupportedLocale } from './index.ts';
import type { DesktopLedgerStatus, DesktopPurchaseStatusFilter, DesktopQueueKind } from '../lib/desktop-reconciliation.ts';
import type { ExcelFileNameSegmentKey } from '../lib/excel/types.ts';
import type { TaskActivityKind } from '../lib/field-task-activity-log.ts';
import type { ProductQuickPresetApplyMode } from '../lib/team-product-quick-presets.ts';
import type { CheckpointTaskSnapshot } from '../lib/task-manual-checkpoints.ts';
import { tasksSharedZh } from './tasks-shared-zh.ts';
import { tasksSharedJa } from './tasks-shared-ja.ts';
import { tasksSharedEn } from './tasks-shared-en.ts';
import { tasksManageZh } from './tasks-manage-zh.ts';
import { tasksManageJa } from './tasks-manage-ja.ts';
import { tasksManageEn } from './tasks-manage-en.ts';
import { tasksManageViewsZh } from './tasks-manage-views-zh.ts';
import { tasksManageViewsJa } from './tasks-manage-views-ja.ts';
import { tasksManageViewsEn } from './tasks-manage-views-en.ts';
import { tasksEntryZh } from './tasks-entry-zh.ts';
import { tasksEntryJa } from './tasks-entry-ja.ts';
import { tasksEntryEn } from './tasks-entry-en.ts';
import { tasksBoothZh } from './tasks-booth-zh.ts';
import { tasksBoothJa } from './tasks-booth-ja.ts';
import { tasksBoothEn } from './tasks-booth-en.ts';
import { tasksAiZh } from './tasks-ai-zh.ts';
import { tasksAiJa } from './tasks-ai-ja.ts';
import { tasksAiEn } from './tasks-ai-en.ts';
import { tasksReconcileZh } from './tasks-reconcile-zh.ts';
import { tasksReconcileJa } from './tasks-reconcile-ja.ts';
import { tasksReconcileEn } from './tasks-reconcile-en.ts';
import { tasksSettlementZh } from './tasks-settlement-zh.ts';
import { tasksSettlementJa } from './tasks-settlement-ja.ts';
import { tasksSettlementEn } from './tasks-settlement-en.ts';
import { tasksImportZh } from './tasks-import-zh.ts';
import { tasksImportJa } from './tasks-import-ja.ts';
import { tasksImportEn } from './tasks-import-en.ts';
import { tasksPortalAdminZh } from './tasks-portal-admin-zh.ts';
import { tasksPortalAdminJa } from './tasks-portal-admin-ja.ts';
import { tasksPortalAdminEn } from './tasks-portal-admin-en.ts';
import { tasksPortalRulesZh } from './tasks-portal-rules-zh.ts';
import { tasksPortalRulesJa } from './tasks-portal-rules-ja.ts';
import { tasksPortalRulesEn } from './tasks-portal-rules-en.ts';
import { tasksPortalDialogsZh } from './tasks-portal-dialogs-zh.ts';
import { tasksPortalDialogsJa } from './tasks-portal-dialogs-ja.ts';
import { tasksPortalDialogsEn } from './tasks-portal-dialogs-en.ts';
import { tasksPortalV080Zh } from './tasks-portal-v080-zh.ts';
import { tasksPortalV080Ja } from './tasks-portal-v080-ja.ts';
import { tasksPortalV080En } from './tasks-portal-v080-en.ts';
import { tasksV081Zh } from './tasks-v081-zh.ts';
import { tasksV081Ja } from './tasks-v081-ja.ts';
import { tasksV081En } from './tasks-v081-en.ts';
import { tasksV081F3Zh } from './tasks-v081-f3-zh.ts';
import { tasksV081F3Ja } from './tasks-v081-f3-ja.ts';
import { tasksV081F3En } from './tasks-v081-f3-en.ts';
import { tasksV082Zh } from './tasks-v082-zh.ts';
import { tasksV082Ja } from './tasks-v082-ja.ts';
import { tasksV082En } from './tasks-v082-en.ts';
import { tasksCatalogFinderZh } from './tasks-catalog-finder-zh.ts';
import { tasksCatalogFinderJa } from './tasks-catalog-finder-ja.ts';
import { tasksCatalogFinderEn } from './tasks-catalog-finder-en.ts';
import { tasksBulkAiZh } from './tasks-bulk-ai-zh.ts';
import { tasksBulkAiJa } from './tasks-bulk-ai-ja.ts';
import { tasksBulkAiEn } from './tasks-bulk-ai-en.ts';

export const tasksZh = {
  ...tasksSharedZh,
  ...tasksManageZh,
  ...tasksManageViewsZh,
  ...tasksEntryZh,
  ...tasksBoothZh,
  ...tasksAiZh,
  ...tasksReconcileZh,
  ...tasksSettlementZh,
  ...tasksImportZh,
  ...tasksPortalAdminZh,
  ...tasksPortalRulesZh,
  ...tasksPortalDialogsZh,
  ...tasksPortalV080Zh,
  ...tasksV081Zh,
  ...tasksV081F3Zh,
  ...tasksV082Zh,
  ...tasksCatalogFinderZh,
  ...tasksBulkAiZh,
} as const;

export type TasksMessages = typeof tasksZh;
export type TasksMessageKey = keyof TasksMessages;

export const tasksJa: Record<TasksMessageKey, string> = {
  ...tasksSharedJa,
  ...tasksManageJa,
  ...tasksManageViewsJa,
  ...tasksEntryJa,
  ...tasksBoothJa,
  ...tasksAiJa,
  ...tasksReconcileJa,
  ...tasksSettlementJa,
  ...tasksImportJa,
  ...tasksPortalAdminJa,
  ...tasksPortalRulesJa,
  ...tasksPortalDialogsJa,
  ...tasksPortalV080Ja,
  ...tasksV081Ja,
  ...tasksV081F3Ja,
  ...tasksV082Ja,
  ...tasksCatalogFinderJa,
  ...tasksBulkAiJa,
};

export const tasksEn: Record<TasksMessageKey, string> = {
  ...tasksSharedEn,
  ...tasksManageEn,
  ...tasksManageViewsEn,
  ...tasksEntryEn,
  ...tasksBoothEn,
  ...tasksAiEn,
  ...tasksReconcileEn,
  ...tasksSettlementEn,
  ...tasksImportEn,
  ...tasksPortalAdminEn,
  ...tasksPortalRulesEn,
  ...tasksPortalDialogsEn,
  ...tasksPortalV080En,
  ...tasksV081En,
  ...tasksV081F3En,
  ...tasksV082En,
  ...tasksCatalogFinderEn,
  ...tasksBulkAiEn,
};

const translateTasks = createScopedTranslator(tasksZh, { ja: tasksJa, en: tasksEn });

export function getTasksTranslator(locale: SupportedLocale) {
  return translateTasks(locale);
}

export function useTasksMessages() {
  const { locale, setLocale } = useLocale();
  const t = translateTasks(locale);
  return { locale, setLocale, t };
}

export function tasksPurchaseStatusLabel(
  status: DesktopPurchaseStatusFilter,
  locale: SupportedLocale,
): string {
  const t = translateTasks(locale);
  switch (status) {
    case 'all': return t('commonStatusAll');
    case 'pending': return t('commonStatusPending');
    case 'purchased': return t('commonStatusPurchased');
    case 'partial': return t('commonStatusPartial');
    case 'unavailable': return t('commonStatusUnavailable');
    case 'cancelled': return t('commonStatusCancelled');
  }
}

export function tasksQueueKindLabel(kind: DesktopQueueKind, locale: SupportedLocale): string {
  const t = translateTasks(locale);
  switch (kind) {
    case 'price': return t('enumQueuePrice');
    case 'missing': return t('enumQueueMissing');
    case 'unverified': return t('enumQueueUnverified');
    case 'changes': return t('enumQueueChanges');
    case 'all': return t('enumQueueAll');
  }
}

export function tasksLedgerStatusLabel(status: DesktopLedgerStatus, locale: SupportedLocale): string {
  const t = translateTasks(locale);
  switch (status) {
    case '待分配': return t('enumLedgerStatusPendingAllocation');
    case '待补价': return t('enumLedgerStatusPendingPrice');
    case '待记录': return t('enumLedgerStatusPendingRecord');
    case '待核对': return t('enumLedgerStatusPendingVerify');
    case '待确认补正': return t('enumLedgerStatusPendingCorrection');
    case '已核对': return t('enumLedgerStatusVerified');
    case '已结算': return t('enumLedgerStatusSettled');
  }
}

export function tasksGroupModeLabel(mode: 'booth' | 'customer' | 'runner' | 'flat', locale: SupportedLocale): string {
  const t = translateTasks(locale);
  switch (mode) {
    case 'booth': return t('enumGroupByBooth');
    case 'customer': return t('enumGroupByCustomer');
    case 'runner': return t('enumGroupByRunner');
    case 'flat': return t('enumGroupFlat');
  }
}

export function tasksDifferenceFilterLabel(filter: 'all' | 'different' | 'same', locale: SupportedLocale): string {
  const t = translateTasks(locale);
  switch (filter) {
    case 'all': return t('enumDiffAll');
    case 'different': return t('enumDiffDifferent');
    case 'same': return t('enumDiffSame');
  }
}

export function tasksActivityFilterLabel(kind: TaskActivityKind | 'all', locale: SupportedLocale): string {
  const t = translateTasks(locale);
  switch (kind) {
    case 'all': return t('enumActivityAll');
    case 'created': return t('enumActivityCreated');
    case 'assignment': return t('enumActivityAssignment');
    case 'purchase': return t('enumActivityPurchase');
    case 'mark': return t('enumActivityMark');
    case 'location': return t('enumActivityLocation');
    case 'images': return t('enumActivityImages');
    case 'removed': return t('enumActivityRemoved');
    case 'comment': return t('enumActivityComment');
    case 'settlement': return t('enumActivitySettlement');
  }
}

export function tasksExcelSegmentLabel(key: ExcelFileNameSegmentKey, locale: SupportedLocale): string {
  const t = translateTasks(locale);
  switch (key) {
    case 'eventWithDate': return t('enumExcelSegEventWithDate');
    case 'teamName': return t('enumExcelSegTeamName');
    case 'day': return t('enumExcelSegDay');
    case 'locale': return t('enumExcelSegLocale');
    case 'hallAndKind': return t('enumExcelSegHallAndKind');
  }
}

export function tasksPresetModeLabels(locale: SupportedLocale) {
  const t = translateTasks(locale);
  const full: Record<ProductQuickPresetApplyMode, string> = {
    overwrite: t('enumPresetModeOverwrite'),
    prefix: t('enumPresetModePrefix'),
    suffix: t('enumPresetModeSuffix'),
  };
  const short: Record<ProductQuickPresetApplyMode, string> = {
    overwrite: t('enumPresetModeShortOverwrite'),
    prefix: t('enumPresetModeShortPrefix'),
    suffix: t('enumPresetModeShortSuffix'),
  };
  const hint: Record<ProductQuickPresetApplyMode, string> = {
    overwrite: t('enumPresetModeHintOverwrite'),
    prefix: t('enumPresetModeHintPrefix'),
    suffix: t('enumPresetModeHintSuffix'),
  };
  return { full, short, hint };
}

export function tasksCheckpointResultLabel(
  status: CheckpointTaskSnapshot['resultStatus'],
  locale: SupportedLocale,
): string {
  const t = translateTasks(locale);
  switch (status) {
    case 'not_recorded': return t('enumCpResultNotRecorded');
    case 'purchased': return t('enumCpResultPurchased');
    case 'partial': return t('enumCpResultPartial');
    case 'unavailable': return t('enumCpResultUnavailable');
    case 'cancelled': return t('enumCpResultCancelled');
  }
}

export function tasksFormatDayWithIndex(day: string | null | undefined, days: readonly string[], locale: SupportedLocale): string {
  const t = translateTasks(locale);
  if (!day) return t('commonUnspecifiedDay');
  const index = days.indexOf(day);
  return index >= 0 ? t('commonDayNumberedWithDate', { index: index + 1, date: day }) : day;
}
