import { lazy, Suspense } from 'react';
import type { FormalCommand, FormalReport } from '../../lib/field-formal-settlement.ts';
import type { ReconciliationLine, ReconciliationReport } from '../../lib/field-reconciliation.ts';
import {
  comparisonScopeLabels,
  type ComparisonFilters,
  type ComparisonKind,
} from '../../lib/comparison-filters.ts';
import {
  desktopPurchaseStatusLabel,
  type DesktopPurchaseStatusFilter,
  type DesktopQueueKind,
} from '../../lib/desktop-reconciliation.ts';
import { summaryRowsFromLedgerLines, type SummaryImageTheme } from '../../lib/reconciliation-summary-image.ts';
import type { SummaryThumbnailSource } from '../../lib/reconciliation-summary-thumbnails.ts';
import { taskBoothPhoto, taskCatalogImages } from '../../lib/field-task-images.ts';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import { useTasksMessages, tasksPurchaseStatusLabel } from '../../i18n/tasks.ts';
import { DesktopAllocationModal, DesktopSettlementModal } from '../DesktopReconciliationModals.tsx';

const ReconciliationShareSheet = lazy(() => import('../ReconciliationShareSheet.tsx'));

export type ReconciliationShareTarget =
  | { kind: 'visible' }
  | { kind: 'customer'; key: string; source: 'deck' | 'ledger' };

export type ReconciliationDialogsProps = {
  scope: TaskManagementScope;
  tasks: readonly ManagedTask[];
  taskMap: ReadonlyMap<string, ManagedTask>;
  mobile: boolean;
  theme: SummaryImageTheme;
  report?: FormalReport;
  settleScope?: FormalReport;
  selectedDay: string | null | undefined;
  dayLabel: string;
  dayReport?: ReconciliationReport;
  versionId: string | null;
  busy: boolean;
  loading: boolean;
  unavailable: boolean;
  settlementOpen: boolean;
  onSettlementOpenChange: (open: boolean) => void;
  settlementFeedback?: { text: string; error?: boolean };
  settlementBadge?: string;
  settlementBadgeFrozen: boolean;
  onOpenDay: (day: string | null | undefined) => void;
  onSelectVersion: (id: string | null) => void;
  onSubmitFormal: (command: FormalCommand) => Promise<boolean>;
  allocationAvailable: boolean;
  allocationOpen: boolean;
  onAllocationOpenChange: (open: boolean) => void;
  pendingAllocationCount: number;
  allocationRevision: string;
  allocationTaskIds?: ReadonlySet<string>;
  onAllocationSaved: () => void | Promise<void>;
  shareTarget: ReconciliationShareTarget | null;
  onCloseShare: () => void;
  shareGroupTitle?: string;
  shareRows: readonly ReconciliationLine[];
  shareHasCustomerGroup: boolean;
  lineKind: (line: ReconciliationLine) => ComparisonKind;
  filters: ComparisonFilters;
  selectedHalls: readonly string[];
  terms: readonly string[];
  purchaseStatus: DesktopPurchaseStatusFilter;
  kind: DesktopQueueKind;
  categoryLabel: string;
  assignmentEnabled: boolean;
  assignees: readonly string[];
  memberOptions: readonly { value: string; label: string }[];
};

export function ReconciliationDialogs({
  scope, tasks, taskMap, mobile, theme, report, settleScope, selectedDay, dayLabel, dayReport,
  versionId, busy, loading, unavailable, settlementOpen, onSettlementOpenChange, settlementFeedback,
  settlementBadge, settlementBadgeFrozen, onOpenDay, onSelectVersion, onSubmitFormal,
  allocationAvailable, allocationOpen, onAllocationOpenChange, pendingAllocationCount,
  allocationRevision, allocationTaskIds, onAllocationSaved,
  shareTarget, onCloseShare, shareGroupTitle, shareRows, shareHasCustomerGroup, lineKind,
  filters, selectedHalls, terms, purchaseStatus, kind, categoryLabel, assignmentEnabled, assignees, memberOptions,
}: ReconciliationDialogsProps) {
  const { locale, t } = useTasksMessages();
  const { client, teamId, eventId, userId } = scope;

  return (
    <>
      <DesktopSettlementModal
        open={settlementOpen}
        onOpenChange={onSettlementOpenChange}
        report={report}
        settleScope={settleScope}
        selectedDay={selectedDay}
        dayLabel={dayLabel}
        dayReport={dayReport}
        eventId={eventId}
        versionId={versionId}
        busy={busy}
        loading={loading}
        unavailable={unavailable}
        feedback={settlementFeedback}
        settlementBadge={settlementBadge}
        settlementBadgeFrozen={settlementBadgeFrozen}
        onOpenDay={onOpenDay}
        onSelectVersion={onSelectVersion}
        onSubmit={onSubmitFormal}
      />

      {allocationAvailable && (
        <DesktopAllocationModal
          open={allocationOpen}
          onOpenChange={onAllocationOpenChange}
          count={pendingAllocationCount}
          client={client}
          teamId={teamId}
          eventId={eventId}
          userId={userId}
          day={selectedDay}
          revision={allocationRevision}
          taskIds={allocationTaskIds}
          onSaved={onAllocationSaved}
        />
      )}

      {shareTarget && (() => {
        const pickThumb = (row: ManagedTask['row']): SummaryThumbnailSource | null => {
          const image = taskCatalogImages(row)[0] ?? taskBoothPhoto(row);
          const path = image?.path?.trim() || undefined;
          const url = image?.url?.trim() || undefined;
          return path || url ? { path, url } : null;
        };
        const thumbByBooth = new Map<string, SummaryThumbnailSource>();
        for (const { row } of tasks) {
          const thumb = pickThumb(row);
          if (!thumb) continue;
          const key = JSON.stringify([row.eventDay ?? null, row.venueName || null, row.hallName || null, row.boothCode]);
          if (!thumbByBooth.has(key)) thumbByBooth.set(key, thumb);
        }
        const rowsWithMeta = summaryRowsFromLedgerLines(shareRows, lineKind).map((summaryRow, index) => {
          const line = shareRows[index];
          const task = line.taskId ? taskMap.get(line.taskId)?.row : undefined;
          const boothThumbnail = (task ? pickThumb(task) : null)
            ?? (summaryRow.boothKey ? thumbByBooth.get(summaryRow.boothKey) ?? null : null);
          return {
            ...summaryRow,
            confirmed: Boolean(line.recorderId && !line.proposal && !line.boothPricing?.pendingAllocation),
            boothThumbnail,
          };
        });
        return (
          <Suspense fallback={null}>
            <ReconciliationShareSheet
              open
              variant={mobile ? 'mobile' : 'desktop'}
              onClose={onCloseShare}
              title={shareGroupTitle ? t('recShareGroupTitle', { title: shareGroupTitle }) : undefined}
              mediaScope={scope}
              locale={locale}
              input={{
                eventName: report?.eventName ?? t('recPurchaseReconcileTitle'),
                dayLabel: selectedDay === undefined ? t('recAllEventDays') : selectedDay ?? t('recUndatedEventDay'),
                theme,
                locale,
                scopeChips: [
                  ...comparisonScopeLabels({ ...filters, customer: shareHasCustomerGroup ? 'all' : filters.customer, hall: selectedHalls }, {
                    search: terms.join(' '),
                    purchase: purchaseStatus === 'all' ? undefined : t('recFilterPrefixStatus') + (locale === 'zh-CN' ? desktopPurchaseStatusLabel(purchaseStatus) : tasksPurchaseStatusLabel(purchaseStatus, locale)),
                  }),
                  ...(kind === 'all' ? [] : [{ key: 'queue', label: t('recFilterPrefixQueue') + categoryLabel }]),
                  ...(assignmentEnabled && assignees.length ? [{
                    key: 'assignee',
                    label: t('recFilterPrefixAssignee') + memberOptions.filter(member => assignees.includes(member.value)).map(member => member.label).join('、'),
                  }] : []),
                  ...(shareGroupTitle ? [{ key: 'customer', label: t('recFilterPrefixCustomer') + shareGroupTitle, tone: 'accent' as const }] : []),
                ],
                rows: rowsWithMeta,
                fileKey: eventId,
              }}
            />
          </Suspense>
        );
      })()}
    </>
  );
}
