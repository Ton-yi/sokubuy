import type { ReactNode } from 'react';
import { LayoutGrid, Rows3, Search, SearchX, X } from 'lucide-react';
import {
  collectAvailableMonthsForYear,
  collectAvailableYears,
  reconcileDateFilter,
  UX_LAB_STATUS_ORDER,
} from '../../lib/ux-lab-domain.ts';
import type { D1FilterState, UxLabEvent, UxLabEventStatus } from '../../lib/ux-lab-types.ts';
import { D1EventCard } from './D1EventCard.tsx';
import { EMPTY_D1_FILTER, useD1, type D1ViewMode } from './d1-model.ts';
import { statusMessageKey, useUxLabI18n } from './i18n.ts';

/** 16:9 grid ↔ 9:16 phone list switch, synced through the D1 context. */
export function ViewToggle({ compact = false }: { compact?: boolean }) {
  const { viewMode, setViewMode } = useD1();
  const { t } = useUxLabI18n();
  const items: { mode: D1ViewMode; label: string; short: string; icon: ReactNode }[] = [
    { mode: 'grid', label: t('d1.view.grid'), short: t('d1.view.gridShort'), icon: <LayoutGrid size={15} aria-hidden="true" /> },
    { mode: 'list', label: t('d1.view.list'), short: t('d1.view.listShort'), icon: <Rows3 size={15} aria-hidden="true" /> },
  ];
  return (
    <div className="ux-seg ux-view-toggle" role="group" aria-label={t('d1.lab.preview')}>
      {items.map(item => (
        <button
          key={item.mode}
          type="button"
          aria-pressed={viewMode === item.mode}
          aria-label={compact ? item.label : undefined}
          title={item.label}
          onClick={() => setViewMode(item.mode)}
        >
          {item.icon}
          {compact ? null : <span>{item.short}</span>}
        </button>
      ))}
    </div>
  );
}

export interface D1FilterFieldsProps {
  filter: D1FilterState;
  onChange: (next: D1FilterState) => void;
  showSearch?: boolean;
}

/** Year → month progressive chips, multi-status chips and keyword search. */
export function D1FilterFields({ filter, onChange, showSearch = true }: D1FilterFieldsProps) {
  const { events } = useD1();
  const { t } = useUxLabI18n();
  const years = collectAvailableYears(events);
  const months = collectAvailableMonthsForYear(events, filter.year);
  const setDate = (year: number | null, month: number | null) =>
    onChange({ ...filter, ...reconcileDateFilter(events, { year, month }) });
  const toggleStatus = (status: UxLabEventStatus) =>
    onChange({
      ...filter,
      statuses: filter.statuses.includes(status)
        ? filter.statuses.filter(item => item !== status)
        : [...filter.statuses, status],
    });

  return (
    <div className="ux-ff">
      <div className="ux-ff-row">
        <span className="ux-label">{t('d1.filter.year')}</span>
        <div className="ux-chips">
          <button type="button" className="ux-chip" aria-pressed={filter.year === null} onClick={() => setDate(null, null)}>
            {t('d1.filter.allYears')}
          </button>
          {years.map(year => (
            <button
              key={year}
              type="button"
              className="ux-chip"
              aria-pressed={filter.year === year}
              onClick={() => setDate(filter.year === year ? null : year, null)}
            >
              {t('d1.filter.yearSuffix', { year })}
            </button>
          ))}
        </div>
      </div>
      <div className="ux-ff-row" data-state={filter.year === null ? 'locked' : 'open'}>
        <span className="ux-label">{t('d1.filter.month')}</span>
        {filter.year === null ? (
          <p className="ux-ff-hint">{t('d1.filter.monthHint')}</p>
        ) : (
          <div className="ux-chips ux-ff-reveal" key={filter.year}>
            <button type="button" className="ux-chip" aria-pressed={filter.month === null} onClick={() => setDate(filter.year, null)}>
              {t('d1.filter.allMonths')}
            </button>
            {months.map(month => (
              <button
                key={month}
                type="button"
                className="ux-chip"
                aria-pressed={filter.month === month}
                onClick={() => setDate(filter.year, filter.month === month ? null : month)}
              >
                {t('d1.filter.monthSuffix', { month })}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="ux-ff-row">
        <span className="ux-label">{t('d1.filter.status')}</span>
        <div className="ux-chips">
          {UX_LAB_STATUS_ORDER.map(status => (
            <button
              key={status}
              type="button"
              className="ux-chip"
              aria-pressed={filter.statuses.includes(status)}
              onClick={() => toggleStatus(status)}
            >
              <span className="ux-dot" data-status={status} aria-hidden="true" />
              {t(statusMessageKey(status))}
            </button>
          ))}
        </div>
      </div>
      {showSearch ? <SearchField value={filter.query} onChange={query => onChange({ ...filter, query })} /> : null}
    </div>
  );
}

export function SearchField({ value, onChange, className }: { value: string; onChange: (next: string) => void; className?: string }) {
  const { t } = useUxLabI18n();
  return (
    <label className={['ux-search', className].filter(Boolean).join(' ')}>
      <Search size={15} aria-hidden="true" />
      <span className="ux-visually-hidden">{t('d1.filter.searchPlaceholder')}</span>
      <input
        className="ux-input"
        type="search"
        value={value}
        placeholder={t('d1.filter.searchPlaceholder')}
        onChange={event => onChange(event.target.value)}
      />
    </label>
  );
}

/** Collapsed summary: each active condition is a removable tag. */
export function ActiveFilterTags({ filter, onChange }: { filter: D1FilterState; onChange: (next: D1FilterState) => void }) {
  const { t } = useUxLabI18n();
  const tags: { key: string; label: string; next: D1FilterState }[] = [];
  if (filter.year !== null) {
    tags.push({ key: 'year', label: t('d1.filter.yearSuffix', { year: filter.year }), next: { ...filter, year: null, month: null } });
  }
  if (filter.month !== null) {
    tags.push({ key: 'month', label: t('d1.filter.monthSuffix', { month: filter.month }), next: { ...filter, month: null } });
  }
  for (const status of filter.statuses) {
    tags.push({
      key: status,
      label: t(statusMessageKey(status)),
      next: { ...filter, statuses: filter.statuses.filter(item => item !== status) },
    });
  }
  const query = filter.query.trim();
  if (query) tags.push({ key: 'query', label: `「${query}」`, next: { ...filter, query: '' } });
  if (tags.length === 0) return null;

  return (
    <div className="ux-tags" aria-label={t('d1.filter.activeCount', { count: tags.length })}>
      {tags.map(tag => (
        <button key={tag.key} type="button" className="ux-tag" onClick={() => onChange(tag.next)}>
          <span>{tag.label}</span>
          <X size={13} aria-hidden="true" />
        </button>
      ))}
      {tags.length > 1 ? (
        <button
          type="button"
          className="ux-btn ux-btn--ghost"
          onClick={() => onChange({ ...EMPTY_D1_FILTER, folderId: filter.folderId })}
        >
          {t('d1.filter.clear')}
        </button>
      ) : null}
    </div>
  );
}

export interface EventCollectionProps {
  events: readonly UxLabEvent[];
  batchMode?: boolean;
  selectedIds?: readonly string[];
  onToggleSelect?: (eventId: string) => void;
  /** Extra cells rendered in the same grid / list before events (e.g. folder cards). */
  leading?: ReactNode;
}

export function EventCollection({ events, batchMode = false, selectedIds, onToggleSelect, leading }: EventCollectionProps) {
  const { viewMode } = useD1();
  return (
    <div className={viewMode === 'grid' ? 'ux-grid' : 'ux-list'} data-view={viewMode}>
      {leading}
      {events.map(event => (
        <D1EventCard
          key={event.id}
          event={event}
          viewMode={viewMode}
          batchMode={batchMode}
          selected={selectedIds?.includes(event.id) ?? false}
          onToggleSelect={onToggleSelect}
        />
      ))}
    </div>
  );
}

export function EmptyState() {
  const { t } = useUxLabI18n();
  return (
    <div className="ux-empty" role="note">
      <SearchX size={22} aria-hidden="true" />
      <strong>{t('d1.folder.empty')}</strong>
      <span>{t('d1.folder.emptyHint')}</span>
    </div>
  );
}

export function ResultCount({ count }: { count: number }) {
  const { t } = useUxLabI18n();
  return <span className="ux-result ux-num">{t('d1.filter.resultCount', { count })}</span>;
}
