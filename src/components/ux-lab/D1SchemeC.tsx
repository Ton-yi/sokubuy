import { useMemo, useState } from 'react';
import { CalendarRange, ChevronsUpDown, Folder, FolderInput, FolderOpen, Inbox, Layers, PencilLine, Trash2 } from 'lucide-react';
import {
  collectAvailableMonthsForYear,
  collectAvailableYears,
  filterD1Events,
  reconcileDateFilter,
  UX_LAB_STATUS_ORDER,
} from '../../lib/ux-lab-domain.ts';
import type { D1FilterState } from '../../lib/ux-lab-types.ts';
import {
  ActiveFilterTags,
  D1FilterFields,
  EmptyState,
  EventCollection,
  ResultCount,
  SearchField,
} from './D1Controls.tsx';
import { D1FolderTree } from './D1FolderTree.tsx';
import { EventArtwork } from './EventArtwork.tsx';
import { UxSheet } from './UxSheet.tsx';
import { countActiveFilters, EMPTY_D1_FILTER, useD1, type D1FolderSelection } from './d1-model.ts';
import { formatLocalizedDateRange, statusMessageKey, useUxLabI18n } from './i18n.ts';

/** Desktop composite quick-filter strip: search + year/month selects + dense status toggles. */
function QuickFilterBar({ filter, onChange }: { filter: D1FilterState; onChange: (next: D1FilterState) => void }) {
  const { events } = useD1();
  const { t } = useUxLabI18n();
  const years = collectAvailableYears(events);
  const months = collectAvailableMonthsForYear(events, filter.year);
  const setDate = (year: number | null, month: number | null) =>
    onChange({ ...filter, ...reconcileDateFilter(events, { year, month }) });
  const parse = (raw: string) => (raw ? Number.parseInt(raw, 10) : null);

  return (
    <div className="ux-c-quick" role="group" aria-label={t('d1.filter.composite')}>
      <SearchField className="ux-c-q-search" value={filter.query} onChange={query => onChange({ ...filter, query })} />
      <select
        className="ux-input ux-c-q-select"
        aria-label={t('d1.filter.year')}
        value={filter.year === null ? '' : String(filter.year)}
        onChange={event => setDate(parse(event.target.value), null)}
      >
        <option value="">{t('d1.filter.allYears')}</option>
        {years.map(year => <option key={year} value={year}>{t('d1.filter.yearSuffix', { year })}</option>)}
      </select>
      <select
        className="ux-input ux-c-q-select"
        aria-label={t('d1.filter.month')}
        title={filter.year === null ? t('d1.filter.monthHint') : undefined}
        disabled={filter.year === null}
        value={filter.month === null ? '' : String(filter.month)}
        onChange={event => setDate(filter.year, parse(event.target.value))}
      >
        <option value="">{t('d1.filter.allMonths')}</option>
        {months.map(month => <option key={month} value={month}>{t('d1.filter.monthSuffix', { month })}</option>)}
      </select>
      <div className="ux-c-q-status" role="group" aria-label={t('d1.filter.status')}>
        {UX_LAB_STATUS_ORDER.map(status => {
          const on = filter.statuses.includes(status);
          return (
            <button
              key={status}
              type="button"
              className="ux-chip ux-chip--dense"
              aria-pressed={on}
              onClick={() => onChange({
                ...filter,
                statuses: on ? filter.statuses.filter(item => item !== status) : [...filter.statuses, status],
              })}
            >
              <span className="ux-dot" data-status={status} aria-hidden="true" />
              {t(statusMessageKey(status))}
            </button>
          );
        })}
      </div>
      {countActiveFilters(filter) > 0 ? (
        <button type="button" className="ux-btn ux-btn--ghost" onClick={() => onChange(EMPTY_D1_FILTER)}>{t('d1.filter.clear')}</button>
      ) : null}
    </div>
  );
}

/**
 * Scheme C: desktop (>= 900px) keeps a resident folder tree on the left and a table-like
 * list on the right; phones collapse everything into a single-line folder picker that opens
 * a bottom drawer (tree + CRUD + one-tap organizer for unfiled events).
 */
export function D1SchemeC() {
  const { events, folders, assign, requestFolder } = useD1();
  const { t, locale } = useUxLabI18n();
  const [selection, setSelection] = useState<D1FolderSelection>(null);
  const [filter, setFilter] = useState<D1FilterState>(EMPTY_D1_FILTER);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);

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
  const activeCount = countActiveFilters(filter);
  const selectionLabel = validSelection === null
    ? t('d1.folder.all')
    : validSelection === '__unfiled__' ? t('d1.folder.unfiled') : (currentFolder ? currentFolder.name : '');
  const selectionIcon = validSelection === null
    ? <Layers size={17} aria-hidden="true" />
    : validSelection === '__unfiled__'
      ? <Inbox size={17} aria-hidden="true" />
      : <Folder size={17} className="ux-tone-icon" data-tone={currentFolder ? currentFolder.colorTone : 'pine'} aria-hidden="true" />;

  return (
    <div className="ux-c">
      <aside className="ux-c-side">
        <D1FolderTree selected={validSelection} onSelect={setSelection} actions="hover" allCount={events.length} unfiledCount={unfiled.length} />
      </aside>

      <div className="ux-c-main">
        <div className="ux-c-mbar">
          <button type="button" className="ux-btn ux-c-picker" aria-haspopup="dialog" onClick={() => setDrawerOpen(true)}>
            <FolderOpen size={17} aria-hidden="true" />
            <span className="ux-c-picker-text">
              <small>{t('d1.folder.currentSelector')}</small>
              <strong>{selectionLabel}</strong>
            </span>
            <ChevronsUpDown size={15} aria-hidden="true" />
          </button>
          <button type="button" className="ux-btn ux-c-mfilter" aria-expanded={panelOpen} onClick={() => setPanelOpen(open => !open)}>
            <CalendarRange size={15} aria-hidden="true" />
            <span>{t('d1.filter.composite')}</span>
            {activeCount > 0 ? <span className="ux-count">{activeCount}</span> : null}
          </button>
        </div>
        {panelOpen ? (
          <div className="ux-c-mpanel">
            <D1FilterFields filter={filter} onChange={setFilter} />
            <div className="ux-a-panel-foot">
              <button type="button" className="ux-btn ux-btn--ghost" disabled={activeCount === 0} onClick={() => setFilter(EMPTY_D1_FILTER)}>{t('d1.filter.clear')}</button>
              <button type="button" className="ux-btn ux-btn--primary" onClick={() => setPanelOpen(false)}>{t('d1.filter.done')}</button>
            </div>
          </div>
        ) : (
          <div className="ux-c-mtags"><ActiveFilterTags filter={filter} onChange={setFilter} /></div>
        )}

        <QuickFilterBar filter={filter} onChange={setFilter} />

        <div className="ux-c-head">
          <h3 className="ux-c-title">{selectionIcon}<span>{selectionLabel}</span></h3>
          <ResultCount count={filtered.length} />
          {currentFolder ? (
            <span className="ux-c-head-actions">
              <button type="button" className="ux-btn ux-btn--ghost ux-btn--icon" aria-label={t('d1.folder.rename')} title={t('d1.folder.rename')}
                onClick={() => requestFolder({ mode: 'rename', folder: currentFolder })}>
                <PencilLine size={15} aria-hidden="true" />
              </button>
              <button type="button" className="ux-btn ux-btn--ghost ux-btn--icon ux-tree-danger" aria-label={t('d1.folder.delete')} title={t('d1.folder.delete')}
                onClick={() => requestFolder({ mode: 'delete', folder: currentFolder })}>
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </span>
          ) : null}
        </div>

        {filtered.length > 0 ? <EventCollection events={filtered} /> : <EmptyState />}
      </div>

      <UxSheet
        open={drawerOpen}
        variant="drawer"
        title={t('d1.folder.drawerTitle')}
        onClose={() => setDrawerOpen(false)}
        footer={(
          <button type="button" className="ux-btn ux-btn--primary ux-c-drawer-done" onClick={() => setDrawerOpen(false)}>
            {selectionIcon}
            <span>{selectionLabel}</span>
            <span className="ux-num">· {t('d1.filter.resultCount', { count: filtered.length })}</span>
          </button>
        )}
      >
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
                  <button
                    type="button"
                    className="ux-btn ux-btn--tonal"
                    disabled={!currentFolder}
                    onClick={() => {
                      if (currentFolder) assign(currentFolder.id, [event.id]);
                    }}
                  >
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
