import { normalizeBoothText } from '../domain/booths.ts';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Group, Search, Square, X } from 'lucide-react';
import { buildMapObjectsView, mapObjectsPrefixRevealCount, toggleMapObjectCellSelection } from '../domain/map-objects-view.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import { useMapsMessages } from '../i18n/maps.ts';
import './map-objects-panel.css';

type Props = {
  value: MapTemplateFile;
  selectedCellIds: readonly string[];
  selectedGroupIds: readonly string[];
  onSelectedCellIdsChange: (ids: readonly string[]) => void;
  onSelectCell: (id: string) => void;
  onSelectGroup: (id: string, additive: boolean) => void;
  disabled?: boolean;
};
export default function MapObjectsPanel({ value, selectedCellIds, selectedGroupIds, onSelectedCellIdsChange, onSelectCell, onSelectGroup, disabled = false }: Props) {
  const { locale, t } = useMapsMessages();
  const prefixLabel = (prefix: string) => prefix || t('objUnassignedPrefix');
  const formatCellLabel = (label: string) => locale !== 'zh-CN' && label.endsWith(' · 摊位号待修正')
    ? `${label.slice(0, -' · 摊位号待修正'.length)}${t('objBoothNeedsFixSuffix')}`
    : label;
  const [query, setQuery] = useState('');
  const [ascending, setAscending] = useState(true);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [collapsedPrefixes, setCollapsedPrefixes] = useState<ReadonlySet<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState(160);
  const [activePrefix, setActivePrefix] = useState<string>();
  const [jumpRevision, setJumpRevision] = useState(0);
  const scrollport = useRef<HTMLDivElement>(null);
  const prefixHeadings = useRef(new Map<string, HTMLLIElement>());
  const pendingJump = useRef<string | null>(null);
  const selected = new Set(selectedCellIds);
  const normalizedQuery = normalizeBoothText(query).trim();
  const groups = value.groups ?? [];
  const result = useMemo(() => buildMapObjectsView(value, { query, ascending, collapsedGroups: collapsed, collapsedPrefixes }),
    [value.cells, value.numbering, value.groups, query, ascending, collapsed, collapsedPrefixes]);
  const selectedCount = value.cells.filter(cell => selected.has(cell.id)).length;

  useLayoutEffect(() => {
    const prefix = pendingJump.current;
    if (prefix === null) return;
    if (!result.prefixIndex.some(item => item.prefix === prefix)) { pendingJump.current = null; return; }
    const heading = prefixHeadings.current.get(prefix), port = scrollport.current;
    if (!heading || !port) return;
    // Only move this list. scrollIntoView can also pan the workspace or outer page.
    const top = heading.getBoundingClientRect().top - port.getBoundingClientRect().top + port.scrollTop - 3;
    port.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
    pendingJump.current = null;
  }, [result, visibleCount, jumpRevision]);

  function toggleGroup(id: string) {
    setCollapsed(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function togglePrefix(prefix: string) {
    setCollapsedPrefixes(previous => {
      const next = new Set(previous);
      if (next.has(prefix)) next.delete(prefix); else next.add(prefix);
      return next;
    });
  }
  function jumpToPrefix(prefix: string) {
    const expanded = new Set(collapsedPrefixes); expanded.delete(prefix);
    const next = buildMapObjectsView(value, { query, ascending, collapsedGroups: collapsed, collapsedPrefixes: expanded });
    if (!next.prefixIndex.some(item => item.prefix === prefix)) return;
    setCollapsedPrefixes(expanded);
    setVisibleCount(count => mapObjectsPrefixRevealCount(next, prefix, count));
    setActivePrefix(prefix); pendingJump.current = prefix; setJumpRevision(revision => revision + 1);
  }
  function changeQuery(next: string) {
    setQuery(next); setVisibleCount(160); setActivePrefix(undefined); pendingJump.current = null;
  }

  const sortAria = ascending ? t('objSortAscAria') : t('objSortDescAria');
  return <section className="map-objects-panel" aria-label={t('wbToolBrowse')}>
    <div className="map-objects-summary"><span>{t('objCellsCount', { count: value.cells.length })}</span><span>{t('objGroupsCount', { count: groups.length })}</span><span className="map-objects-selected-count">{t('objSelectedCount', { count: selectedCount })}</span></div>
    <div className="map-objects-toolbar">
      <div className="map-objects-search" role="search" aria-label={t('objFilterAria')}><Search size={14} aria-hidden="true" />
        <input type="search" value={query} placeholder={t('objSearchPlaceholder')} aria-label={t('objSearchPlaceholder')}
          onChange={event => changeQuery(event.currentTarget.value)} />
        {query && <button type="button" className="map-objects-clear" aria-label={t('objClearFilterAria')} onClick={() => changeQuery('')}><X size={13} /></button>}
      </div>
      <button type="button" className="map-objects-sort" aria-label={sortAria}
        title={sortAria} onClick={() => { setAscending(previous => !previous); setVisibleCount(160); pendingJump.current = null; }}>
        <span>{t('objSortLabel')}</span>{ascending ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />}
      </button>
    </div>
    {normalizedQuery && <p className="map-objects-match-count" role="status">{t('objMatchCount', { count: result.matchingCells })}</p>}
    {result.rows.length ? <div className="map-objects-list-layout">
      <div ref={scrollport} className="map-objects-scrollport" tabIndex={0} aria-label={t('objScrollportAria')}>
        <ul className="map-objects-list" aria-label={t('objListAria')}>
          {result.rows.slice(0, visibleCount).map(row => row.kind === 'heading'
            ? <li key="ungrouped-heading" className="map-objects-section-label">{t('objUngroupedHeading')}</li>
            : row.kind === 'group'
              ? <li key={`group:${row.id}`} className="map-objects-group" data-selected={selectedGroupIds.includes(row.id) || undefined}>
                <button type="button" className="map-objects-collapse" aria-label={t(row.expanded ? 'objCollapseGroupAria' : 'objExpandGroupAria', { name: row.name })}
                  aria-expanded={row.expanded} disabled={Boolean(normalizedQuery)} onClick={() => toggleGroup(row.id)}>
                  {row.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                <button type="button" className="map-objects-group-select" aria-label={t('objViewGroupAria', { name: row.name })} aria-pressed={selectedGroupIds.includes(row.id)}
                  disabled={disabled} onClick={event => onSelectGroup(row.id, event.ctrlKey || event.metaKey)}><Group size={14} aria-hidden="true" /><strong>{row.name || t('objUnnamedGroup')}</strong><small>{row.count}</small></button>
              </li>
              : row.kind === 'prefix'
                ? <li key={`prefix:${row.prefix}`} className="map-objects-prefix" ref={element => { if (element) prefixHeadings.current.set(row.prefix, element); else prefixHeadings.current.delete(row.prefix); }}>
                  <button type="button" aria-label={t(row.expanded ? 'objCollapsePrefixAria' : 'objExpandPrefixAria', { prefix: prefixLabel(row.prefix) })} aria-expanded={row.expanded}
                    disabled={Boolean(normalizedQuery)} onClick={() => togglePrefix(row.prefix)}>
                    {row.expanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}<span>{t('objPrefixLead')}<strong>{prefixLabel(row.prefix)}</strong></span><small>{row.count}</small>
                  </button>
                </li>
                : (() => {
                  const cellLabel = formatCellLabel(row.label);
                  return <li key={`cell:${row.cell.id}`} className="map-objects-cell" data-grouped={row.grouped || undefined} data-selected={selected.has(row.cell.id) || undefined}>
                    <label className="map-objects-checkbox" title={t('objMultiSelectTitle', { label: cellLabel })} onClick={event => event.stopPropagation()}>
                      <input type="checkbox" data-map-selection-checkbox aria-label={t('objMultiSelectAria', { label: cellLabel })} checked={selected.has(row.cell.id)} disabled={disabled}
                        onChange={event => onSelectedCellIdsChange(toggleMapObjectCellSelection(selectedCellIds, row.cell.id, event.currentTarget.checked))} />
                    </label>
                    <button type="button" aria-label={t('objViewBoothAria', { label: cellLabel })} aria-pressed={selected.has(row.cell.id)} disabled={disabled}
                      onClick={() => onSelectCell(row.cell.id)}><Square size={12} aria-hidden="true" /><span>{cellLabel}</span></button>
                  </li>;
                })())}
        </ul>
        {result.rows.length > visibleCount && <button type="button" className="text-button map-objects-more" onClick={() => setVisibleCount(count => count + 160)}>{t('objShowMore')}</button>}
      </div>
      {result.prefixIndex.length > 0 && <nav className="map-objects-prefix-index" aria-label={t('objPrefixIndexAria')}>
        {result.prefixIndex.map(item => <button key={item.prefix} type="button" title={t('objPrefixIndexTitle', { prefix: prefixLabel(item.prefix), count: item.count })}
          aria-label={t('objJumpPrefixAria', { prefix: prefixLabel(item.prefix) })} aria-current={activePrefix === item.prefix ? 'location' : undefined}
          onClick={() => jumpToPrefix(item.prefix)}>{prefixLabel(item.prefix)}</button>)}
      </nav>}
    </div> : <p className="map-objects-empty">{value.cells.length || groups.length ? t('objEmptyFiltered') : t('objEmptyCanvas')}</p>}
    <p className="map-objects-help">{t('objHelpNote')}</p>
  </section>;
}
