import { useId, type ReactNode } from 'react';
import { Boxes, CalendarCheck, ImageDown, ListTodo, LockKeyhole, RotateCcw, ShoppingBag } from 'lucide-react';
import {
  desktopPurchaseStatusFilters, desktopQueueKinds,
  type DesktopPurchaseStatusFilter, type DesktopQueueKind,
} from '../../lib/desktop-reconciliation.ts';
import { comparisonDiffLabels, type ComparisonDiffFilter } from '../../lib/comparison-filters.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { useTasksMessages, tasksPurchaseStatusLabel, tasksQueueKindLabel } from '../../i18n/tasks.ts';
import FilterPopoverSelect, { type FilterPopoverGroup, type FilterPopoverOption } from '../FilterPopoverSelect.tsx';
import ReconciliationCustomerSelect, { type ReconciliationCustomerOption } from '../ReconciliationCustomerSelect.tsx';
import { ReconciliationKpiStrip, type CustomKpiOption } from './ReconciliationKpiStrip.tsx';

const diffFilters: readonly ComparisonDiffFilter[] = ['all', 'diff-only', 'identical'];

export type ReconciliationTopbarProps = {
  loaded: boolean;
  kpiSlots: readonly string[];
  kpiCollapsed: boolean;
  kpiOptions: readonly CustomKpiOption[];
  isKpiCustomized: boolean;
  onSelectKpiSlot: (slotIndex: number, metricKey: string) => void;
  onReorderKpiSlots: (fromIndex: number, toIndex: number) => void;
  onRemoveKpiSlot: (metricKey: string) => void;
  onAddKpiSlot: (metricKey: string) => void;
  onCollapsedKpiChange: (collapsed: boolean) => void;
  onResetKpiSlots: () => void;
  showDayFilter: boolean;
  dayValue: string;
  dayOptions: FilterPopoverOption[];
  daySearchable: boolean;
  onDayChange: (value: string) => void;
  showHallFilter: boolean;
  selectedHalls: readonly string[];
  dayScopedCount: number;
  hallFilterGroups: readonly FilterPopoverGroup[];
  onHallsChange: (values: string[]) => void;
  memberFilter?: ReactNode;
  selectedCustomers: readonly string[];
  customerOptions: readonly ReconciliationCustomerOption[];
  baseScopedCount: number;
  onCustomersChange: (values: string[]) => void;
  diff: ComparisonDiffFilter;
  onDiffChange: (value: ComparisonDiffFilter) => void;
  filtersDirty: boolean;
  onResetFilters: () => void;
  allocationAvailable: boolean;
  pendingAllocationCount: number;
  onOpenAllocation: () => void;
  canShareVisible: boolean;
  onShareVisible: () => void;
  settlementBadge?: string;
  settlementBadgeFrozen: boolean;
  onOpenSettlement: () => void;
};

export function ReconciliationTopbar({
  loaded, kpiSlots, kpiCollapsed, kpiOptions, isKpiCustomized, onSelectKpiSlot, onReorderKpiSlots,
  onRemoveKpiSlot, onAddKpiSlot, onCollapsedKpiChange, onResetKpiSlots,
  showDayFilter, dayValue, dayOptions, daySearchable, onDayChange,
  showHallFilter, selectedHalls, dayScopedCount, hallFilterGroups, onHallsChange,
  memberFilter, selectedCustomers, customerOptions, baseScopedCount, onCustomersChange,
  diff, onDiffChange, filtersDirty, onResetFilters,
  allocationAvailable, pendingAllocationCount, onOpenAllocation,
  canShareVisible, onShareVisible, settlementBadge, settlementBadgeFrozen, onOpenSettlement,
}: ReconciliationTopbarProps) {
  const { locale, t } = useTasksMessages();
  const hallFilterId = useId();
  const dayFilterId = useId();
  const diffLabelFor = (value: ComparisonDiffFilter) => locale === 'zh-CN'
    ? comparisonDiffLabels[value]
    : value === 'all' ? t('enumDiffAll') : value === 'diff-only' ? t('enumDiffDifferent') : t('enumDiffSame');

  return (
    <header className="desktop-ledger-topbar desktop-ledger-surface">
      <ReconciliationKpiStrip
        ariaLabel={t('recOverviewAria')}
        loading={!loaded}
        activeKeys={kpiSlots}
        options={kpiOptions}
        isCustomized={isKpiCustomized}
        collapsed={kpiCollapsed}
        onSelectMetric={onSelectKpiSlot}
        onReorderMetrics={onReorderKpiSlots}
        onRemoveMetric={onRemoveKpiSlot}
        onAddMetric={onAddKpiSlot}
        onCollapsedChange={onCollapsedKpiChange}
        onReset={onResetKpiSlots}
      />
      <div className="desktop-ledger-toolbar" role="group" aria-label={t('recToolbarAria')}>
        <div className="desktop-ledger-toolbar-filters">
          {showDayFilter && <FilterPopoverSelect id={dayFilterId} variant="chip" scene="crisp" icon="calendar" className="desktop-ledger-day-filter"
            value={dayValue} allValue="all" allLabel={t('recAllEventDays')}
            options={dayOptions} searchable={daySearchable} ariaLabelPrefix={t('recDayFilterAria')}
            searchPlaceholder={t('recDaySearchPlaceholder')} searchAriaLabel={t('recDaySearchLabel')}
            listboxLabel={t('recDayListLabel')} emptySearchText={t('recDayEmpty')}
            onChange={onDayChange} />}
          {showHallFilter && <FilterPopoverSelect id={hallFilterId} multiple variant="chip" scene="crisp" icon="building"
            values={selectedHalls} allLabel={t('tmFiltAllHalls')} totalCount={dayScopedCount} groups={hallFilterGroups}
            ariaLabelPrefix={t('tmFiltHallAria')} searchPlaceholder={t('tmFiltHallSearchPlaceholder')} searchAriaLabel={t('tmFiltHallSearchLabel')}
            listboxLabel={t('tmFiltHallListLabel')} emptySearchText={t('tmFiltHallEmpty')}
            onChange={onHallsChange} />}
          {memberFilter}
          <ReconciliationCustomerSelect values={selectedCustomers} options={customerOptions} totalCount={baseScopedCount}
            onChange={onCustomersChange} />
          <SegmentedControl<ComparisonDiffFilter> className="desktop-ledger-diff-seg" data-diff={diff}
            value={diff} size="sm" scene="crisp" aria-label={t('recDiffAria')}
            onValueChange={onDiffChange}>
            {diffFilters.map(value => <SegmentedControlItem key={value} value={value}
              data-tone={value === 'diff-only' ? 'warn' : value === 'identical' ? 'ok' : undefined}>{diffLabelFor(value)}</SegmentedControlItem>)}
          </SegmentedControl>
          {filtersDirty && <button type="button" className="desktop-ledger-filter-reset" onClick={onResetFilters}>
            <RotateCcw size={12} aria-hidden="true" /><span>{t('commonReset')}</span>
          </button>}
        </div>
        <div className="desktop-ledger-toolbar-actions">
          {allocationAvailable && pendingAllocationCount > 0 && <button type="button" className="desktop-ledger-alloc-button"
            aria-haspopup="dialog" aria-label={t('recPendingAllocBtnTitle', { count: pendingAllocationCount })} onClick={onOpenAllocation}>
            <Boxes size={14} aria-hidden="true" /><span>{t('commonPendingAllocation')}</span>
            <span className="desktop-ledger-alloc-count ui-num" aria-hidden="true">{pendingAllocationCount}</span>
          </button>}
          <Button variant="secondary" size="sm" scene="crisp" className="desktop-ledger-share-btn" aria-haspopup="dialog"
            disabled={!canShareVisible} onClick={onShareVisible}>
            <ImageDown size={15} aria-hidden="true" /><span>{t('recGenerateLongImageBtn')}</span>
          </Button>
          <Button variant="tonal" size="sm" scene="crisp" className="desktop-ledger-settlement-button" aria-haspopup="dialog"
            onClick={onOpenSettlement}>
            <CalendarCheck size={15} aria-hidden="true" /><span>{t('recSettleByDayBtn')}</span>
            {settlementBadge && <span className="desktop-ledger-settlement-pill ui-num" data-frozen={settlementBadgeFrozen || undefined}>
              {settlementBadgeFrozen && <LockKeyhole size={11} aria-hidden="true" />}{settlementBadge}
            </span>}
          </Button>
        </div>
      </div>
      {diff !== 'all' && <p className="desktop-ledger-topbar-hint" data-diff={diff}>{t('recUnrecordedDiffNote')}</p>}
    </header>
  );
}

export type ReconciliationQueueSidebarProps = {
  loaded: boolean;
  kind: DesktopQueueKind;
  queueCounts: ReadonlyMap<DesktopQueueKind, number>;
  onChooseQueue: (kind: DesktopQueueKind) => void;
  purchaseStatus: DesktopPurchaseStatusFilter;
  purchaseStatusCounts: ReadonlyMap<DesktopPurchaseStatusFilter, number>;
  onChoosePurchaseStatus: (status: DesktopPurchaseStatusFilter) => void;
};

export function ReconciliationQueueSidebar({
  loaded, kind, queueCounts, onChooseQueue, purchaseStatus, purchaseStatusCounts, onChoosePurchaseStatus,
}: ReconciliationQueueSidebarProps) {
  const { locale, t } = useTasksMessages();
  return (
    <aside className="desktop-ledger-surface desktop-ledger-queue" aria-label={t('recTodoQueueAria')}>
      <section className="desktop-ledger-queue-section">
        <h2><ListTodo size={15} aria-hidden="true" />{t('recTodoQueueAria')}</h2>
        <div className="desktop-ledger-queue-list">
          {desktopQueueKinds.map(([key]) => <button key={key} type="button" data-kind={key} aria-pressed={key === kind} onClick={() => onChooseQueue(key)}>
            <span>{tasksQueueKindLabel(key, locale)}</span><strong className="ui-num">{loaded ? queueCounts.get(key) ?? 0 : '—'}</strong>
          </button>)}
        </div>
      </section>
      <hr className="desktop-ledger-queue-divider" aria-hidden="true" />
      <section className="desktop-ledger-queue-section desktop-ledger-queue-section--status">
        <div className="desktop-ledger-queue-section-head">
          <h2><ShoppingBag size={15} aria-hidden="true" />{t('tmFiltStatusLabel')}</h2>
          {purchaseStatus !== 'all' && <button type="button" className="desktop-ledger-queue-reset" onClick={() => onChoosePurchaseStatus('all')}>
            <RotateCcw size={11} aria-hidden="true" /><span>{t('commonReset')}</span>
          </button>}
        </div>
        <div className="desktop-ledger-queue-list desktop-ledger-queue-list--status">
          {desktopPurchaseStatusFilters.map(([key]) => <button key={key} type="button" data-status={key}
            aria-pressed={key === purchaseStatus} onClick={() => onChoosePurchaseStatus(key)}>
            <span className="desktop-ledger-queue-row-label">
              {key !== 'all' && <span className="desktop-ledger-queue-dot" aria-hidden="true" />}
              <span>{tasksPurchaseStatusLabel(key, locale)}</span>
            </span>
            <strong className="ui-num">{loaded ? purchaseStatusCounts.get(key) ?? 0 : '—'}</strong>
          </button>)}
        </div>
      </section>
    </aside>
  );
}
