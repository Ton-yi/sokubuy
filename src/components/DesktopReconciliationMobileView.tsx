import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useRef, type ReactNode } from 'react';
import { ChevronRight, ImageDown, LockKeyhole, ReceiptText, RotateCcw, Search, TriangleAlert, X } from 'lucide-react';
import { ledgerMoney, type ReconciliationLine } from '../lib/field-reconciliation.ts';
import {
  desktopPurchaseStatusFilters, desktopQueueKinds, type DesktopLedgerStatus, type DesktopPurchaseStatusFilter,
  type DesktopQueueKind,
} from '../lib/desktop-reconciliation.ts';
import { comparisonDiffLabels, type ComparisonDiffFilter } from '../lib/comparison-filters.ts';
import {
  formatSignedYenDelta, reconciliationGroupByOptions, reconciliationLineDelta, reconciliationQuantityDiffKind,
  type ReconciliationAnomalyKind, type ReconciliationGroup, type ReconciliationGroupBy,
} from '../lib/reconciliation-grouped-view.ts';
import { useTasksMessages, tasksGroupModeLabel, tasksLedgerStatusLabel, tasksPurchaseStatusLabel, tasksQueueKindLabel } from '../i18n/tasks.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import { BoothInfoLink } from './FieldSettlementReview.tsx';
import FilterPopoverSelect, { type FilterPopoverGroup, type FilterPopoverOption } from './FilterPopoverSelect.tsx';
import ReconciliationCustomerSelect, { type ReconciliationCustomerOption } from './ReconciliationCustomerSelect.tsx';
import { stableClientTone, type ClientReconciliationDeckCard } from '../lib/reconciliation-workbench-v2.ts';
import { useReconciliationV2Copy } from './reconciliation/reconciliation-v2-i18n.ts';
import { InkStamp, formatGapSummary } from './reconciliation/ClientSummaryFanDeck.tsx';

type Tone = 'ok' | 'warn' | 'danger' | 'accent' | 'neutral' | 'muted';

const statusTones: Record<DesktopLedgerStatus, Tone> = {
  待分配: 'warn', 待补价: 'warn', 待记录: 'muted', 待核对: 'accent', 待确认补正: 'warn', 已核对: 'ok', 已结算: 'neutral',
};
const anomalyTones: Record<ReconciliationAnomalyKind, Tone> = {
  pending_allocation: 'warn', pending_correction: 'warn', pending_price: 'warn', pending_review: 'accent',
  shortage: 'warn', overbuy: 'accent', diff: 'warn', unrecorded: 'muted',
};
const diffFilters: readonly ComparisonDiffFilter[] = ['all', 'diff-only', 'identical'];

function localizeMobileAnomaly(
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

export type DesktopReconciliationMobileViewProps = {
  loaded: boolean;
  loading: boolean;
  error?: string;
  onRetry: () => void;
  feedback?: { text: string; error?: boolean };
  /** Overview follows the day/hall scope only, like the desktop KPI strip. */
  actualMinor: bigint | null;
  scopeLabel: string;
  countLabel: string;
  metrics: { unrecorded: number; pendingPrice: number; diff: number };
  settlementBadge?: string;
  settlementBadgeFrozen: boolean;
  onOpenSettlement: () => void;
  canShare: boolean;
  onShareVisible: () => void;
  onOpenPortalLinks?: () => void;
  pendingAllocationCount: number;
  onOpenAllocation?: () => void;
  pinnedAllocation?: ReactNode;
  clientDeck?: ReactNode;
  clientCardByKey?: ReadonlyMap<string, ClientReconciliationDeckCard>;
  query: string;
  onQueryChange: (value: string) => void;
  commentSearchLoading: boolean;
  commentSearchError: boolean;
  onRetryCommentSearch: () => void;
  kind: DesktopQueueKind;
  queueCounts: ReadonlyMap<DesktopQueueKind, number>;
  onQueue: (kind: DesktopQueueKind) => void;
  groupBy: ReconciliationGroupBy;
  onGroupBy: (value: ReconciliationGroupBy) => void;
  dayFilter?: { value: string; allValue: string; options: FilterPopoverOption[]; onChange: (value: string) => void };
  hallFilter?: { values: readonly string[]; groups: readonly FilterPopoverGroup[]; totalCount: number; onChange: (values: string[]) => void };
  memberFilter?: ReactNode;
  customerFilter: { values: readonly string[]; options: readonly ReconciliationCustomerOption[]; totalCount: number;
    onChange: (values: string[]) => void };
  diff: ComparisonDiffFilter;
  onDiff: (value: ComparisonDiffFilter) => void;
  purchaseStatus: DesktopPurchaseStatusFilter;
  onPurchaseStatus: (value: DesktopPurchaseStatusFilter) => void;
  filtersDirty: boolean;
  onResetFilters: () => void;
  groups: readonly ReconciliationGroup<ReconciliationLine>[];
  lineStatus: (line: ReconciliationLine) => DesktopLedgerStatus;
  lineConfirmable: (line: ReconciliationLine) => boolean;
  confirmingId: string | null;
  confirmBlocked: boolean;
  confirmError?: { requestId: string; text: string };
  onConfirm: (line: ReconciliationLine) => void;
  onDismissConfirmError: () => void;
  onOpenLine: (line: ReconciliationLine) => void;
  openRequestId?: string;
  onShareGroup: (key: string) => void;
  emptyText: string;
  emptyAction?: { label: string; onClick: () => void };
};

function Delta({ value }: { value: bigint | null }) {
  if (value === null || value === 0n) return null;
  return <span className="field-rec-delta ui-mono" data-sign={value > 0n ? 'pos' : 'neg'}>{formatSignedYenDelta(value)}</span>;
}

function Quantity({ line }: { line: ReconciliationLine }) {
  const { t } = useTasksMessages();
  if (line.boothExpenseId) return <span className="field-rec-qty" data-diff="pending">{t('recBoothFeeTag')}</span>;
  const actual = line.proposal ? line.proposal.quantity : line.quantity;
  if (line.unallocatedItemId) {
    return <span className="field-rec-qty" data-diff="extra">{t('recMobUnallocatedActual', { qty: actual ?? '—' })}</span>;
  }
  if (line.boothPricing?.pendingAllocation) {
    return <span className="field-rec-qty" data-diff="shortage">{t('recMobPendingAllocOriginal', { qty: line.quantityRequested })}</span>;
  }
  const kind = reconciliationQuantityDiffKind(line.quantityRequested, actual);
  return <span className="field-rec-qty" data-diff={kind} aria-label={t('recMobOriginalVsActual', { req: line.quantityRequested, actual: actual ?? t('recMobPendingRecordShort') })}>
    <b className="ui-mono">{line.quantityRequested}</b><span aria-hidden="true">→</span>
    <b className={actual === null ? undefined : 'ui-mono'}>{actual ?? t('recMobPendingRecordShort')}</b>
    {(line.proposal?.resultStatus ?? line.resultStatus) === 'partial' && <small>{t('commonStatusPartial')}</small>}
  </span>;
}

function Row({ line, groupBy, status, confirmable, confirming, blocked, open, error, onOpen, onConfirm, onDismissError }: {
  line: ReconciliationLine; groupBy: ReconciliationGroupBy; status: DesktopLedgerStatus; confirmable: boolean;
  confirming: boolean; blocked: boolean; open: boolean; error?: string;
  onOpen: () => void; onConfirm: () => void; onDismissError: () => void;
}) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const statusLabel = tasksLedgerStatusLabel(status, locale);
  const customer = line.unallocatedItemId ? t('commonUnallocated') : line.boothExpenseId ? t('recBoothFeeItem') : line.customerName?.trim() || t('commonUnspecifiedCustomer');
  const delta = reconciliationLineDelta(line.plannedMinor, line.actualMinor, line.correctionMinor);
  const action = line.proposal ? t('recMobConfirmCorrection') : t('recMobConfirmRecord');
  const itemLabel = line.itemName.trim() || t('commonPureBoothTask');
  return <div className="field-rec-row mobile-recon-row" role="listitem" data-tone={statusTones[status]} data-open={open || undefined}>
    <button type="button" className="field-rec-row__main" aria-haspopup="dialog"
      aria-label={t('recMobLineAria', { booth: displayCode(line.boothCode) || t('commonUnlocatedBooth'), item: itemLabel, customer, status: statusLabel })} onClick={onOpen}>
      <span className="field-rec-row__line">
        {groupBy !== 'booth' && <span className="field-rec-chip field-rec-chip--booth ui-mono">{displayCode(line.boothCode) || '—'}</span>}
        <strong className="field-rec-row__name">{itemLabel}</strong>
        {groupBy !== 'customer' && <span className="field-rec-chip"
          data-tone={line.unallocatedItemId || !line.customerName?.trim() ? 'warn' : undefined}>{customer}</span>}
        <span className="field-rec-status" data-tone={statusTones[status]}>{statusLabel}</span>
      </span>
      <span className="field-rec-row__line field-rec-row__line--figures">
        <Quantity line={line} />
        {groupBy !== 'runner' && line.buyerName && <span className="mobile-recon-row__buyer">{line.buyerName}</span>}
        <span className="field-rec-row__amount ui-mono">{ledgerMoney(line.actualMinor)}</span>
        <Delta value={delta} />
      </span>
    </button>
    {groupBy !== 'booth' && line.boothInfoUrl && <BoothInfoLink url={line.boothInfoUrl} label={line.boothName ?? displayCode(line.boothCode)}
      className="field-rec-row__link" />}
    {confirmable && <button type="button" className="field-rec-row__confirm" disabled={blocked || confirming}
      aria-busy={confirming || undefined} aria-label={t('recMobConfirmActionAria', { action, booth: displayCode(line.boothCode), item: itemLabel })}
      onClick={event => { event.stopPropagation(); onConfirm(); }}>{confirming ? '…' : t('recMobConfirmShort')}</button>}
    {error && <p className="field-rec-row__error" role="alert">
      <span>{error}</span>
      {confirmable && <button type="button" className="field-rec-link" disabled={blocked} onClick={onConfirm}>{t('commonRetry')}</button>}
      <button type="button" className="field-rec-icon-button" aria-label={t('recMobCloseNoticeAria')} onClick={onDismissError}><X size={14} aria-hidden="true" /></button>
    </p>}
  </div>;
}

/** Phone layout of the management comparison page: the live field card language plus the management-only entries. */
export default function DesktopReconciliationMobileView(props: DesktopReconciliationMobileViewProps) {
  const displayCode = useBoothCodeDisplay();
  const { locale, t } = useTasksMessages();
  const { r } = useReconciliationV2Copy();
  const searchRef = useRef<HTMLInputElement>(null);
  const { groups, groupBy, metrics, loaded } = props;
  const purchaseOptions: FilterPopoverOption[] = desktopPurchaseStatusFilters
    .filter(([key]) => key !== 'all').map(([value]) => ({ value, label: tasksPurchaseStatusLabel(value, locale) }));
  const diffLabelFor = (value: ComparisonDiffFilter) => locale === 'zh-CN'
    ? comparisonDiffLabels[value]
    : value === 'all' ? t('enumDiffAll') : value === 'diff-only' ? t('enumDiffDifferent') : t('enumDiffSame');
  const metricPills: { key: string; label: string; value: number; tone: Tone; active: boolean; onClick: () => void }[] = [
    { key: 'missing', label: t('enumQueueMissing'), value: metrics.unrecorded, tone: 'accent', active: props.kind === 'missing',
      onClick: () => props.onQueue(props.kind === 'missing' ? 'all' : 'missing') },
    { key: 'price', label: t('enumQueuePrice'), value: metrics.pendingPrice, tone: 'warn', active: props.kind === 'price',
      onClick: () => props.onQueue(props.kind === 'price' ? 'all' : 'price') },
    { key: 'diff', label: t('enumDiffDifferent'), value: metrics.diff, tone: 'warn', active: props.diff === 'diff-only',
      onClick: () => props.onDiff(props.diff === 'diff-only' ? 'all' : 'diff-only') },
  ];

  return <div className="field-rec mobile-recon" data-group-by={groupBy}>
    <div className="field-rec-head">
      <section className="mobile-recon-summary" aria-label={t('recMobOverviewAria')}>
        <div className="mobile-recon-summary__total" role="status" aria-live="polite">
          <span className="mobile-recon-summary__eyebrow">{t('recMobActualTotal')}</span>
          <strong className="mobile-recon-summary__amount ui-mono">{loaded ? ledgerMoney(props.actualMinor) : '—'}</strong>
          <span className="field-rec-topbar__tag">{props.scopeLabel}</span>
          <span className="field-rec-topbar__tag" data-scoped="">{props.countLabel}</span>
        </div>
        <div className="mobile-recon-metrics" role="group" aria-label={t('recMobQuickFilterAria')}>
          {metricPills.map(pill => <button type="button" key={pill.key} className="field-rec-metric mobile-recon-metric"
            data-tone={pill.value ? pill.tone : 'idle'} aria-pressed={pill.active} data-active={pill.active || undefined}
            disabled={!loaded} onClick={pill.onClick}>
            {pill.label} <b className="ui-mono">{loaded ? pill.value : '—'}</b>
          </button>)}
        </div>
        <div className="mobile-recon-actions">
          <button type="button" className="field-rec-action" disabled={!props.canShare} aria-haspopup="dialog"
            onClick={props.onShareVisible}><ImageDown size={16} aria-hidden="true" />{t('recMobLongImageShort')}</button>
          <button type="button" className="field-rec-action field-rec-action--primary mobile-recon-settle" aria-haspopup="dialog"
            onClick={props.onOpenSettlement}>
            <ReceiptText size={16} aria-hidden="true" /><span>{t('recSettleByDayBtn')}</span>
            {props.settlementBadge && <span className="mobile-recon-settle__badge ui-num" data-frozen={props.settlementBadgeFrozen || undefined}>
              {props.settlementBadgeFrozen && <LockKeyhole size={11} aria-hidden="true" />}{props.settlementBadge}
            </span>}
          </button>
        </div>
      </section>
      {props.pinnedAllocation ?? (props.onOpenAllocation && props.pendingAllocationCount > 0 && <button type="button" className="field-rec-alloc-strip"
        aria-haspopup="dialog" onClick={props.onOpenAllocation}>
        <TriangleAlert size={16} aria-hidden="true" />
        <span className="field-rec-alloc-strip__text">{t('recMobPendingAllocBanner', { count: props.pendingAllocationCount })}</span>
        <span className="field-rec-alloc-strip__go">{t('recMobGoAllocate')}<ChevronRight size={16} aria-hidden="true" /></span>
      </button>)}
      {props.clientDeck}
      <div className="mobile-recon-search">
        <Search size={16} aria-hidden="true" />
        <input ref={searchRef} type="search" aria-label={t('recSearchLedgerAria')} placeholder={t('recSearchLedgerPlaceholder')} value={props.query}
          maxLength={180} enterKeyHint="search" onChange={event => props.onQueryChange(event.target.value)} />
        {props.query && <button type="button" className="mobile-recon-search__clear" aria-label={t('filterPopClearSearch')} onClick={() => {
          props.onQueryChange('');
          searchRef.current?.focus();
        }}><X size={15} aria-hidden="true" /></button>}
      </div>
      <div className="mobile-recon-queues" role="group" aria-label={t('recTodoQueueAria')}>
        {desktopQueueKinds.map(([key]) => <button type="button" key={key} data-kind={key} aria-pressed={key === props.kind}
          onClick={() => props.onQueue(key)}>
          <span>{tasksQueueKindLabel(key, locale)}</span><b className="ui-mono">{loaded ? props.queueCounts.get(key) ?? 0 : '—'}</b>
        </button>)}
      </div>
      <div className="field-rec-filter-bar" role="toolbar" aria-label={t('recMobGroupFilterAria')}>
        <div className="field-rec-seg" role="group" aria-label={t('recGroupModeAria')}>
          {reconciliationGroupByOptions.map(([value]) => <button type="button" key={value} aria-pressed={groupBy === value}
            data-active={groupBy === value || undefined} onClick={() => props.onGroupBy(value)}>{tasksGroupModeLabel(value, locale)}</button>)}
        </div>
        {props.dayFilter && <FilterPopoverSelect variant="chip" scene="expressive" icon="calendar" allLabel={t('recAllEventDays')}
          value={props.dayFilter.value} allValue={props.dayFilter.allValue} options={props.dayFilter.options}
          ariaLabelPrefix={t('recDayFilterAria')} listboxLabel={t('recDayListLabel')} onChange={props.dayFilter.onChange} />}
        {props.hallFilter && <FilterPopoverSelect multiple variant="chip" scene="expressive" icon="building" allLabel={t('tmFiltAllHalls')}
          values={props.hallFilter.values} groups={props.hallFilter.groups} totalCount={props.hallFilter.totalCount}
          ariaLabelPrefix={t('tmFiltHallAria')} listboxLabel={t('tmFiltHallListLabel')} searchPlaceholder={t('tmFiltHallSearchPlaceholder')}
          onChange={props.hallFilter.onChange} />}
        {props.memberFilter}
        <ReconciliationCustomerSelect values={props.customerFilter.values} options={props.customerFilter.options}
          totalCount={props.customerFilter.totalCount} onChange={props.customerFilter.onChange} />
        <div className="field-rec-seg field-rec-seg--diff" role="group" aria-label={t('recDiffAria')}>
          {diffFilters.map(value => <button type="button" key={value} aria-pressed={props.diff === value}
            data-active={props.diff === value || undefined}
            data-tone={value === 'diff-only' ? 'warn' : value === 'identical' ? 'ok' : undefined}
            onClick={() => props.onDiff(value)}>{diffLabelFor(value)}</button>)}
        </div>
        <FilterPopoverSelect variant="chip" scene="expressive" icon="status" allLabel={t('commonStatusAll')} value={props.purchaseStatus}
          allValue="all" options={purchaseOptions} ariaLabelPrefix={t('tmFiltStatusAria')} listboxLabel={t('tmFiltStatusListLabel')}
          onChange={value => props.onPurchaseStatus(value as DesktopPurchaseStatusFilter)} />
        {props.filtersDirty && <button type="button" className="field-rec-reset" onClick={props.onResetFilters}>
          <RotateCcw size={13} aria-hidden="true" />{t('commonReset')}</button>}
      </div>
      {props.diff !== 'all' && <p className="field-rec-filter-hint">{t('recMobUnrecordedNoteShort')}</p>}
    </div>
    {props.error && <p className="field-rec-sync-note" role="alert">
      <span>{props.error}</span>
      <button type="button" className="field-rec-link" onClick={props.onRetry}>{t('commonRetry')}</button>
    </p>}
    {props.commentSearchError && <p className="field-rec-sync-note" role="status">
      <span>{t('recCommentSearchUnavailable')}</span>
      <button type="button" className="field-rec-link" onClick={props.onRetryCommentSearch}>{t('commonRetry')}</button>
    </p>}
    {props.feedback && <p className={props.feedback.error ? 'task-management-inline-error' : 'task-management-success'}
      role={props.feedback.error ? 'alert' : 'status'}>{props.feedback.text}</p>}
    <div className="field-rec-list mobile-recon-list" aria-busy={props.loading || props.commentSearchLoading || undefined}>
      {!groups.length && <div className="mobile-recon-empty" role="status">
        <p>{props.emptyText}</p>
        {props.emptyAction && <button type="button" className="field-rec-share" onClick={props.emptyAction.onClick}>{props.emptyAction.label}</button>}
      </div>}
      {groups.map(group => {
        const anomalyLabel = localizeMobileAnomaly(group, locale, t);
        const anomaly = anomalyLabel && group.anomalies[0]
          ? <span className="field-rec-badge" data-tone={anomalyTones[group.anomalies[0]]}>{anomalyLabel}</span> : null;
        const groupTitle = groupBy === 'customer'
          ? (group.customerName ?? t('commonUnspecifiedCustomer'))
          : groupBy === 'runner'
            ? (group.buyerName ?? group.buyerId ?? t('recUnrecordedBuyer'))
            : displayCode(group.title);
        const label = groupBy === 'booth'
          ? t('recBoothGroupAria', { title: displayCode(group.title), suffix: group.boothName ? ' · ' + group.boothName : '' })
          : groupBy === 'runner'
            ? t('recRunnerGroupAria', { title: groupTitle })
            : t('recCustomerGroupAria', { title: groupTitle });
        const boothLoc = locale === 'zh-CN'
          ? (group.locationLabel ?? group.hallName)
          : ([group.dayNumber ? t('commonDayNumbered', { index: group.dayNumber }) : null, group.venueName?.trim() || null, group.hallName?.trim() || null]
            .filter(Boolean).join(' · ') || group.hallName);
        const clientCard = groupBy === 'customer' && group.customerKey ? props.clientCardByKey?.get(group.customerKey) : undefined;
        // Runners hash the same key as the runner settlement page, so each keeps one colour on both.
        const unknownBuyer = groupBy === 'runner' && !group.buyerId && !group.buyerName;
        const avatarTone = unknownBuyer ? undefined : clientCard?.tone
          ?? stableClientTone((groupBy === 'runner' ? group.buyerId ?? group.buyerName : group.customerKey) ?? group.key);
        const avatarInitial = clientCard?.initial ?? [...(groupBy === 'runner' ? group.buyerName ?? '' : groupTitle)][0] ?? '?';
        const gapSummary = clientCard && clientCard.shortageQty > 0 ? formatGapSummary(r, clientCard.gaps) : '';
        return <section key={group.key} className="field-rec-card" data-group-by={groupBy} aria-label={label}
          data-anomaly={group.hasAnomaly || undefined}>
          <div className="field-rec-card__head">
            {groupBy === 'booth' ? <div className="field-rec-card__id">
              <strong className="field-rec-card__code ui-mono">{displayCode(group.boothCode) || t('commonUnlocatedBooth')}</strong>
              <BoothInfoLink url={group.boothInfoUrl} label={group.boothName ?? displayCode(group.title)} className="field-rec-card__link" />
              {group.boothName && <span className="field-rec-card__name">{group.boothName}</span>}
              {boothLoc && <span className="field-rec-card__hall">{boothLoc}</span>}
            </div> : groupBy === 'runner' ? <div className="field-rec-card__id">
              <span className="rv2-avatar" data-tone={avatarTone} data-unknown={unknownBuyer || undefined} aria-hidden="true">{avatarInitial}</span>
              <strong className="field-rec-card__customer">{groupTitle}</strong>
              <span className="field-rec-count ui-mono">{t('recCountBoothsItems', { booths: group.boothCount, items: group.itemCount })}</span>
              {anomaly}
            </div> : <div className="field-rec-card__id">
              <span className="rv2-avatar" data-tone={avatarTone} aria-hidden="true">{avatarInitial}</span>
              <strong className="field-rec-card__customer">{groupTitle}</strong>
              {clientCard?.verified && <InkStamp />}
              <span className="field-rec-count ui-mono">
                {clientCard ? r('deckBoughtRatio', { got: clientCard.fulfilledQty, want: clientCard.requestedQty }) : t('recCountItems', { items: group.itemCount })}
              </span>
              {gapSummary ? <span className="rv2-gap" data-kind={clientCard!.gaps.short > 0 ? 'short' : 'open'}>{gapSummary}</span> : anomaly}
            </div>}
            <div className="field-rec-card__sum">
              <strong className="ui-mono">{ledgerMoney(group.actualMinor)}</strong>
              <Delta value={group.deltaMinor} />
              {groupBy === 'booth' && anomaly}
              {groupBy === 'customer' && <button type="button" className="field-rec-share" disabled={!loaded || !group.items.length}
                aria-label={t('recGenerateLongImageAria', { title: groupTitle })} onClick={() => props.onShareGroup(group.key)}>
                <ImageDown size={15} aria-hidden="true" />{t('recMobLongImageShort')}</button>}
            </div>
          </div>
          <div className="field-rec-card__rows" role="list">
            {group.items.map(line => <Row key={line.requestId} line={line} groupBy={groupBy} status={props.lineStatus(line)}
              confirmable={props.lineConfirmable(line)} confirming={props.confirmingId === line.requestId}
              blocked={props.confirmBlocked} open={props.openRequestId === line.requestId}
              error={props.confirmError?.requestId === line.requestId ? props.confirmError.text : undefined}
              onOpen={() => props.onOpenLine(line)} onConfirm={() => props.onConfirm(line)}
              onDismissError={props.onDismissConfirmError} />)}
          </div>
        </section>;
      })}
    </div>
  </div>;
}
