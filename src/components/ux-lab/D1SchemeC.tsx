import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock, CalendarRange, ChevronsUpDown, FolderInput, FunnelX, Inbox, Layers, PencilLine, Search, SearchX, Trash2, X,
} from 'lucide-react';
import {
  buildD1TimelineProjection, collectAvailableMonthsForYear, collectAvailableYears, filterD1Events, reconcileDateFilter,
  UX_LAB_STATUS_ORDER,
} from '../../lib/ux-lab-domain.ts';
import type { D1FilterState } from '../../lib/ux-lab-types.ts';
import { ActiveFilterTags, D1FilterFields, EmptyState, EventCollection, ResultCount, SearchField } from './D1Controls.tsx';
import { D1FolderIcon } from './D1FolderIcon.tsx';
import { D1FolderTree } from './D1FolderTree.tsx';
import { EventArtwork } from './EventArtwork.tsx';
import { UxSheet } from './UxSheet.tsx';
import { countActiveFilters, EMPTY_D1_FILTER, useD1, type D1FolderSelection } from './d1-model.ts';
import { formatLocalizedDateRange, statusMessageKey, useUxLabI18n } from './i18n.ts';

/** Flat grid / list ⇄ sticky year / month timeline. `compact` is the icon-only phone top-bar variant. */
function TimelineToggle({ on, onToggle, compact = false }: { on: boolean; onToggle: () => void; compact?: boolean }) {
  const { t } = useUxLabI18n();
  return (
    <button type="button" className={compact ? 'ux-btn ux-btn--icon ux-c-micon' : 'ux-btn ux-c-q-timeline'} aria-pressed={on}
      aria-label={compact ? t('d1.view.timeline') : undefined}
      title={compact ? t('d1.view.timeline') : t(on ? 'd1.view.timelineOn' : 'd1.view.timelineOff')} onClick={onToggle}>
      <CalendarClock size={compact ? 18 : 15} aria-hidden="true" />
      {compact ? null : <span>{t('d1.view.timeline')}</span>}
    </button>
  );
}

interface QuickFilterBarProps {
  filter: D1FilterState;
  onChange: (next: D1FilterState) => void;
  timelineMode: boolean;
  onToggleTimeline: () => void;
}

/** Desktop composite strip: search + clear icon, year/month selects, dense status toggles, timeline toggle. */
function QuickFilterBar({ filter, onChange, timelineMode, onToggleTimeline }: QuickFilterBarProps) {
  const { events } = useD1();
  const { t } = useUxLabI18n();
  const years = collectAvailableYears(events);
  const months = collectAvailableMonthsForYear(events, filter.year);
  const activeCount = countActiveFilters(filter);
  const setDate = (year: number | null, month: number | null) =>
    onChange({ ...filter, ...reconcileDateFilter(events, { year, month }) });
  const parse = (raw: string) => (raw ? Number.parseInt(raw, 10) : null);

  return (
    <div className="ux-c-quick" role="group" aria-label={t('d1.filter.composite')}>
      <div className="ux-c-q-searchwrap">
        <SearchField className="ux-c-q-search" value={filter.query} onChange={query => onChange({ ...filter, query })} />
        <button type="button" className="ux-btn ux-btn--ghost ux-btn--icon ux-c-q-clear" disabled={activeCount === 0}
          data-active={activeCount > 0 ? 'true' : 'false'} aria-label={t('d1.filter.clear')} title={t('d1.filter.clear')}
          onClick={() => onChange(EMPTY_D1_FILTER)}>
          <FunnelX size={16} aria-hidden="true" />
        </button>
      </div>
      <select className="ux-input ux-c-q-select" aria-label={t('d1.filter.year')}
        value={filter.year === null ? '' : String(filter.year)} onChange={event => setDate(parse(event.target.value), null)}>
        <option value="">{t('d1.filter.allYears')}</option>
        {years.map(year => <option key={year} value={year}>{t('d1.filter.yearSuffix', { year })}</option>)}
      </select>
      <select className="ux-input ux-c-q-select" aria-label={t('d1.filter.month')}
        title={filter.year === null ? t('d1.filter.monthHint') : undefined} disabled={filter.year === null}
        value={filter.month === null ? '' : String(filter.month)} onChange={event => setDate(filter.year, parse(event.target.value))}>
        <option value="">{t('d1.filter.allMonths')}</option>
        {months.map(month => <option key={month} value={month}>{t('d1.filter.monthSuffix', { month })}</option>)}
      </select>
      <div className="ux-c-q-status" role="group" aria-label={t('d1.filter.status')}>
        {UX_LAB_STATUS_ORDER.map(status => {
          const on = filter.statuses.includes(status);
          const statuses = on ? filter.statuses.filter(item => item !== status) : [...filter.statuses, status];
          return (
            <button key={status} type="button" className="ux-chip ux-chip--dense" aria-pressed={on} onClick={() => onChange({ ...filter, statuses })}>
              <span className="ux-dot" data-status={status} aria-hidden="true" />
              {t(statusMessageKey(status))}
            </button>
          );
        })}
      </div>
      <TimelineToggle on={timelineMode} onToggle={onToggleTimeline} />
    </div>
  );
}

export interface D1SchemeCProps {
  /** Start in the year / month timeline (remembered preference, or a legacy `scheme=b` deep link). */
  initialTimeline?: boolean;
  /** Reports toggles so the preference survives the remount on team / scope switches. */
  onTimelineChange?: (timeline: boolean) => void;
}

/**
 * Finalized D1 directory. Desktop (>= 900px): resident folder tree + composite quick-filter strip.
 * Phones: one compact top bar (folder picker · timeline · inline search · filter drawer); the folder
 * tree and the year / month / status filters each live in a swipe-dismissable bottom drawer.
 */
export function D1SchemeC({ initialTimeline = false, onTimelineChange }: D1SchemeCProps) {
  const { events, folders, assign, requestFolder } = useD1();
  const { t, locale } = useUxLabI18n();
  const [selection, setSelection] = useState<D1FolderSelection>(null);
  const [filter, setFilter] = useState<D1FilterState>(EMPTY_D1_FILTER);
  const [timelineMode, setTimelineMode] = useState<boolean>(initialTimeline);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchWasOpen = useRef(false);

  useEffect(() => {
    // Focus follows the inline search: into the field on open, back to the search icon on collapse.
    if (mobileSearchOpen) searchWrapRef.current?.querySelector('input')?.focus();
    else if (searchWasOpen.current) searchButtonRef.current?.focus();
    searchWasOpen.current = mobileSearchOpen;
  }, [mobileSearchOpen]);

  const validSelection: D1FolderSelection =
    selection && selection !== '__unfiled__' && !folders.some(folder => folder.id === selection) ? null : selection;
  const currentFolder = validSelection && validSelection !== '__unfiled__'
    ? folders.find(folder => folder.id === validSelection) ?? null
    : null;
  const filtered = useMemo(
    () => filterD1Events(events, folders, { ...filter, folderId: validSelection }),
    [events, folders, filter, validSelection],
  );
  const unfiled = useMemo(
    () => filterD1Events(events, folders, { ...EMPTY_D1_FILTER, folderId: '__unfiled__' }),
    [events, folders],
  );
  const projection = useMemo(() => buildD1TimelineProjection(filtered, timelineMode), [filtered, timelineMode]);
  // The phone drawer owns year / month / status only; the query has its own top-bar control.
  const drawerCount = countActiveFilters({ ...filter, query: '' });
  const setQuery = (query: string) => setFilter(prev => ({ ...prev, query }));
  const toggleTimeline = () => {
    const next = !timelineMode;
    setTimelineMode(next);
    onTimelineChange?.(next);
  };
  const selectionLabel = validSelection === null
    ? t('d1.folder.all')
    : validSelection === '__unfiled__' ? t('d1.folder.unfiled') : (currentFolder ? currentFolder.name : '');
  const selectionIcon = validSelection === null
    ? <Layers size={17} aria-hidden="true" />
    : validSelection === '__unfiled__'
      ? <Inbox size={17} aria-hidden="true" />
      : <D1FolderIcon icon={currentFolder?.icon} tone={currentFolder ? currentFolder.colorTone : 'pine'} size={17} />;

  return (
    <div className="ux-c">
      <aside className="ux-c-side">
        <D1FolderTree selected={validSelection} onSelect={setSelection} actions="hover" allCount={events.length} unfiledCount={unfiled.length} />
      </aside>

      <div className="ux-c-main">
        <div
          className="ux-c-mbar"
          data-search={mobileSearchOpen ? 'open' : 'closed'}
          onKeyDown={event => {
            if (mobileSearchOpen && event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              setMobileSearchOpen(false);
            }
          }}
        >
          {mobileSearchOpen ? (
            <>
              <div ref={searchWrapRef} className="ux-c-msearch">
                <SearchField value={filter.query} onChange={setQuery} />
              </div>
              {filter.query.length > 0 ? (
                <button type="button" className="ux-btn ux-btn--ghost ux-btn--icon ux-c-micon" aria-label={t('d1.search.clear')}
                  title={t('d1.search.clear')} onClick={() => { setQuery(''); setMobileSearchOpen(false); }}>
                  <SearchX size={18} aria-hidden="true" />
                </button>
              ) : null}
              <button type="button" className="ux-btn ux-btn--ghost ux-btn--icon ux-c-micon" aria-label={t('d1.search.close')}
                title={t('d1.search.close')} onClick={() => setMobileSearchOpen(false)}>
                <X size={18} aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              <button type="button" className="ux-btn ux-c-picker" aria-haspopup="dialog" onClick={() => setDrawerOpen(true)}>
                {selectionIcon}
                <span className="ux-c-picker-text">
                  <small>{t('d1.folder.currentSelector')}</small>
                  <strong>{selectionLabel}</strong>
                </span>
                <ChevronsUpDown size={15} aria-hidden="true" />
              </button>
              <TimelineToggle compact on={timelineMode} onToggle={toggleTimeline} />
              <button ref={searchButtonRef} type="button" className="ux-btn ux-btn--icon ux-c-micon" aria-expanded={false}
                data-has-query={filter.query.trim() ? 'true' : 'false'} aria-label={t('d1.search.open')}
                title={t('d1.search.open')} onClick={() => setMobileSearchOpen(true)}>
                <Search size={18} aria-hidden="true" />
              </button>
              <button type="button" className="ux-btn ux-c-mfilter" aria-haspopup="dialog" onClick={() => setFilterOpen(true)}>
                <CalendarRange size={15} aria-hidden="true" />
                <span className="ux-c-mfilter-label">{t('d1.filter.composite')}</span>
                {drawerCount > 0 ? <span className="ux-count">{drawerCount}</span> : null}
              </button>
            </>
          )}
        </div>
        <div className="ux-c-mtags"><ActiveFilterTags filter={filter} onChange={setFilter} /></div>

        <QuickFilterBar filter={filter} onChange={setFilter} timelineMode={timelineMode} onToggleTimeline={toggleTimeline} />

        <div className="ux-c-head">
          <h3 className="ux-c-title">{selectionIcon}<span>{selectionLabel}</span></h3>
          <ResultCount count={filtered.length} />
          {currentFolder ? (
            <span className="ux-c-head-actions">
              <button type="button" className="ux-btn ux-btn--ghost ux-btn--icon" aria-label={t('d1.folder.edit')} title={t('d1.folder.edit')}
                onClick={() => requestFolder({ mode: 'edit', folder: currentFolder })}>
                <PencilLine size={15} aria-hidden="true" />
              </button>
              <button type="button" className="ux-btn ux-btn--ghost ux-btn--icon ux-tree-danger" aria-label={t('d1.folder.delete')} title={t('d1.folder.delete')}
                onClick={() => requestFolder({ mode: 'delete', folder: currentFolder })}>
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </span>
          ) : null}
        </div>

        {filtered.length === 0 ? <EmptyState /> : projection.mode === 'timeline' ? (
          <div className="ux-b-timeline">
            {projection.groups.map(group => {
              const heading = t('d1.filter.yearMonthHeading', { year: group.year, month: group.month });
              return (
                <section key={group.key} className="ux-b-group" aria-label={heading}>
                  <h3 className="ux-b-eyebrow">
                    <span className="ux-b-eyebrow-dot" aria-hidden="true" />
                    <span className="ux-num">{heading}</span>
                    <span className="ux-b-eyebrow-count ux-num">{t('d1.folder.count', { count: group.events.length })}</span>
                  </h3>
                  <EventCollection events={group.events} />
                </section>
              );
            })}
          </div>
        ) : <EventCollection events={projection.events} />}
      </div>

      <UxSheet open={filterOpen} variant="drawer" title={t('d1.filter.composite')} onClose={() => setFilterOpen(false)}
        footer={(
          <>
            <button type="button" className="ux-btn ux-btn--ghost" disabled={drawerCount === 0}
              onClick={() => setFilter(prev => ({ ...EMPTY_D1_FILTER, query: prev.query }))}>{t('d1.filter.clear')}</button>
            <button type="button" className="ux-btn ux-btn--primary" onClick={() => setFilterOpen(false)}>{t('d1.filter.done')}</button>
          </>
        )}>
        <D1FilterFields filter={filter} onChange={setFilter} showSearch={false} />
      </UxSheet>

      <UxSheet open={drawerOpen} variant="drawer" title={t('d1.folder.drawerTitle')} onClose={() => setDrawerOpen(false)}
        footer={(
          <button type="button" className="ux-btn ux-btn--primary ux-c-drawer-done" onClick={() => setDrawerOpen(false)}>
            {selectionIcon}
            <span>{selectionLabel}</span>
            <span className="ux-num">· {t('d1.filter.resultCount', { count: filtered.length })}</span>
          </button>
        )}>
        <D1FolderTree selected={validSelection} onSelect={setSelection} actions="always" allCount={events.length} unfiledCount={unfiled.length} />
        <section className="ux-c-organize" aria-label={t('d1.folder.organizeTitle')}>
          <h3 className="ux-label">{t('d1.folder.organizeTitle')}</h3>
          <p className="ux-c-organize-hint">
            {currentFolder ? t('d1.folder.organizeHint', { folder: currentFolder.name }) : t('d1.folder.organizePick')}
          </p>
          {unfiled.length === 0 ? (
            <p className="ux-c-organize-empty">{t('d1.folder.organizeEmpty')}</p>
          ) : (
            <ul className="ux-c-org-list">
              {unfiled.map(event => (
                <li key={event.id} className="ux-c-org-row">
                  <span className="ux-c-org-thumb">
                    <EventArtwork motif={event.motif} palette={event.palette} code={event.bannerCode} crop={event.bannerCrop} aspect="portrait" />
                  </span>
                  <span className="ux-c-org-text">
                    <strong>{event.name}</strong>
                    <span className="ux-num">{formatLocalizedDateRange(event.startDate, event.endDate, event.days, locale)}</span>
                  </span>
                  <button type="button" className="ux-btn ux-btn--tonal" disabled={!currentFolder}
                    onClick={() => { if (currentFolder) assign(currentFolder.id, [event.id]); }}>
                    <FolderInput size={15} aria-hidden="true" />
                    <span>{t('d1.folder.fileHere')}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </UxSheet>
    </div>
  );
}

export default D1SchemeC;
