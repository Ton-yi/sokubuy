import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Folder, Inbox, Layers, PencilLine, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { countUnfiledEvents, filterD1Events, groupEventsByYearMonth } from '../../lib/ux-lab-domain.ts';
import type { D1FilterState } from '../../lib/ux-lab-types.ts';
import { ActiveFilterTags, D1FilterFields, EmptyState, EventCollection, ResultCount } from './D1Controls.tsx';
import { D1FolderTree } from './D1FolderTree.tsx';
import { UxSheet } from './UxSheet.tsx';
import { countActiveFilters, EMPTY_D1_FILTER, useD1, type D1FolderSelection } from './d1-model.ts';
import { useUxLabI18n } from './i18n.ts';

/**
 * Scheme B: one-line horizontal folder rail + timeline grouped by year / month with
 * sticky eyebrows. The quick filter is a floating popover, so it never costs permanent height.
 */
export function D1SchemeB() {
  const { events, folders, tree, requestFolder } = useD1();
  const { t } = useUxLabI18n();
  const popId = useId();
  const [selection, setSelection] = useState<D1FolderSelection>(null);
  const [filter, setFilter] = useState<D1FilterState>(EMPTY_D1_FILTER);
  const [popOpen, setPopOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);

  const validSelection: D1FolderSelection =
    selection && selection !== '__unfiled__' && !folders.some(folder => folder.id === selection) ? null : selection;
  const currentFolder = validSelection && validSelection !== '__unfiled__'
    ? folders.find(folder => folder.id === validSelection) ?? null
    : null;
  const activeCount = countActiveFilters(filter);
  const unfiledCount = countUnfiledEvents(events, folders);
  const filtered = useMemo(
    () => filterD1Events(events, folders, { ...filter, folderId: validSelection }),
    [events, folders, filter, validSelection],
  );
  const groups = useMemo(() => groupEventsByYearMonth(filtered), [filtered]);

  // Close the floating filter on outside pointer / Escape (client only).
  useEffect(() => {
    if (!popOpen || typeof document === 'undefined') return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (filterRef.current && !filterRef.current.contains(event.target as Node)) setPopOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPopOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [popOpen]);

  // Keep the active pill visible inside the horizontal rail.
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || typeof window === 'undefined') return;
    const active = rail.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!active) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    const left = active.offsetLeft - rail.clientWidth / 2 + active.offsetWidth / 2;
    rail.scrollTo({ left: Math.max(0, left), behavior: reduce ? 'auto' : 'smooth' });
  }, [validSelection]);

  const pill = (key: string, value: D1FolderSelection, icon: ReactNode, label: string, count: number, depth = 0, tone?: string) => (
    <button
      key={key}
      type="button"
      className="ux-b-pill"
      data-tone={tone}
      aria-pressed={validSelection === value}
      onClick={() => setSelection(value)}
    >
      {depth > 0 ? <span className="ux-b-depth" aria-hidden="true">{'›'.repeat(depth)}</span> : null}
      {icon}
      <span className="ux-b-pill-name">{label}</span>
      <span className="ux-b-pill-count ux-num">{count}</span>
    </button>
  );

  return (
    <div className="ux-b">
      <div className="ux-b-bar">
        <div className="ux-b-rail" ref={railRef} role="group" aria-label={t('d1.folder.treeLabel')}>
          {pill('__all__', null, <Layers size={15} aria-hidden="true" />, t('d1.folder.all'), events.length)}
          {tree.map(node => pill(
            node.folder.id,
            node.folder.id,
            <Folder size={15} className="ux-tone-icon" data-tone={node.folder.colorTone} aria-hidden="true" />,
            node.folder.name,
            node.count,
            node.depth,
            node.folder.colorTone,
          ))}
          {pill('__unfiled__', '__unfiled__', <Inbox size={15} aria-hidden="true" />, t('d1.folder.unfiled'), unfiledCount)}
          <button type="button" className="ux-b-pill ux-b-pill--manage" onClick={() => setManageOpen(true)}>
            <Plus size={15} aria-hidden="true" />
            <span className="ux-b-pill-name">{t('d1.folder.manage')}</span>
          </button>
        </div>
        <div className="ux-b-filter" ref={filterRef}>
          <button
            type="button"
            className="ux-btn ux-b-filter-btn"
            aria-expanded={popOpen}
            aria-controls={popId}
            aria-haspopup="dialog"
            onClick={() => setPopOpen(open => !open)}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>{t('d1.filter.trigger')}</span>
            {activeCount > 0 ? <span className="ux-count">{activeCount}</span> : null}
          </button>
          {popOpen ? (
            <div className="ux-b-pop" id={popId} role="dialog" aria-label={t('d1.filter.trigger')}>
              <D1FilterFields filter={filter} onChange={setFilter} />
              <div className="ux-b-pop-foot">
                <button type="button" className="ux-btn ux-btn--ghost" disabled={activeCount === 0} onClick={() => setFilter(EMPTY_D1_FILTER)}>
                  {t('d1.filter.clear')}
                </button>
                <button type="button" className="ux-btn ux-btn--primary" onClick={() => setPopOpen(false)}>
                  {t('d1.filter.done')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="ux-b-summary">
        <ResultCount count={filtered.length} />
        {currentFolder ? (
          <span className="ux-b-folder-actions">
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
      {!popOpen ? <ActiveFilterTags filter={filter} onChange={setFilter} /> : null}

      {groups.length === 0 ? <EmptyState /> : (
        <div className="ux-b-timeline">
          {groups.map(group => (
            <section key={group.key} className="ux-b-group" aria-label={t('d1.filter.yearMonthHeading', { year: group.year, month: group.month })}>
              <h3 className="ux-b-eyebrow">
                <span className="ux-b-eyebrow-dot" aria-hidden="true" />
                <span className="ux-num">{t('d1.filter.yearMonthHeading', { year: group.year, month: group.month })}</span>
                <span className="ux-b-eyebrow-count ux-num">{t('d1.folder.count', { count: group.events.length })}</span>
              </h3>
              <EventCollection events={group.events} />
            </section>
          ))}
        </div>
      )}

      <UxSheet open={manageOpen} variant="drawer" title={t('d1.folder.manage')} onClose={() => setManageOpen(false)}>
        <D1FolderTree
          selected={validSelection}
          onSelect={next => {
            setSelection(next);
            setManageOpen(false);
          }}
          actions="always"
          allCount={events.length}
          unfiledCount={unfiledCount}
        />
      </UxSheet>
    </div>
  );
}

export default D1SchemeB;
