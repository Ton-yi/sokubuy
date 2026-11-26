import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { ArrowDown, ArrowUp, Crosshair, ListChecks, LogOut, Search } from 'lucide-react';
import { generateBoothUnits, normalizeBoothText } from '../domain/booths.ts';
import type { MapBoothGroup } from '../domain/map-groups.ts';
import { compareMapBoothCells } from '../domain/map-order.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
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

  return <section className="group-members-panel" aria-label="组内摊位列表">
    <div className="group-members-title"><strong title={group.name}>{group.name}</strong><span>{rows.length} 个格子</span></div>
    <div className="group-members-toolbar">
      <div className="group-members-search" role="search" aria-label="筛选组内摊位"><Search size={14} aria-hidden="true" /><input type="search" value={query} placeholder="搜索摊位号" aria-label="搜索组内摊位号"
        onChange={event => { setQuery(event.currentTarget.value); setVisibleCount(120); }} /></div>
      <div className="group-members-sort" role="group" aria-label="摊位排序">
        {([['code', '完整摊位号', '摊位号'], ['number', '摊位编号数字', '数字']] as const).map(([field, label, shortLabel]) => <button key={field} type="button" aria-label={label}
          title={`按${label}${directions[field] === 'ascending' ? '升序' : '倒序'}${sort === field ? '，再次点击切换顺序' : ''}`} aria-pressed={sort === field} onClick={() => chooseSort(field)}>
          <span>{shortLabel}</span>{directions[field] === 'ascending' ? <ArrowUp size={11} aria-hidden="true" /> : <ArrowDown size={11} aria-hidden="true" />}
        </button>)}
      </div>
      <button type="button" className="group-members-multi" aria-label="多选" title={multiSelect ? '关闭勾选模式 · Ctrl／⌘ 和 Shift 仍可多选' : '开启勾选模式 · Ctrl／⌘ 和 Shift 也可多选'}
        aria-pressed={multiSelect} disabled={disabled} onClick={() => setMultiSelect(previous => !previous)}><ListChecks size={16} aria-hidden="true" /></button>
    </div>
    <div className="group-members-selection-actions">
      {multiSelect ? <label><input type="checkbox" data-map-clipboard-selection checked={allVisible} disabled={disabled || !filtered.length} onChange={toggleVisible} />全选筛选结果</label>
        : <span>{query ? `${filtered.length} 个匹配` : 'Ctrl／⌘ 多选 · Shift 连选'}</span>}
      <div className="group-members-picked-actions"><span className="group-members-selected-count" title={hiddenSelected ? `${hiddenSelected} 个已选格子被当前筛选隐藏，选区仍保留` : undefined}>
        <strong>{selectedInGroup}</strong> 已选{hiddenSelected ? ` · ${hiddenSelected} 隐藏` : ''}
      </span>{onRemoveCells && <button type="button" className="group-members-remove" disabled={disabled || !selectedInGroup}
        aria-label={`将选中的 ${selectedInGroup} 个格子移出分组`} title="仅移出分组，保留格子及摊位号"
        onClick={() => onRemoveCells(selectedMemberIds)}><LogOut size={13} aria-hidden="true" /><span>移出分组</span></button>}</div>
    </div>
    <div className="group-members-list" role="listbox" aria-label="组内摊位" aria-multiselectable="true">
      {filtered.slice(0, visibleCount).map(({ cell, label }) => <div key={cell.id} className="group-members-row" role="option" aria-selected={selected.has(cell.id)}
        tabIndex={disabled ? -1 : 0} onClick={event => pick(cell.id, event)} onDoubleClick={() => { if (!disabled) onLocateCell?.(cell.id); }} onKeyDown={event => rowKeys(event, cell.id)}>
        {multiSelect && <input type="checkbox" data-map-clipboard-selection aria-label={`选取 ${label}`} checked={selected.has(cell.id)} disabled={disabled}
          onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onChange={event => {
            const native = event.nativeEvent as globalThis.MouseEvent;
            if (native.shiftKey) pick(cell.id, native);
            else toggle(cell.id, event.currentTarget.checked);
          }} />}
        <span className="group-members-code">{label}</span>
        {onLocateCell && <button type="button" className="group-members-locate" title={`定位 ${label}`} aria-label={`定位 ${label}`} disabled={disabled}
          onClick={event => { event.stopPropagation(); onLocateCell(cell.id); }}><Crosshair size={14} /></button>}
      </div>)}
      {!filtered.length && <p className="group-members-empty">{rows.length ? '没有符合筛选的摊位。' : '组内暂无摊位。'}</p>}
    </div>
    {filtered.length > visibleCount && <button type="button" className="text-button" onClick={() => setVisibleCount(count => count + 120)}>继续显示 {Math.min(120, filtered.length - visibleCount)} 个格子</button>}
    <p className="group-members-sr-only">点击摊位号进入编辑；开启多选可勾选，按 Ctrl 或 ⌘ 逐项选取，Shift 依照当前列表顺序连续选取。筛选会保留被隐藏的已选格子。移出分组仅改变所属分组，不删除格子。</p>
  </section>;
}
