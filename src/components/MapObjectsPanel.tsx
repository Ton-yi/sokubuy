import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Group, Search, Square, X } from 'lucide-react';
import { generateBoothUnits } from '../domain/booths.ts';
import { compareMapBoothCells } from '../domain/map-order.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import type { BoothCell } from '../domain/types.ts';
import './map-objects-panel.css';

type Props = {
  value: MapTemplateFile;
  selectedCellIds: readonly string[];
  selectedGroupId?: string;
  onSelectCell: (id: string) => void;
  onSelectGroup: (id: string) => void;
  disabled?: boolean;
};
type CellRow = { kind: 'cell'; cell: BoothCell; label: string; grouped: boolean };
type GroupRow = { kind: 'group'; id: string; name: string; count: number; expanded: boolean };
type Row = CellRow | GroupRow | { kind: 'heading'; label: string };
const noGroups: NonNullable<MapTemplateFile['groups']> = [];

export default function MapObjectsPanel({ value, selectedCellIds, selectedGroupId, onSelectCell, onSelectGroup, disabled = false }: Props) {
  const [query, setQuery] = useState('');
  const [ascending, setAscending] = useState(true);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState(160);
  const selected = new Set(selectedCellIds);
  const normalizedQuery = query.normalize('NFKC').trim().toLocaleLowerCase();
  const groups = value.groups ?? noGroups;
  const result = useMemo(() => {
    const labels = new Map(value.cells.map(cell => {
      let label: string;
      try { label = generateBoothUnits([cell], value.numbering).map(unit => unit.code).join(' / '); }
      catch { label = `${cell.prefix}-${cell.number} · 摊位号待修正`; }
      return [cell.id, label] as const;
    }));
    const matches = (text: string) => text.normalize('NFKC').toLocaleLowerCase().includes(normalizedQuery);
    const sortCells = (cells: readonly BoothCell[]) => [...cells].sort((a, b) => (ascending ? 1 : -1) * compareMapBoothCells(a, b));
    const groupedIds = new Set(groups.flatMap(group => group.cellIds));
    const rows: Row[] = [];
    let matchingCells = 0;
    for (const group of groups) {
      const ids = new Set(group.cellIds);
      const members = sortCells(value.cells.filter(cell => ids.has(cell.id)));
      const matching = normalizedQuery && !matches(group.name) ? members.filter(cell => matches(labels.get(cell.id) ?? '')) : members;
      if (normalizedQuery && !matches(group.name) && !matching.length) continue;
      const expanded = Boolean(normalizedQuery) || !collapsed.has(group.id);
      rows.push({ kind: 'group', id: group.id, name: group.name, count: members.length, expanded });
      matchingCells += matching.length;
      if (expanded) matching.forEach(cell => rows.push({ kind: 'cell', cell, label: labels.get(cell.id) ?? '', grouped: true }));
    }
    const ungrouped = sortCells(value.cells.filter(cell => !groupedIds.has(cell.id) && (!normalizedQuery || matches(labels.get(cell.id) ?? ''))));
    if (ungrouped.length) {
      if (groups.length) rows.push({ kind: 'heading', label: '未分组摊位' });
      ungrouped.forEach(cell => rows.push({ kind: 'cell', cell, label: labels.get(cell.id) ?? '', grouped: false }));
      matchingCells += ungrouped.length;
    }
    return { rows, matchingCells };
  }, [value.cells, value.numbering, groups, normalizedQuery, ascending, collapsed]);

  function toggleGroup(id: string) {
    setCollapsed(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  return <section className="map-objects-panel" aria-label="摊位查看工具">
    <div className="map-objects-summary"><span>{value.cells.length} 个格子</span><span>{groups.length} 个分组</span></div>
    <div className="map-objects-toolbar">
      <div className="map-objects-search" role="search" aria-label="筛选摊位与分组"><Search size={14} aria-hidden="true" />
        <input type="search" value={query} placeholder="搜索摊位号或分组名" aria-label="搜索摊位号或分组名"
          onChange={event => { setQuery(event.currentTarget.value); setVisibleCount(160); }} />
        {query && <button type="button" className="map-objects-clear" aria-label="清空摊位筛选" onClick={() => { setQuery(''); setVisibleCount(160); }}><X size={13} /></button>}
      </div>
      <button type="button" className="map-objects-sort" aria-label={`摊位号${ascending ? '升序' : '倒序'}，点击切换排序`}
        title={`摊位号${ascending ? '升序' : '倒序'}，点击切换排序`} onClick={() => { setAscending(previous => !previous); setVisibleCount(160); }}>
        <span>摊位号</span>{ascending ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />}
      </button>
    </div>
    {normalizedQuery && <p className="map-objects-match-count" role="status">{result.matchingCells} 个匹配格子</p>}
    {result.rows.length ? <ul className="map-objects-list" aria-label="全部摊位与分组">
      {result.rows.slice(0, visibleCount).map(row => row.kind === 'heading'
        ? <li key="ungrouped-heading" className="map-objects-section-label">{row.label}</li>
        : row.kind === 'group'
          ? <li key={`group:${row.id}`} className="map-objects-group" data-selected={selectedGroupId === row.id || undefined}>
            <button type="button" className="map-objects-collapse" aria-label={`${row.expanded ? '收起' : '展开'}分组 ${row.name}`}
              aria-expanded={row.expanded} disabled={Boolean(normalizedQuery)} onClick={() => toggleGroup(row.id)}>
              {row.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            <button type="button" className="map-objects-group-select" aria-label={`查看分组 ${row.name}`} aria-pressed={selectedGroupId === row.id}
              disabled={disabled} onClick={() => onSelectGroup(row.id)}><Group size={14} aria-hidden="true" /><strong>{row.name || '未命名分组'}</strong><small>{row.count}</small></button>
          </li>
          : <li key={`cell:${row.cell.id}`} className="map-objects-cell" data-grouped={row.grouped || undefined}>
            <button type="button" aria-label={`查看摊位 ${row.label}`} aria-pressed={selected.has(row.cell.id)} disabled={disabled}
              onClick={() => onSelectCell(row.cell.id)}><Square size={12} aria-hidden="true" /><span>{row.label}</span></button>
          </li>)}
    </ul> : <p className="map-objects-empty">{value.cells.length || groups.length ? '没有符合筛选的摊位或分组。' : '当前地图尚无摊位格子。'}</p>}
    {result.rows.length > visibleCount && <button type="button" className="text-button" onClick={() => setVisibleCount(count => count + 160)}>继续显示</button>}
    <p className="map-objects-help">点击分组或摊位号进入对应编辑；筛选和排序只改变此列表。</p>
  </section>;
}
