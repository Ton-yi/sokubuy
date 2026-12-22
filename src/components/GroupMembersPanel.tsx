import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { ArrowDown, ArrowUp, Crosshair, ListChecks, LogOut, Search } from 'lucide-react';
import { generateBoothUnits, normalizeBoothText } from '../domain/booths.ts';
import type { MapBoothGroup } from '../domain/map-groups.ts';
import { compareMapBoothCells } from '../domain/map-order.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../i18n/workspace.ts';
import './group-members-panel.css';

type SortField = 'code' | 'number';
type Direction = 'ascending' | 'descending';
type Props = {
  value: MapTemplateFile;
  group: MapBoothGroup;
  selectedCellIds: readonly string[];
  onSelectedCellIdsChange: (ids: readonly string[]) => void;
  onLocateCell?: (id: string) => void;
  onRemoveCells?: (ids: readonly string[]) => void;
  disabled?: boolean;
};

export default function GroupMembersPanel({ value, group, selectedCellIds, onSelectedCellIdsChange, onLocateCell, onRemoveCells, disabled = false }: Props) {
  const { t } = useWorkspaceMessages();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortField>('code');
  const [directions, setDirections] = useState<Record<SortField, Direction>>({ code: 'ascending', number: 'ascending' });
  const [multiSelect, setMultiSelect] = useState(false);
  const [visibleCount, setVisibleCount] = useState(120);
  const anchor = useRef<string | undefined>(undefined);
  const selected = new Set(selectedCellIds);
  const rows = useMemo(() => {
    const ids = new Set(group.cellIds);
    const matching = value.cells.filter(cell => ids.has(cell.id));
    matching.sort((a, b) => {
      const order = sort === 'number' ? a.number - b.number || compareMapBoothCells(a, b) : compareMapBoothCells(a, b);
      return directions[sort] === 'ascending' ? order : -order;
    });
    return matching.map(cell => ({ cell, label: generateBoothUnits([cell], value.numbering).map(unit => unit.code).join(' / ') }));
  }, [value.cells, value.numbering, group.cellIds, sort, directions]);
  const normalizedQuery = normalizeBoothText(query).trim().toLowerCase();
  const filtered = rows.filter(row => row.label.toLowerCase().includes(normalizedQuery));
  const visibleIds = new Set(filtered.map(row => row.cell.id));
  const groupIds = new Set(group.cellIds);
  const selectedMemberIds = selectedCellIds.filter(id => groupIds.has(id));
  const selectedInGroup = selectedMemberIds.length;
  const hiddenSelected = selectedCellIds.filter(id => groupIds.has(id) && !visibleIds.has(id)).length;
  const allVisible = filtered.length > 0 && filtered.every(row => selected.has(row.cell.id));

  function chooseSort(field: SortField) {
    if (sort === field) setDirections(previous => ({ ...previous, [field]: previous[field] === 'ascending' ? 'descending' : 'ascending' }));
    else setSort(field);
  }

  function pick(id: string, event: Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'metaKey'>) {
    if (disabled) return;
    if (!multiSelect && !event.shiftKey && !event.ctrlKey && !event.metaKey && onLocateCell) {
      anchor.current = id;
      onLocateCell(id);
      return;
    }
    if (event.shiftKey && anchor.current && visibleIds.has(anchor.current)) {
      const from = filtered.findIndex(row => row.cell.id === anchor.current);
      const to = filtered.findIndex(row => row.cell.id === id);
      const ids = event.ctrlKey || event.metaKey ? new Set(selectedCellIds) : new Set(selectedCellIds.filter(cellId => !visibleIds.has(cellId)));
      for (const row of filtered.slice(Math.min(from, to), Math.max(from, to) + 1)) ids.add(row.cell.id);
      onSelectedCellIdsChange([...ids]);
      return;
    }
    if (multiSelect || event.ctrlKey || event.metaKey) {
      const ids = new Set(selectedCellIds);
      if (ids.has(id)) ids.delete(id); else ids.add(id);
      onSelectedCellIdsChange([...ids]);
    } else {
      onSelectedCellIdsChange([...selectedCellIds.filter(cellId => !visibleIds.has(cellId)), id]);
    }
    anchor.current = id;
  }

  function toggle(id: string, checked: boolean) {
    const ids = new Set(selectedCellIds);
    if (checked) ids.add(id); else ids.delete(id);
    anchor.current = id;
    onSelectedCellIdsChange([...ids]);
  }

  function toggleVisible() {
    if (disabled) return;
    const ids = new Set(selectedCellIds);
    for (const row of filtered) {
      if (allVisible) ids.delete(row.cell.id); else ids.add(row.cell.id);
    }
    onSelectedCellIdsChange([...ids]);
  }

  function rowKeys(event: KeyboardEvent<HTMLDivElement>, id: string) {
    if (event.target !== event.currentTarget || (event.key !== ' ' && event.key !== 'Enter')) return;
    event.preventDefault();
    if ((event.key === 'Enter' || !multiSelect) && onLocateCell) onLocateCell(id);
    else pick(id, event);
  }

  const sortOptions: readonly [SortField, WorkspaceMessageKey, WorkspaceMessageKey][] = [
    ['code', 'grpSortCodeLabel', 'grpSortCodeShort'],
    ['number', 'grpSortNumberLabel', 'grpSortNumberShort'],
  ];
  return <section className="group-members-panel" aria-label={t('grpMembersPanelAria')}>
    <div className="group-members-title"><strong title={group.name}>{group.name}</strong><span>{t('grpCellCount', { count: rows.length })}</span></div>
    <div className="group-members-toolbar">
      <div className="group-members-search" role="search" aria-label={t('grpMembersSearchAria')}><Search size={14} aria-hidden="true" /><input type="search" value={query} placeholder={t('grpMembersSearchPlaceholder')} aria-label={t('grpMembersSearchInputAria')}
        onChange={event => { setQuery(event.currentTarget.value); setVisibleCount(120); }} /></div>
      <div className="group-members-sort" role="group" aria-label={t('grpMembersSortAria')}>
        {sortOptions.map(([field, labelKey, shortKey]) => {
          const label = t(labelKey);
          const dir = directions[field] === 'ascending' ? t('grpSortAsc') : t('grpSortDesc');
          return <button key={field} type="button" aria-label={label}
            title={t(sort === field ? 'grpSortTitleActive' : 'grpSortTitle', { label, dir })} aria-pressed={sort === field} onClick={() => chooseSort(field)}>
            <span>{t(shortKey)}</span>{directions[field] === 'ascending' ? <ArrowUp size={11} aria-hidden="true" /> : <ArrowDown size={11} aria-hidden="true" />}
          </button>;
        })}
      </div>
      <button type="button" className="group-members-multi" aria-label={t('grpMultiSelectLabel')} title={multiSelect ? t('grpMultiSelectOffTitle') : t('grpMultiSelectOnTitle')}
        aria-pressed={multiSelect} disabled={disabled} onClick={() => setMultiSelect(previous => !previous)}><ListChecks size={16} aria-hidden="true" /></button>
    </div>
    <div className="group-members-selection-actions">
      {multiSelect ? <label><input type="checkbox" data-map-clipboard-selection checked={allVisible} disabled={disabled || !filtered.length} onChange={toggleVisible} />{t('grpSelectAllFiltered')}</label>
        : <span>{query ? t('grpMatchCount', { count: filtered.length }) : t('grpMultiSelectShortcutHint')}</span>}
      <div className="group-members-picked-actions"><span className="group-members-selected-count" title={hiddenSelected ? t('grpHiddenSelectedTitle', { count: hiddenSelected }) : undefined}>
        <strong>{selectedInGroup}</strong> {t('grpSelectedSuffix')}{hiddenSelected ? t('grpHiddenSuffix', { count: hiddenSelected }) : ''}
      </span>{onRemoveCells && <button type="button" className="group-members-remove" disabled={disabled || !selectedInGroup}
        aria-label={t('grpRemoveCellsAria', { count: selectedInGroup })} title={t('grpRemoveCellsTitle')}
        onClick={() => onRemoveCells(selectedMemberIds)}><LogOut size={13} aria-hidden="true" /><span>{t('grpRemoveCellsBtn')}</span></button>}</div>
    </div>
    <div className="group-members-list" role="listbox" aria-label={t('grpMembersListAria')} aria-multiselectable="true">
      {filtered.slice(0, visibleCount).map(({ cell, label }) => <div key={cell.id} className="group-members-row" role="option" aria-selected={selected.has(cell.id)}
        tabIndex={disabled ? -1 : 0} onClick={event => pick(cell.id, event)} onDoubleClick={() => { if (!disabled) onLocateCell?.(cell.id); }} onKeyDown={event => rowKeys(event, cell.id)}>
        {multiSelect && <input type="checkbox" data-map-clipboard-selection aria-label={t('grpPickCellAria', { label })} checked={selected.has(cell.id)} disabled={disabled}
          onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onChange={event => {
            const native = event.nativeEvent as globalThis.MouseEvent;
            if (native.shiftKey) pick(cell.id, native);
            else toggle(cell.id, event.currentTarget.checked);
          }} />}
        <span className="group-members-code">{label}</span>
        {onLocateCell && <button type="button" className="group-members-locate" title={t('grpLocateCellAria', { label })} aria-label={t('grpLocateCellAria', { label })} disabled={disabled}
          onClick={event => { event.stopPropagation(); onLocateCell(cell.id); }}><Crosshair size={14} /></button>}
      </div>)}
      {!filtered.length && <p className="group-members-empty">{rows.length ? t('grpEmptyFiltered') : t('grpEmptyGroup')}</p>}
    </div>
    {filtered.length > visibleCount && <button type="button" className="text-button" onClick={() => setVisibleCount(count => count + 120)}>{t('grpShowMoreCells', { count: Math.min(120, filtered.length - visibleCount) })}</button>}
    <p className="group-members-sr-only">{t('grpMembersSrHelp')}</p>
  </section>;
}
