import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown, ChevronRight, CircleCheck, CircleMinus, CircleX, LayoutGrid, RotateCcw, UserRound, Users, X,
} from 'lucide-react';
import { formatDeferralListDisplayName, useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import { useFieldV090Wave2Messages } from '../../i18n/field-v090-wave2.ts';
import DeferralListPills, { visibleDeferralPills, type DeferralPillItem } from './DeferralListPills.tsx';
import FieldAssigneePopover, { type FieldAssigneeOptions } from './FieldAssigneePopover.tsx';
import {
  FIELD_BOOTH_FILTER_STATUS_OPTIONS, countNonDeferralBoothFilters, isFieldBoothSharedFilterActive,
  normalizeFilterCustomerKey, sanitizeFieldBoothStatusFilter, toggleFieldBoothStatusFilter,
  type FieldBoothSharedFilter,
} from './field-booth-filter-engine.ts';
import { FieldCustomerFilterPicker, fieldCustomerLabel, type FieldCustomerOption } from './FieldBoothFilterPickers.tsx';
import './field-shared-booth-filter.css';

export type FieldBoothFilterChange = (update: (current: FieldBoothSharedFilter) => FieldBoothSharedFilter) => void;
type Collapse = { collapsed: boolean; onToggle: () => void; summary?: ReactNode };

export type FieldSharedBoothFilterSectionProps = {
  host: 'map' | 'tasks' | 'differences';
  filter: FieldBoothSharedFilter;
  onChange: FieldBoothFilterChange;
  collapse?: Collapse;
  onReset?: () => void;
  showReset?: boolean;
  /** Map only: the to-do dialog already shows these pills in its own header. */
  deferral?: {
    items: readonly DeferralPillItem[];
    onSelect: (key: string | null) => void;
    menuHost?: HTMLElement | null;
  };
  assignee?: FieldAssigneeOptions & { menuHost?: HTMLElement | null };
  customers?: { items: readonly FieldCustomerOption[]; onOpen: () => void };
  mapMatchCount?: number;
};

export function FieldBoothSectionTitle({ title, controls, collapse, count = 0 }: {
  title: string; controls: string; collapse?: Collapse;
  /** Active filters. Shown as a badge while collapsed, when the controls themselves are out of sight. */
  count?: number;
}) {
  const { t } = useFieldV090Messages();
  const badge = collapse?.collapsed && count > 0;
  return <h3 className="field-booth-heading">
    {collapse ? (
      <button
        type="button" className="field-booth-action field-booth-collapse whitespace-nowrap"
        aria-expanded={!collapse.collapsed} aria-controls={controls}
        aria-label={badge ? `${title} · ${t('boothFilterActive', { count })}` : title}
        onClick={collapse.onToggle}
      >
        <ChevronDown className="field-booth-chevron" size={16} aria-hidden="true" />
        <span className="field-booth-ellipsis">{title}</span>
        {badge && <span className="field-booth-count" aria-hidden="true">{count}</span>}
        {collapse.collapsed && collapse.summary && (
          <span className="field-booth-summary" aria-hidden="true">{collapse.summary}</span>
        )}
      </button>
    ) : title}
  </h3>;
}

const statusOptions = {
  all: [LayoutGrid, 'boothStatusAll'],
  partial: [CircleMinus, 'boothStatusPartial'],
  unavailable: [CircleX, 'boothStatusUnavailable'],
  purchased: [CircleCheck, 'boothStatusPurchased'],
} as const;

/** Include-only and multi-select. "All" means no status filter, which also covers booths nobody has bought from yet. */
function PurchaseStatuses({ filter, onChange }: Pick<FieldSharedBoothFilterSectionProps, 'filter' | 'onChange'>) {
  const { t } = useFieldV090Messages();
  const statuses = sanitizeFieldBoothStatusFilter(filter.statuses);
  return (
    <div className="field-booth-statuses" role="group" aria-label={t('filterStatusSection')}>
      {FIELD_BOOTH_FILTER_STATUS_OPTIONS.map(value => {
        const mode = value === 'all' ? (Object.keys(statuses).length ? 'off' : 'include') : statuses[value] ?? 'off';
        const [Icon, message] = statusOptions[value];
        return (
          <button
            key={value} type="button" className="field-booth-action field-booth-status whitespace-nowrap"
            data-value={value} data-mode={mode} aria-pressed={mode === 'include'}
            onClick={() => onChange(current => ({
              ...current, statuses: value === 'all' ? {} : toggleFieldBoothStatusFilter(current.statuses, value),
            }))}
          >
            <Icon size={13} aria-hidden="true" />
            <span>{t(message)}</span>
          </button>
        );
      })}
    </div>
  );
}

export function FieldSharedBoothFilterSection({
  host, filter, onChange, collapse, onReset, showReset, deferral, assignee, customers, mapMatchCount,
}: FieldSharedBoothFilterSectionProps) {
  const { t } = useFieldV090Messages();
  const { t: t2 } = useFieldV090Wave2Messages();
  const contentId = useId();
  const count = countNonDeferralBoothFilters(filter);
  const member = assignee?.members.find(item => item.id === filter.assigneeUserId);
  const assigneeName = member && member.id !== assignee?.selfId ? member.name : t('boothFilterMe');
  const selected = filter.customerNames;
  const key = selected[0];
  const customer = selected.length === 1 && customers
    ? customers.items.find(item => normalizeFilterCustomerKey(item.key) === normalizeFilterCustomerKey(key))
    : undefined;
  const customerName = selected.length === 0 ? t('boothFilterClientsAll')
    : selected.length === 1 ? fieldCustomerLabel(key, customer?.name, t('boothFilterClientNone'))
    : t('boothFilterClientsSelected', { count: selected.length });
  const hasRows = host !== 'differences' && Boolean(assignee || customers);

  return (
    <section className="field-booth-filter" data-ui-root="" data-host={host}>
      {/* Pills and reset are siblings of the collapse button: a button must not contain other buttons. */}
      <div className="field-booth-heading-row">
        <FieldBoothSectionTitle title={t('boothFilterTitle')} controls={contentId} collapse={collapse} count={count} />
        {host === 'map' && deferral && (
          <DeferralListPills
            items={visibleDeferralPills(deferral.items, filter.deferralListId)} activeKey={filter.deferralListId}
            slots={3} showNames={false} menuHost={deferral.menuHost} onSelect={deferral.onSelect}
          />
        )}
        {!collapse?.collapsed && onReset && (showReset ?? count > 0) && (
          <button
            type="button" className="field-booth-action field-booth-reset whitespace-nowrap"
            aria-label={t2('filterResetAria')}
            onClick={event => {
              // This button unmounts once nothing is filtered; keep keyboard focus in the same row.
              event.currentTarget.parentElement?.querySelector('button')?.focus({ preventScroll: true });
              onReset();
            }}
          >
            <RotateCcw size={16} aria-hidden="true" />
            <span>{t2('filterReset')}</span>
          </button>
        )}
      </div>
      <div id={contentId} hidden={collapse?.collapsed}>
        <PurchaseStatuses filter={filter} onChange={onChange} />
        {hasRows && <div className="field-booth-rows">
          {assignee && (
            <div className="field-booth-row" role="group" aria-label={t('boothFilterAssignee')}>
              <span className="field-booth-label"><UserRound size={15} aria-hidden="true" />{t('boothFilterAssignee')}</span>
              <FieldAssigneePopover
                {...assignee} selectedId={filter.assigneeUserId}
                onSelect={id => onChange(current => ({ ...current, assigneeUserId: id, assigneeEnabled: true }))}
              />
              <button
                type="button" className="field-booth-action field-booth-switch whitespace-nowrap"
                role="switch" aria-checked={filter.assigneeEnabled}
                aria-label={t('boothFilterAssigneeSwitchAria', { name: assigneeName })}
                onClick={() => onChange(current => ({ ...current, assigneeEnabled: !current.assigneeEnabled }))}
              >
                <span aria-hidden="true" />
              </button>
            </div>
          )}
          {customers && (
            <div className="field-booth-row" role="group" aria-label={t('boothFilterClients')}>
              <span className="field-booth-label"><Users size={15} aria-hidden="true" />{t('boothFilterClients')}</span>
              <button
                type="button" className="field-booth-action field-booth-choice whitespace-nowrap"
                data-picker="customers" title={customerName} onClick={customers.onOpen}
                aria-label={t('boothFilterClientsPickAria', { value: customerName })}
              >
                <span className="field-booth-ellipsis">{customerName}</span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
              {selected.length > 0 && (
                <button
                  type="button" className="field-booth-action field-booth-clear whitespace-nowrap"
                  aria-label={t('boothFilterClientsClearAria')}
                  onClick={() => onChange(current => ({ ...current, customerNames: [] }))}
                >
                  <span><X size={16} aria-hidden="true" /></span>
                </button>
              )}
            </div>
          )}
        </div>}
        {host === 'map' && mapMatchCount !== undefined && isFieldBoothSharedFilterActive(filter) && (
          <p className="field-booth-note" role="status">
            {mapMatchCount ? t('boothFilterMapMatched', { count: mapMatchCount }) : t('boothFilterMapNone')}
          </p>
        )}
      </div>
    </section>
  );
}

export default FieldSharedBoothFilterSection;

export type FieldBoothPanelOptions = {
  deferralPills?: readonly DeferralPillItem[];
  onSelectDeferral?: (key: string | null) => void;
  assigneeOptions?: FieldAssigneeOptions;
  customerOptions?: readonly FieldCustomerOption[];
};

type PanelProps = FieldBoothPanelOptions & {
  open: boolean;
  onClose: () => void;
  filter?: FieldBoothSharedFilter;
  onChange?: FieldBoothFilterChange;
  onReset?: () => void;
  statusOnly?: boolean;
};

/** Both dialogs keep the same panel mounted while the client picker covers it. */
export function useFieldBoothFilterPanel({
  open, onClose, filter, onChange, onReset, deferralPills, onSelectDeferral,
  assigneeOptions, customerOptions, statusOnly,
}: PanelProps) {
  const { t, locale } = useFieldV090Messages();
  const [view, setView] = useState<'customers' | null>(null);
  const [pickerEl, setPickerEl] = useState<HTMLElement | null>(null);
  const [kept, setKept] = useState<string | null>(null);
  const restore = useRef<HTMLButtonElement | null>(null);
  const panelRef = useCallback((node: HTMLDivElement | null) => {
    setPickerEl(node?.closest<HTMLElement>('.live-field-task-nav__picker') ?? null);
  }, []);
  const activeKey = filter?.deferralListId ?? null;
  const activeList = deferralPills?.find(item => item.key === activeKey);
  const memberId = filter?.assigneeUserId;
  const stale = !statusOnly && memberId && assigneeOptions && memberId !== assigneeOptions.selfId
    && !assigneeOptions.members.some(member => member.id === memberId);

  useEffect(() => {
    if (stale) onChange?.(current => current.assigneeUserId === memberId
      ? { ...current, assigneeUserId: null, assigneeEnabled: false } : current);
  }, [stale, memberId, onChange]);

  useLayoutEffect(() => {
    if (!open) {
      restore.current = null;
      setView(null);
    } else if (!view && restore.current) {
      restore.current.focus({ preventScroll: true });
      restore.current = null;
    }
  }, [open, view]);

  useEffect(() => {
    if (!open || kept !== activeKey) setKept(null);
    if (!kept) return;
    const timer = window.setTimeout(() => setKept(null), 3500);
    return () => window.clearTimeout(timer);
  }, [open, kept, activeKey]);

  function openCustomers() {
    restore.current = pickerEl?.querySelector<HTMLButtonElement>('[data-picker="customers"]') ?? null;
    setView('customers');
  }

  function change(update: Parameters<FieldBoothFilterChange>[0]) {
    setKept(null);
    onChange?.(update);
  }

  function reset() {
    if (onReset) onReset();
    else onChange?.(current => statusOnly ? { ...current, statuses: {} }
      : { ...current, statuses: {}, assigneeEnabled: false, customerNames: [] });
    setKept(activeKey);
  }

  function selectDeferral(key: string | null) {
    if (onSelectDeferral) onSelectDeferral(key);
    else change(current => ({ ...current, deferralListId: key }));
  }

  const assignee = assigneeOptions && { ...assigneeOptions, menuHost: pickerEl };
  const customers = customerOptions && { items: customerOptions, onOpen: openCustomers };
  const picker = filter && view === 'customers' && customerOptions ? (
    <FieldCustomerFilterPicker
      customers={customerOptions} selectedKeys={filter.customerNames} onBack={() => setView(null)} onClose={onClose}
      onChange={keys => change(current => ({ ...current, customerNames: keys }))}
    />
  ) : null;

  return {
    panelRef, pickerEl, picker, selectDeferral, reset,
    pickerTitle: picker && t('boothFilterClients'),
    resetHint: kept && kept === activeKey && t('boothFilterResetKept', {
      name: activeList?.displayName?.trim() || formatDeferralListDisplayName(activeList ?? { key: kept }, locale),
    }),
    section: { onChange: change, assignee, customers },
    /** Separate from `section`: only the map panel shows the pills next to the filter title. */
    deferral: deferralPills && { items: deferralPills, menuHost: pickerEl, onSelect: selectDeferral },
  };
}
