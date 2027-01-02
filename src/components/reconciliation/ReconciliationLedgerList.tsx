import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useMemo, useRef, useState } from 'react';
import { Image as ImageIcon, ImageDown, Search, User, X } from 'lucide-react';
import { ledgerBoothLabel, ledgerMoney, ledgerResultLabels, type ReconciliationLine } from '../../lib/field-reconciliation.ts';
import type { FormalReport } from '../../lib/field-formal-settlement.ts';
import { buildTaskDemandGalleryEntries, type TaskDemandGalleryEntry } from '../../lib/field-task-images.ts';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import {
  desktopLedgerPurchaseStatus, desktopLedgerStatus, type DesktopPurchaseStatusContext,
} from '../../lib/desktop-reconciliation.ts';
import {
  formatSignedYenDelta, reconciliationGroupByOptions, reconciliationLineDelta, reconciliationQuantityDiffKind,
  type ReconciliationAnomalyKind, type ReconciliationGroup, type ReconciliationGroupBy,
} from '../../lib/reconciliation-grouped-view.ts';
import {
  stableClientTone,
  type ClientReconciliationDeckCard,
} from '../../lib/reconciliation-workbench-v2.ts';
import { useTasksMessages, tasksGroupModeLabel, tasksLedgerStatusLabel } from '../../i18n/tasks.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import FieldCachedImage from '../FieldCachedImage.tsx';
import FieldImageViewer from '../FieldImageViewer.tsx';
import { BoothInfoLink } from '../FieldSettlementReview.tsx';
import { useReconciliationV2Copy } from './reconciliation-v2-i18n.ts';
import { InkStamp, formatGapSummary, isClientSummaryReady } from './ClientSummaryFanDeck.tsx';

type OpenedImages = { entries: TaskDemandGalleryEntry[]; opener: HTMLElement };

/** Cover of the row's task: catalog page, then product picture, then booth photo. The viewer pages through all of them. */
function LedgerThumbnail({ task, line, scope, onOpen }: {
  task: ManagedTask; line: ReconciliationLine; scope?: TaskManagementScope; onOpen: (images: OpenedImages) => void;
}) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { r } = useReconciliationV2Copy();
  const [failedId, setFailedId] = useState<string>();
  // Stored files need the scope to be signed. Without it only direct links can be shown.
  const entries = useMemo(() => buildTaskDemandGalleryEntries(task.row)
    .filter(({ kind, image }) => kind !== 'note' && Boolean(scope || image.url)), [task.row, scope]);
  const cover = entries[0];
  if (!cover) return null;
  const item = line.itemName.trim() || t('commonPureBoothTask');
  const path = scope ? cover.image.path : undefined;
  return <button type="button" className="rv2-thumb" aria-label={r('ledgerThumbAria', { item })} onClick={event => {
    event.stopPropagation();
    setFailedId(undefined);
    const title = `${displayCode(line.boothCode) || t('commonUnlocatedBooth')} · ${item}`;
    onOpen({ entries: entries.map(entry => ({ ...entry, label: title })), opener: event.currentTarget });
  }}>
    {failedId === cover.id ? <ImageIcon size={15} aria-hidden="true" />
      : <FieldCachedImage key={cover.id} resource={scope && { scope, bucket: 'stallrun-demand-images', path }} src={path ? undefined : cover.image.url}
        alt="" draggable={false} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailedId(cover.id)} />}
  </button>;
}

const anomalyTones: Record<ReconciliationAnomalyKind, 'warn' | 'danger' | 'info'> = {
  pending_allocation: 'warn',
  pending_correction: 'info',
  pending_price: 'warn',
  pending_review: 'info',
  shortage: 'warn',
  overbuy: 'info',
  diff: 'warn',
  unrecorded: 'danger',
};

function deltaTone(delta: bigint | null) {
  if (delta === null) return undefined;
  return delta > 0n ? 'positive' : delta < 0n ? 'negative' : undefined;
}

function DeltaBadge({ delta }: { delta: bigint | null }) {
  if (delta === null || delta === 0n) return null;
  return <span className="desktop-ledger-delta ui-mono" data-tone={deltaTone(delta)}>{formatSignedYenDelta(delta)}</span>;
}

function localizeAnomalyLabel(
  group: ReconciliationGroup<ReconciliationLine>,
  locale: SupportedLocale,
  t: ReturnType<typeof useTasksMessages>['t'],
): string | null {
  if (locale === 'zh-CN') return group.primaryAnomalyLabel;
  const kind = group.anomalies[0];
  if (!kind) return null;
  switch (kind) {
    case 'pending_allocation': return `${t('enumLedgerStatusPendingAllocation')} ${group.pendingAllocationCount}`;
    case 'pending_correction': return `${t('enumLedgerStatusPendingCorrection')} ${group.pendingCorrectionCount}`;
    case 'pending_price': return `${t('enumLedgerStatusPendingPrice')} ${group.pendingPriceCount}`;
    case 'pending_review': return `${t('enumLedgerStatusPendingVerify')} ${group.pendingReviewCount}`;
    case 'shortage': return `${t('commonStatusPartial')} ${group.shortageCount}`;
    case 'overbuy': return `${t('enumDiffDifferent')} ${group.overbuyCount}`;
    case 'diff': return `${t('enumDiffDifferent')} ${group.diffCount}`;
    case 'unrecorded': return `${t('enumLedgerStatusPendingRecord')} ${group.unrecordedCount}`;
  }
}

function GroupHeader({ group, clientCard, canShare, onShare }: {
  group: ReconciliationGroup<ReconciliationLine>;
  clientCard?: ClientReconciliationDeckCard;
  canShare: boolean;
  onShare: () => void;
}) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { r } = useReconciliationV2Copy();
  const primaryKind = group.anomalies.length > 0 ? group.anomalies[0] : undefined;
  const anomalyLabel = localizeAnomalyLabel(group, locale, t);
  const anomaly = anomalyLabel && primaryKind
    ? <span className="desktop-ledger-anomaly" data-tone={anomalyTones[primaryKind]}>{anomalyLabel}</span>
    : null;
  const totals = <div className="desktop-ledger-group-totals">
    {anomaly}
    <span className="desktop-ledger-group-total ui-mono" title={t('recActualSubtotal')}>{ledgerMoney(group.actualMinor)}</span>
    <DeltaBadge delta={group.deltaMinor} />
  </div>;

  if (group.groupBy === 'booth') {
    const fallbackLocation = [group.hallName, group.eventDay].filter(Boolean).join(' · ');
    const localizedLocation = locale === 'zh-CN'
      ? (group.locationLabel ?? (fallbackLocation || null))
      : ([group.dayNumber ? t('commonDayNumbered', { index: group.dayNumber }) : null, group.venueName?.trim() || null, group.hallName?.trim() || null]
        .filter(Boolean).join(' · ') || fallbackLocation || null);
    return <header className="desktop-ledger-group-head" data-group-by="booth">
      <div className="desktop-ledger-group-id">
        <h3 className="desktop-ledger-group-title">
          <span className="desktop-ledger-group-code ui-mono">{displayCode(group.boothCode) || t('commonUnlocatedBooth')}</span>
          {group.boothName && <span className="desktop-ledger-group-name">{group.boothName}</span>}
        </h3>
        <BoothInfoLink url={group.boothInfoUrl} label={group.boothName ?? displayCode(group.title)} />
        {localizedLocation && <small className="desktop-ledger-group-location ui-num">{localizedLocation}</small>}
      </div>
      {totals}
    </header>;
  }

  if (group.groupBy === 'runner') {
    const runnerTitle = group.buyerName ?? group.buyerId ?? t('recUnrecordedBuyer');
    const avatarTone = stableClientTone(group.runnerKey ?? group.key);
    return <header className="desktop-ledger-group-head" data-group-by="runner">
      <div className="desktop-ledger-group-id">
        <span className="rv2-avatar" data-tone={avatarTone} aria-hidden="true">{[...runnerTitle][0] ?? '?'}</span>
        <h3 className="desktop-ledger-group-title">
          <span className="desktop-ledger-group-name" data-unassigned={(!group.buyerName && !group.buyerId) || undefined}>{runnerTitle}</span>
        </h3>
        <small className="desktop-ledger-group-location ui-num">{t('recCountBoothsItems', { booths: group.boothCount, items: group.itemCount })}</small>
      </div>
      {totals}
    </header>;
  }

  const groupTitle = group.customerName ?? t('commonUnspecifiedCustomer');
  const avatarTone = clientCard?.tone ?? stableClientTone(group.customerKey ?? group.key);
  const avatarInitial = clientCard?.initial ?? [...groupTitle][0] ?? '?';
  const gapSummary = clientCard && clientCard.shortageQty > 0 ? formatGapSummary(r, clientCard.gaps) : '';
  const ready = isClientSummaryReady(clientCard);

  return <header className="desktop-ledger-group-head" data-group-by="customer" data-ready={ready || undefined}>
    <div className="desktop-ledger-group-id">
      <span className="rv2-avatar" data-tone={avatarTone} aria-hidden="true">{avatarInitial}</span>
      <h3 className="desktop-ledger-group-title">
        <span className="desktop-ledger-group-name" data-unassigned={group.customerName === null || undefined}>{groupTitle}</span>
      </h3>
      {clientCard?.verified && <InkStamp />}
      <small className="desktop-ledger-group-location ui-num">
        {clientCard
          ? r('deckBoughtRatio', { got: clientCard.fulfilledQty, want: clientCard.requestedQty })
          : t('recCountItems', { items: group.itemCount })}
      </small>
      {gapSummary && (
        <span className="rv2-gap" data-kind={clientCard!.gaps.short > 0 ? 'short' : 'open'}>{gapSummary}</span>
      )}
    </div>
    <div className="desktop-ledger-group-totals">
      {!gapSummary && anomaly}
      <span className="desktop-ledger-group-total ui-mono">{ledgerMoney(group.actualMinor)}</span>
      <DeltaBadge delta={group.deltaMinor} />
      <Button variant="ghost" size="sm" scene="crisp" className="desktop-ledger-group-share" data-ready={ready || undefined} disabled={!canShare}
        aria-label={ready ? r('readySummaryAria', { name: groupTitle }) : t('recGenerateLongImageAria', { title: groupTitle })} onClick={onShare}>
        {ready ? <span>{r('readySummaryCta')}</span> : <><ImageDown size={14} aria-hidden="true" /><span>{t('recLongImageBtn')}</span></>}
      </Button>
    </div>
  </header>;
}

function QuantityCell({ line }: { line: ReconciliationLine }) {
  const { t } = useTasksMessages();
  const effectiveQty = line.proposal ? line.proposal.quantity : line.quantity;
  if (line.boothExpenseId) return <span className="desktop-ledger-qty-tag">{t('recBoothFeeTag')}</span>;
  if (line.unallocatedItemId) {
    return <span className="desktop-ledger-qty-tag ui-num" data-kind="unallocated">{t('recUnallocatedTimes', { qty: effectiveQty ?? '—' })}</span>;
  }
  if (line.boothPricing?.pendingAllocation) {
    return <span className="desktop-ledger-qty-alloc">
      <span className="desktop-ledger-qty-alloc-badge">{t('commonPendingAllocation')}</span>
      <small className="ui-num">{t('recOriginalQty', { qty: line.quantityRequested })}</small>
    </span>;
  }
  const qtyDiff = reconciliationQuantityDiffKind(line.quantityRequested, effectiveQty);
  if (qtyDiff === 'pending') {
    return <span className="desktop-ledger-qty-pending ui-num">{t('recOriginalPendingRecord', { qty: line.quantityRequested })}</span>;
  }
  return <span className="desktop-ledger-qty-pill ui-mono" data-qty-diff={qtyDiff}
    title={t('recOriginalVsActual', { req: line.quantityRequested, actual: effectiveQty ?? '—' })}>
    <span>{line.quantityRequested}</span>
    <span className="desktop-ledger-qty-arrow" aria-hidden="true">→</span>
    <span>{effectiveQty ?? '—'}</span>
    {(line.proposal?.resultStatus ?? line.resultStatus) === 'partial' && <small>{t('commonStatusPartial')}</small>}
  </span>;
}

function MoneyCell({ line }: { line: ReconciliationLine }) {
  const { t } = useTasksMessages();
  const delta = reconciliationLineDelta(line.plannedMinor, line.actualMinor, line.correctionMinor);
  const proposed = line.proposal && line.proposal.amountMinor !== line.actualMinor ? line.proposal.amountMinor : undefined;
  return <>
    <span className="desktop-ledger-money ui-mono">{ledgerMoney(line.actualMinor)}</span>
    {proposed !== undefined && <small className="desktop-ledger-money-proposal ui-mono">{t('recCorrectionArrow')} {ledgerMoney(proposed)}</small>}
    <DeltaBadge delta={delta} />
  </>;
}

export type ReconciliationLedgerListProps = {
  query: string;
  onQueryChange: (value: string) => void;
  groupBy: ReconciliationGroupBy;
  onGroupByChange: (value: ReconciliationGroupBy) => void;
  commentSearchLoading: boolean;
  commentSearchError: boolean;
  onRetryCommentSearch: () => void;
  categoryLabel: string;
  loading: boolean;
  loaded: boolean;
  countLabel: string;
  groups: readonly ReconciliationGroup<ReconciliationLine>[];
  clientCardByKey: ReadonlyMap<string, ClientReconciliationDeckCard>;
  orderedCount: number;
  current?: ReconciliationLine;
  formalForDay: (day: string | null) => FormalReport | undefined;
  linePurchaseContext: (line: ReconciliationLine) => DesktopPurchaseStatusContext;
  onSelectRow: (line: ReconciliationLine) => void;
  onShareGroup: (groupKey: string) => void;
  /** Opens the summary studio on a ready client. Without it, the ready button shares the group as before. */
  onOpenClientStudio?: (customerKey: string) => void;
  emptyText: string;
  showAllQueueAction: boolean;
  allQueueForPurchaseStatusCount: number;
  onShowAllQueue: () => void;
  /** Tasks by id, for the row thumbnails. */
  taskMap?: ReadonlyMap<string, ManagedTask>;
  scope?: TaskManagementScope;
};

export function ReconciliationLedgerList({
  query, onQueryChange, groupBy, onGroupByChange, commentSearchLoading, commentSearchError, onRetryCommentSearch,
  categoryLabel, loading, loaded, countLabel, groups, clientCardByKey, orderedCount, current,
  formalForDay, linePurchaseContext, onSelectRow, onShareGroup, onOpenClientStudio, emptyText,
  showAllQueueAction, allQueueForPurchaseStatusCount, onShowAllQueue, taskMap, scope,
}: ReconciliationLedgerListProps) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const searchRef = useRef<HTMLInputElement>(null);
  const [opened, setOpened] = useState<OpenedImages>();
  const viewerControls = opened && { restoreTo: opened.opener, onClose: () => setOpened(undefined) };
  const resultLabelFor = (status: NonNullable<ReconciliationLine['resultStatus']>) => locale === 'zh-CN'
    ? ledgerResultLabels[status]
    : status === 'purchased' ? t('commonStatusPurchased')
      : status === 'partial' ? t('commonStatusPartial')
      : status === 'unavailable' ? t('commonStatusUnavailable')
      : t('fsrResultCancelShort');

  return (
    <div className="desktop-ledger-list">
      <div className="desktop-ledger-list-toolbar">
        <div className="desktop-ledger-search">
          <Search size={15} aria-hidden="true" />
          <input ref={searchRef} type="search" aria-label={t('recSearchLedgerAria')} placeholder={t('recSearchLedgerPlaceholder')}
            value={query} maxLength={180} onChange={event => onQueryChange(event.target.value)} />
          {query && <button type="button" className="desktop-ledger-search-clear" aria-label={t('filterPopClearSearch')} onClick={() => {
            onQueryChange('');
            searchRef.current?.focus();
          }}><X size={14} aria-hidden="true" /></button>}
        </div>
        <SegmentedControl<ReconciliationGroupBy> className="desktop-ledger-groupby" value={groupBy} size="sm" scene="crisp"
          aria-label={t('recGroupModeAria')} onValueChange={onGroupByChange}>
          {reconciliationGroupByOptions.map(([value]) => <SegmentedControlItem key={value} value={value}>
            {tasksGroupModeLabel(value, locale)}
          </SegmentedControlItem>)}
        </SegmentedControl>
      </div>
      {commentSearchError && <p className="desktop-ledger-search-feedback" role="status">
        <span>{t('recCommentSearchUnavailable')}</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={onRetryCommentSearch}>{t('commonRetry')}</Button>
      </p>}
      <section className="desktop-ledger-surface desktop-ledger-table-panel" aria-label={t('recListAria')}>
        <header className="desktop-ledger-table-head">
          <h2>{categoryLabel}</h2>
          <span className="desktop-ledger-count-pill ui-num" role="status">
            {loading && !loaded ? t('recReadingShort') : commentSearchLoading ? t('recCountSearchingComments', { count: countLabel }) : countLabel}
          </span>
        </header>
        {orderedCount > 0 && <div className="desktop-ledger-table-wrap"><div className="desktop-ledger-table-scroll">
          {groups.map(group => {
            const groupTitle = groupBy === 'customer'
              ? (group.customerName ?? t('commonUnspecifiedCustomer'))
              : groupBy === 'runner'
                ? (group.buyerName ?? group.buyerId ?? t('recUnrecordedBuyer'))
                : displayCode(group.title);
            const clientCard = groupBy === 'customer' && group.customerKey ? clientCardByKey.get(group.customerKey) : undefined;
            return <section key={group.key} className="desktop-ledger-group" data-group-by={groupBy}
              data-anomaly={group.hasAnomaly || undefined}
              aria-label={groupBy === 'booth'
                ? t('recBoothGroupAria', { title: displayCode(group.title), suffix: group.boothName ? ' · ' + group.boothName : '' })
                : groupBy === 'runner'
                  ? t('recRunnerGroupAria', { title: groupTitle })
                  : t('recCustomerGroupAria', { title: groupTitle })}>
              <GroupHeader group={group} clientCard={clientCard} canShare={loaded && group.items.length > 0}
                onShare={() => clientCard && onOpenClientStudio && isClientSummaryReady(clientCard)
                  ? onOpenClientStudio(clientCard.customerKey) : onShareGroup(group.key)} />
              <ul className="desktop-ledger-group-rows">
                {group.items.map(line => {
                  const selected = current === line;
                  const status = desktopLedgerStatus(line, formalForDay(line.eventDay));
                  const statusLabel = tasksLedgerStatusLabel(status, locale);
                  const purchase = desktopLedgerPurchaseStatus(line, linePurchaseContext(line));
                  const customer = line.customerName?.trim() || null;
                  const task = line.taskId ? taskMap?.get(line.taskId) : undefined;
                  const caption = [
                    line.boothExpenseId ? t('recBoothFeeItem') : line.unallocatedItemId ? t('recUnallocatedItem') : null,
                    groupBy !== 'booth' ? line.boothName : null,
                    groupBy !== 'runner' ? line.buyerName : null,
                    !line.boothExpenseId && line.resultStatus ? resultLabelFor(line.resultStatus) : null,
                  ].filter(Boolean).join(' · ');
                  return <li key={line.requestId} className="desktop-ledger-row" data-selected={selected || undefined}
                    onClick={event => {
                      if (event.defaultPrevented) return;
                      if (window.getSelection()?.toString()) return;
                      const target = event.target instanceof Element ? event.target : null;
                      if (target && target.closest('a, button:not(.desktop-ledger-row-button), input, select, textarea')) return;
                      onSelectRow(line);
                    }}>
                    <div className="desktop-ledger-row-main">
                      {task && <LedgerThumbnail task={task} line={line} scope={scope} onOpen={setOpened} />}
                      <div className="desktop-ledger-row-line">
                        {groupBy !== 'booth' && <span className="desktop-ledger-row-booth">
                          <span className="desktop-ledger-row-booth-code ui-mono">{displayCode(line.boothCode) || t('commonUnlocatedBooth')}</span>
                          <BoothInfoLink url={line.boothInfoUrl} label={line.boothName ?? displayCode(line.boothCode)} />
                        </span>}
                        <button type="button" className="desktop-ledger-row-button" aria-current={selected || undefined}
                          aria-label={t('recViewLineAria', { booth: ledgerBoothLabel({ boothCode: displayCode(line.boothCode), boothName: line.boothName }), item: line.itemName.trim() || t('commonPureBoothTask') })}
                          onClick={event => { event.stopPropagation(); onSelectRow(line); }}>
                          {line.itemName.trim() || t('commonPureBoothTask')}
                        </button>
                        {purchase && <span className="desktop-ledger-purchase-dot" data-status={purchase} aria-hidden="true" />}
                      </div>
                      {((groupBy !== 'customer' && !line.boothExpenseId) || caption) && <div className="desktop-ledger-row-meta">
                        {groupBy !== 'customer' && !line.boothExpenseId && <span className="desktop-ledger-row-customer"
                          data-empty={!customer || undefined}>
                          <User size={11} aria-hidden="true" />{customer ?? t('commonUnspecified')}
                        </span>}
                        {caption && <small>{caption}</small>}
                      </div>}
                    </div>
                    <div className="desktop-ledger-row-qty"><QuantityCell line={line} /></div>
                    <div className="desktop-ledger-row-money"><MoneyCell line={line} /></div>
                    <div className="desktop-ledger-row-status"><span className="desktop-ledger-status" data-status={status}>{statusLabel}</span></div>
                  </li>;
                })}
              </ul>
            </section>;
          })}
        </div></div>}
        {orderedCount === 0 && <div className="desktop-ledger-empty" role="status">
          <p>{emptyText}</p>
          {showAllQueueAction && (
            <Button variant="secondary" size="sm" scene="crisp" onClick={onShowAllQueue}>
              {t('recViewInAllLedger', { count: allQueueForPurchaseStatusCount })}
            </Button>
          )}
        </div>}
      </section>
      {opened && viewerControls && (scope
        ? <FieldImageViewer scope={scope} entries={opened.entries} {...viewerControls} />
        : <FieldImageViewer entries={opened.entries.map(({ id, label, image }) => ({ id, label, alt: image.alt, url: image.url }))} {...viewerControls} />)}
    </div>
  );
}
