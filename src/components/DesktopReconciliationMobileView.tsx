import { useRef, type ReactNode } from 'react';
import { ChevronRight, ImageDown, Link2, LockKeyhole, ReceiptText, RotateCcw, Search, TriangleAlert, X } from 'lucide-react';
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
import { BoothInfoLink } from './FieldSettlementReview.tsx';
import FilterPopoverSelect, { type FilterPopoverGroup, type FilterPopoverOption } from './FilterPopoverSelect.tsx';
import ReconciliationCustomerSelect, { type ReconciliationCustomerOption } from './ReconciliationCustomerSelect.tsx';

type Tone = 'ok' | 'warn' | 'danger' | 'accent' | 'neutral' | 'muted';

const statusTones: Record<DesktopLedgerStatus, Tone> = {
  待分配: 'warn', 待补价: 'warn', 待记录: 'muted', 待核对: 'accent', 待确认补正: 'warn', 已核对: 'ok', 已结算: 'neutral',
};
const anomalyTones: Record<ReconciliationAnomalyKind, Tone> = {
  pending_allocation: 'warn', pending_correction: 'warn', pending_price: 'warn', pending_review: 'accent',
  shortage: 'warn', overbuy: 'accent', diff: 'warn', unrecorded: 'muted',
};
const diffFilters: readonly ComparisonDiffFilter[] = ['all', 'diff-only', 'identical'];
const purchaseOptions: FilterPopoverOption[] = desktopPurchaseStatusFilters
  .filter(([key]) => key !== 'all').map(([value, label]) => ({ value, label }));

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
  if (line.boothExpenseId) return <span className="field-rec-qty" data-diff="pending">摊位费</span>;
  const actual = line.proposal ? line.proposal.quantity : line.quantity;
  if (line.unallocatedItemId) {
    return <span className="field-rec-qty" data-diff="extra">未分配 · 实购 <b className="ui-mono">{actual ?? '—'}</b></span>;
  }
  if (line.boothPricing?.pendingAllocation) {
    return <span className="field-rec-qty" data-diff="shortage">待分配 · 原需 <b className="ui-mono">{line.quantityRequested}</b></span>;
  }
  const kind = reconciliationQuantityDiffKind(line.quantityRequested, actual);
  return <span className="field-rec-qty" data-diff={kind} aria-label={`原需 ${line.quantityRequested}，实买 ${actual ?? '待录'}`}>
    <b className="ui-mono">{line.quantityRequested}</b><span aria-hidden="true">→</span>
    <b className={actual === null ? undefined : 'ui-mono'}>{actual ?? '待录'}</b>
    {(line.proposal?.resultStatus ?? line.resultStatus) === 'partial' && <small>少货</small>}
  </span>;
}

function Row({ line, groupBy, status, confirmable, confirming, blocked, open, error, onOpen, onConfirm, onDismissError }: {
  line: ReconciliationLine; groupBy: ReconciliationGroupBy; status: DesktopLedgerStatus; confirmable: boolean;
  confirming: boolean; blocked: boolean; open: boolean; error?: string;
  onOpen: () => void; onConfirm: () => void; onDismissError: () => void;
}) {
  const customer = line.unallocatedItemId ? '未分配' : line.boothExpenseId ? '摊位费用' : line.customerName?.trim() || '未指定客户';
  const delta = reconciliationLineDelta(line.plannedMinor, line.actualMinor, line.correctionMinor);
  const action = line.proposal ? '确认补正' : '确认记录';
  return <div className="field-rec-row mobile-recon-row" role="listitem" data-tone={statusTones[status]} data-open={open || undefined}>
    <button type="button" className="field-rec-row__main" aria-haspopup="dialog"
      aria-label={`${line.boothCode || '未定位摊位'} ${line.itemName.trim() || '纯摊位任务'}，${customer}，${status}`} onClick={onOpen}>
      <span className="field-rec-row__line">
        {groupBy === 'customer' && <span className="field-rec-chip field-rec-chip--booth ui-mono">{line.boothCode || '—'}</span>}
        <strong className="field-rec-row__name">{line.itemName.trim() || '纯摊位任务'}</strong>
        {groupBy === 'booth' && <span className="field-rec-chip"
          data-tone={line.unallocatedItemId || !line.customerName?.trim() ? 'warn' : undefined}>{customer}</span>}
        <span className="field-rec-status" data-tone={statusTones[status]}>{status}</span>
      </span>
      <span className="field-rec-row__line field-rec-row__line--figures">
        <Quantity line={line} />
        {line.buyerName && <span className="mobile-recon-row__buyer">{line.buyerName}</span>}
        <span className="field-rec-row__amount ui-mono">{ledgerMoney(line.actualMinor)}</span>
        <Delta value={delta} />
      </span>
    </button>
    {groupBy === 'customer' && line.boothInfoUrl && <BoothInfoLink url={line.boothInfoUrl} label={line.boothName ?? line.boothCode}
      className="field-rec-row__link" />}
    {confirmable && <button type="button" className="field-rec-row__confirm" disabled={blocked || confirming}
      aria-busy={confirming || undefined} aria-label={`${action}：${line.boothCode} ${line.itemName.trim() || '纯摊位任务'}`}
      onClick={event => { event.stopPropagation(); onConfirm(); }}>{confirming ? '…' : '确认'}</button>}
    {error && <p className="field-rec-row__error" role="alert">
      <span>{error}</span>
      {confirmable && <button type="button" className="field-rec-link" disabled={blocked} onClick={onConfirm}>重试</button>}
      <button type="button" className="field-rec-icon-button" aria-label="关闭提示" onClick={onDismissError}><X size={14} aria-hidden="true" /></button>
    </p>}
  </div>;
}

/** Phone layout of the management comparison page: the live field card language plus the management-only entries. */
export default function DesktopReconciliationMobileView(props: DesktopReconciliationMobileViewProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const { groups, groupBy, metrics, loaded } = props;
  const metricPills: { key: string; label: string; value: number; tone: Tone; active: boolean; onClick: () => void }[] = [
    { key: 'missing', label: '待记录', value: metrics.unrecorded, tone: 'accent', active: props.kind === 'missing',
      onClick: () => props.onQueue(props.kind === 'missing' ? 'all' : 'missing') },
    { key: 'price', label: '待补价', value: metrics.pendingPrice, tone: 'warn', active: props.kind === 'price',
      onClick: () => props.onQueue(props.kind === 'price' ? 'all' : 'price') },
    { key: 'diff', label: '有差异', value: metrics.diff, tone: 'warn', active: props.diff === 'diff-only',
      onClick: () => props.onDiff(props.diff === 'diff-only' ? 'all' : 'diff-only') },
  ];

  return <div className="field-rec mobile-recon" data-group-by={groupBy}>
    <div className="field-rec-head">
      <section className="mobile-recon-summary" aria-label="对照概览">
        <div className="mobile-recon-summary__total" role="status" aria-live="polite">
          <span className="mobile-recon-summary__eyebrow">实付合计</span>
          <strong className="mobile-recon-summary__amount ui-mono">{loaded ? ledgerMoney(props.actualMinor) : '—'}</strong>
          <span className="field-rec-topbar__tag">{props.scopeLabel}</span>
          <span className="field-rec-topbar__tag" data-scoped="">{props.countLabel}</span>
        </div>
        <div className="mobile-recon-metrics" role="group" aria-label="快速筛选">
          {metricPills.map(pill => <button type="button" key={pill.key} className="field-rec-metric mobile-recon-metric"
            data-tone={pill.value ? pill.tone : 'idle'} aria-pressed={pill.active} data-active={pill.active || undefined}
            disabled={!loaded} onClick={pill.onClick}>
            {pill.label} <b className="ui-mono">{loaded ? pill.value : '—'}</b>
          </button>)}
        </div>
        <div className="mobile-recon-actions" data-portal={props.onOpenPortalLinks ? '' : undefined}>
          <button type="button" className="field-rec-action" disabled={!props.canShare} aria-haspopup="dialog"
            onClick={props.onShareVisible}><ImageDown size={16} aria-hidden="true" />长图</button>
          {props.onOpenPortalLinks && <button type="button" className="field-rec-action" aria-haspopup="dialog"
            onClick={props.onOpenPortalLinks}><Link2 size={16} aria-hidden="true" />核对链接</button>}
          <button type="button" className="field-rec-action field-rec-action--primary mobile-recon-settle" aria-haspopup="dialog"
            onClick={props.onOpenSettlement}>
            <ReceiptText size={16} aria-hidden="true" /><span>按日结算</span>
            {props.settlementBadge && <span className="mobile-recon-settle__badge ui-num" data-frozen={props.settlementBadgeFrozen || undefined}>
              {props.settlementBadgeFrozen && <LockKeyhole size={11} aria-hidden="true" />}{props.settlementBadge}
            </span>}
          </button>
        </div>
      </section>
      {props.onOpenAllocation && props.pendingAllocationCount > 0 && <button type="button" className="field-rec-alloc-strip"
        aria-haspopup="dialog" onClick={props.onOpenAllocation}>
        <TriangleAlert size={16} aria-hidden="true" />
        <span className="field-rec-alloc-strip__text">有 <b className="ui-mono">{props.pendingAllocationCount}</b> 笔少买/整摊商品待分配</span>
        <span className="field-rec-alloc-strip__go">去分配<ChevronRight size={16} aria-hidden="true" /></span>
      </button>}
      <div className="mobile-recon-search">
        <Search size={16} aria-hidden="true" />
        <input ref={searchRef} type="search" aria-label="搜索账目" placeholder="搜索摊位、社团、商品或评论" value={props.query}
          maxLength={180} enterKeyHint="search" onChange={event => props.onQueryChange(event.target.value)} />
        {props.query && <button type="button" className="mobile-recon-search__clear" aria-label="清除搜索" onClick={() => {
          props.onQueryChange('');
          searchRef.current?.focus();
        }}><X size={15} aria-hidden="true" /></button>}
      </div>
      <div className="mobile-recon-queues" role="group" aria-label="待办队列">
        {desktopQueueKinds.map(([key, label]) => <button type="button" key={key} data-kind={key} aria-pressed={key === props.kind}
          onClick={() => props.onQueue(key)}>
          <span>{label}</span><b className="ui-mono">{loaded ? props.queueCounts.get(key) ?? 0 : '—'}</b>
        </button>)}
      </div>
      <div className="field-rec-filter-bar" role="toolbar" aria-label="对照分组与筛选">
        <div className="field-rec-seg" role="group" aria-label="分组方式">
          {reconciliationGroupByOptions.map(([value, label]) => <button type="button" key={value} aria-pressed={groupBy === value}
            data-active={groupBy === value || undefined} onClick={() => props.onGroupBy(value)}>{label}</button>)}
        </div>
        {props.dayFilter && <FilterPopoverSelect variant="chip" scene="expressive" icon="calendar" allLabel="全部活动日"
          value={props.dayFilter.value} allValue={props.dayFilter.allValue} options={props.dayFilter.options}
          ariaLabelPrefix="按活动日筛选" listboxLabel="活动日列表" onChange={props.dayFilter.onChange} />}
        {props.hallFilter && <FilterPopoverSelect multiple variant="chip" scene="expressive" icon="building" allLabel="全部展厅"
          values={props.hallFilter.values} groups={props.hallFilter.groups} totalCount={props.hallFilter.totalCount}
          ariaLabelPrefix="按会场或展厅筛选" listboxLabel="会场与展厅列表" searchPlaceholder="搜索会场或展厅…"
          onChange={props.hallFilter.onChange} />}
        {props.memberFilter}
        <ReconciliationCustomerSelect values={props.customerFilter.values} options={props.customerFilter.options}
          totalCount={props.customerFilter.totalCount} onChange={props.customerFilter.onChange} />
        <div className="field-rec-seg field-rec-seg--diff" role="group" aria-label="与原需求的差异">
          {diffFilters.map(value => <button type="button" key={value} aria-pressed={props.diff === value}
            data-active={props.diff === value || undefined}
            data-tone={value === 'diff-only' ? 'warn' : value === 'identical' ? 'ok' : undefined}
            onClick={() => props.onDiff(value)}>{comparisonDiffLabels[value]}</button>)}
        </div>
        <FilterPopoverSelect variant="chip" scene="expressive" icon="status" allLabel="全部状态" value={props.purchaseStatus}
          allValue="all" options={purchaseOptions} ariaLabelPrefix="按购买状态筛选" listboxLabel="购买状态列表"
          onChange={value => props.onPurchaseStatus(value as DesktopPurchaseStatusFilter)} />
        {props.filtersDirty && <button type="button" className="field-rec-reset" onClick={props.onResetFilters}>
          <RotateCcw size={13} aria-hidden="true" />重置</button>}
      </div>
      {props.diff !== 'all' && <p className="field-rec-filter-hint">未记录项仅在「全部」中显示</p>}
    </div>
    {props.error && <p className="field-rec-sync-note" role="alert">
      <span>{props.error}</span>
      <button type="button" className="field-rec-link" onClick={props.onRetry}>重试</button>
    </p>}
    {props.commentSearchError && <p className="field-rec-sync-note" role="status">
      <span>评论搜索暂不可用。</span>
      <button type="button" className="field-rec-link" onClick={props.onRetryCommentSearch}>重试</button>
    </p>}
    {props.feedback && <p className={props.feedback.error ? 'task-management-inline-error' : 'task-management-success'}
      role={props.feedback.error ? 'alert' : 'status'}>{props.feedback.text}</p>}
    <div className="field-rec-list mobile-recon-list" aria-busy={props.loading || props.commentSearchLoading || undefined}>
      {!groups.length && <div className="mobile-recon-empty" role="status">
        <p>{props.emptyText}</p>
        {props.emptyAction && <button type="button" className="field-rec-share" onClick={props.emptyAction.onClick}>{props.emptyAction.label}</button>}
      </div>}
      {groups.map(group => {
        const anomaly = group.primaryAnomalyLabel && group.anomalies[0]
          ? <span className="field-rec-badge" data-tone={anomalyTones[group.anomalies[0]]}>{group.primaryAnomalyLabel}</span> : null;
        const label = groupBy === 'booth' ? `摊位 ${group.title}${group.boothName ? ' · ' + group.boothName : ''}` : `客户 ${group.title}`;
        return <section key={group.key} className="field-rec-card" data-group-by={groupBy} aria-label={label}
          data-anomaly={group.hasAnomaly || undefined}>
          <div className="field-rec-card__head">
            {groupBy === 'booth' ? <div className="field-rec-card__id">
              <strong className="field-rec-card__code ui-mono">{group.boothCode ?? '未定位摊位'}</strong>
              <BoothInfoLink url={group.boothInfoUrl} label={group.boothName ?? group.title} className="field-rec-card__link" />
              {group.boothName && <span className="field-rec-card__name">{group.boothName}</span>}
              {(group.locationLabel ?? group.hallName) && <span className="field-rec-card__hall">{group.locationLabel ?? group.hallName}</span>}
            </div> : <div className="field-rec-card__id">
              <strong className="field-rec-card__customer">{group.title}</strong>
              <span className="field-rec-count ui-mono">{group.itemCount} 项</span>
              {anomaly}
            </div>}
            <div className="field-rec-card__sum">
              <strong className="ui-mono">{ledgerMoney(group.actualMinor)}</strong>
              <Delta value={group.deltaMinor} />
              {groupBy === 'booth' && anomaly}
              {groupBy === 'customer' && <button type="button" className="field-rec-share" disabled={!loaded || !group.items.length}
                aria-label={`生成 ${group.title} 的总结长图`} onClick={() => props.onShareGroup(group.key)}>
                <ImageDown size={15} aria-hidden="true" />长图</button>}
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
