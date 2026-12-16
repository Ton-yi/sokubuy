import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  CalendarClock, Check, ChevronDown, FolderMinus, FolderPlus, FunnelX, LayoutGrid, Loader2, Rows3, Search, SearchX, X,
} from 'lucide-react';
import type { ActivityFolderTreeNode } from '../../lib/activity-folder-domain.ts';
import { activityStatusLabel, type ActivityStatus } from '../../lib/activity-lifecycle.ts';
import {
  DIRECTORY_VIEW_LABELS, DIRECTORY_VIEW_SHORT_LABELS, type DirectoryView,
} from '../../lib/directory-view-prefs.ts';
import {
  collectDirectoryMonthsForYear, collectDirectoryYears, countActiveDirectoryFilters, DIRECTORY_STATUS_ORDER,
  EMPTY_DIRECTORY_FILTER, reconcileDirectoryDateFilter, type DirectoryFilterableItem, type DirectoryFilterState,
} from '../../lib/production-directory.ts';
import { MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator } from '../../ui/index.ts';
import { FolderIcon } from './FolderIcon.tsx';

type DatedItem = Pick<DirectoryFilterableItem, 'days' | 'startsAt' | 'effectiveStartsAt'>;

interface FilterProps {
  filter: DirectoryFilterState;
  onChange: (next: DirectoryFilterState) => void;
}

interface DatedFilterProps extends FilterProps {
  events: readonly DatedItem[];
}

const yearLabel = (year: number) => `${year}年`;
const monthLabel = (month: number) => `${month}月`;
const parseNumber = (raw: string) => (raw ? Number.parseInt(raw, 10) : null);

function toggleStatus(list: readonly ActivityStatus[], status: ActivityStatus): ActivityStatus[] {
  return list.includes(status) ? list.filter(item => item !== status) : [...list, status];
}

function setDateFilter(events: readonly DatedItem[], filter: DirectoryFilterState, year: number | null, month: number | null) {
  return { ...filter, ...reconcileDirectoryDateFilter(events, { year, month }) };
}

/** 16:9 grid ↔ 9:16 list switch. */
export function DirectoryViewSwitch({ value, onChange, compact = false, disabled = false }: {
  value: DirectoryView;
  onChange: (next: DirectoryView) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const items: { view: DirectoryView; icon: ReactNode }[] = [
    { view: 'grid', icon: <LayoutGrid size={15} aria-hidden="true" /> },
    { view: 'list', icon: <Rows3 size={15} aria-hidden="true" /> },
  ];
  return (
    <div className="dir-seg dir-view-toggle" role="group" aria-label="切换活动视图">
      {items.map(item => (
        <button key={item.view} type="button" aria-pressed={value === item.view} disabled={disabled}
          aria-label={compact ? DIRECTORY_VIEW_LABELS[item.view] : undefined} title={DIRECTORY_VIEW_LABELS[item.view]}
          onClick={() => onChange(item.view)}>
          {item.icon}
          {compact ? null : <span>{DIRECTORY_VIEW_SHORT_LABELS[item.view]}</span>}
        </button>
      ))}
    </div>
  );
}

/** Flat grid / list ⇄ year / month timeline. `compact` is the icon-only phone top-bar variant. */
export function DirectoryTimelineToggle({ on, onToggle, compact = false, disabled = false }: {
  on: boolean;
  onToggle: () => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const stateLabel = on ? '时间轴已开启：按年月分组显示' : '时间轴已关闭：平铺显示全部活动';
  return (
    <button type="button" className={compact ? 'dir-icon-btn dir-micon' : 'dir-btn dir-q-timeline'} aria-pressed={on}
      aria-label={compact ? '时间轴' : undefined} title={stateLabel} disabled={disabled} onClick={onToggle}>
      <CalendarClock size={compact ? 18 : 15} aria-hidden="true" />
      {compact ? null : <span>时间轴</span>}
    </button>
  );
}

export function DirectorySearchField({ value, onChange, className, placeholder = '搜索活动名或会场…', inputRef }: {
  value: string;
  onChange: (next: string) => void;
  className?: string;
  placeholder?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  return (
    <label className={['dir-search', className].filter(Boolean).join(' ')}>
      <Search size={15} aria-hidden="true" />
      <span className="dir-visually-hidden">{placeholder}</span>
      <input ref={inputRef} className="dir-input" type="search" value={value} placeholder={placeholder}
        autoComplete="off" onChange={event => onChange(event.target.value)} />
    </label>
  );
}

/**
 * Status multi-select. A mouse hovering the trigger opens it (a short close delay plus the menu's CSS
 * hover bridge stop flicker); click / Enter pins it open for touch and keyboard; Escape, an outside
 * press or tabbing away closes it. Toggling statuses never closes the menu.
 */
export function DirectoryStatusDropdown({ value, onChange, disabled = false }: {
  value: readonly ActivityStatus[];
  onChange: (next: ActivityStatus[]) => void;
  disabled?: boolean;
}) {
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = !disabled && (hovered || pinned);
  const close = () => { window.clearTimeout(closeTimer.current); setHovered(false); setPinned(false); };

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) { setHovered(false); setPinned(false); }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  const selected = DIRECTORY_STATUS_ORDER.filter(status => value.includes(status));
  return (
    <div
      ref={rootRef}
      className="dir-status-dd"
      data-open={open ? 'true' : 'false'}
      onPointerEnter={event => {
        if (event.pointerType !== 'mouse' || disabled) return;
        window.clearTimeout(closeTimer.current);
        setHovered(true);
      }}
      onPointerLeave={event => {
        if (event.pointerType !== 'mouse') return;
        closeTimer.current = window.setTimeout(() => {
          if (!rootRef.current?.contains(document.activeElement)) setHovered(false);
        }, 140);
      }}
      onKeyDown={event => {
        if (open && event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.stopPropagation();
          close();
          triggerRef.current?.focus();
        }
      }}
      onBlur={event => {
        if (!rootRef.current?.contains(event.relatedTarget as Node | null)) close();
      }}
    >
      <button ref={triggerRef} type="button" className="dir-btn dir-status-dd-trigger" aria-expanded={open}
        aria-controls={open ? menuId : undefined} disabled={disabled}
        onClick={() => { if (pinned) close(); else setPinned(true); }}>
        <span>活动状态</span>
        {selected.length > 0 ? (
          <span className="dir-status-dd-dots" aria-hidden="true">
            {selected.slice(0, 3).map(status => <span key={status} className="dir-dot" data-status={status} />)}
          </span>
        ) : null}
        {selected.length > 0 ? <span className="dir-count">{selected.length}</span> : null}
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div id={menuId} className="dir-status-dd-menu" role="group" aria-label="活动状态">
          {DIRECTORY_STATUS_ORDER.map(status => {
            const on = value.includes(status);
            return (
              <button key={status} type="button" className="dir-status-dd-opt" aria-pressed={on}
                onClick={() => onChange(toggleStatus(value, status))}>
                <span className="dir-dot" data-status={status} aria-hidden="true" />
                <span>{activityStatusLabel(status)}</span>
                {on ? <Check size={14} aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Desktop composite strip, one row: search + clear icon, year / month selects, status dropdown. */
export function DirectoryQuickFilterBar({ events, filter, onChange, searchRef }: DatedFilterProps & {
  searchRef?: RefObject<HTMLInputElement | null>;
}) {
  const years = collectDirectoryYears(events);
  const months = collectDirectoryMonthsForYear(events, filter.year);
  const activeCount = countActiveDirectoryFilters(filter);
  const setDate = (year: number | null, month: number | null) => onChange(setDateFilter(events, filter, year, month));

  return (
    <div className="dir-quick" role="group" aria-label="年月／状态">
      <div className="dir-q-searchwrap">
        <DirectorySearchField className="dir-q-search" value={filter.query} inputRef={searchRef}
          onChange={query => onChange({ ...filter, query })} />
        <button type="button" className="dir-icon-btn dir-q-clear" disabled={activeCount === 0}
          data-active={activeCount > 0 ? 'true' : 'false'} aria-label="清空筛选" title="清空筛选"
          onClick={() => onChange({ ...EMPTY_DIRECTORY_FILTER, folderId: filter.folderId })}>
          <FunnelX size={16} aria-hidden="true" />
        </button>
      </div>
      <select className="dir-input dir-q-select" aria-label="年份"
        value={filter.year === null ? '' : String(filter.year)} onChange={event => setDate(parseNumber(event.target.value), null)}>
        <option value="">全部年份</option>
        {years.map(year => <option key={year} value={year}>{yearLabel(year)}</option>)}
      </select>
      <select className="dir-input dir-q-select" aria-label="月份"
        title={filter.year === null ? '先选择年份后展开对应月份' : undefined} disabled={filter.year === null}
        value={filter.month === null ? '' : String(filter.month)} onChange={event => setDate(filter.year, parseNumber(event.target.value))}>
        <option value="">全部月份</option>
        {months.map(month => <option key={month} value={month}>{monthLabel(month)}</option>)}
      </select>
      <DirectoryStatusDropdown value={filter.statuses} onChange={statuses => onChange({ ...filter, statuses })} />
    </div>
  );
}

/** Mobile drawer: year → month progressive chips, multi-status chips and optional keyword search. */
export function DirectoryFilterFields({ events, filter, onChange, showSearch = false }: DatedFilterProps & { showSearch?: boolean }) {
  const years = collectDirectoryYears(events);
  const months = collectDirectoryMonthsForYear(events, filter.year);
  const setDate = (year: number | null, month: number | null) => onChange(setDateFilter(events, filter, year, month));

  return (
    <div className="dir-ff">
      <div className="dir-ff-row">
        <span className="dir-label">年份</span>
        <div className="dir-chips">
          <button type="button" className="dir-chip" aria-pressed={filter.year === null} onClick={() => setDate(null, null)}>全部年份</button>
          {years.map(year => (
            <button key={year} type="button" className="dir-chip" aria-pressed={filter.year === year}
              onClick={() => setDate(filter.year === year ? null : year, null)}>
              {yearLabel(year)}
            </button>
          ))}
        </div>
      </div>
      <div className="dir-ff-row" data-state={filter.year === null ? 'locked' : 'open'}>
        <span className="dir-label">月份</span>
        {filter.year === null ? (
          <p className="dir-ff-hint">先选择年份后展开对应月份</p>
        ) : (
          <div className="dir-chips dir-ff-reveal" key={filter.year}>
            <button type="button" className="dir-chip" aria-pressed={filter.month === null}
              onClick={() => setDate(filter.year, null)}>全部月份</button>
            {months.map(month => (
              <button key={month} type="button" className="dir-chip" aria-pressed={filter.month === month}
                onClick={() => setDate(filter.year, filter.month === month ? null : month)}>
                {monthLabel(month)}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="dir-ff-row">
        <span className="dir-label">活动状态</span>
        <div className="dir-chips">
          {DIRECTORY_STATUS_ORDER.map(status => (
            <button key={status} type="button" className="dir-chip" aria-pressed={filter.statuses.includes(status)}
              onClick={() => onChange({ ...filter, statuses: toggleStatus(filter.statuses, status) })}>
              <span className="dir-dot" data-status={status} aria-hidden="true" />
              {activityStatusLabel(status)}
            </button>
          ))}
        </div>
      </div>
      {showSearch ? <DirectorySearchField value={filter.query} onChange={query => onChange({ ...filter, query })} /> : null}
    </div>
  );
}

/** Collapsed summary: each active condition is a removable tag. */
export function DirectoryActiveFilterTags({ filter, onChange }: FilterProps) {
  const tags: { key: string; label: string; next: DirectoryFilterState }[] = [];
  if (filter.year !== null) tags.push({ key: 'year', label: yearLabel(filter.year), next: { ...filter, year: null, month: null } });
  if (filter.month !== null) tags.push({ key: 'month', label: monthLabel(filter.month), next: { ...filter, month: null } });
  for (const status of filter.statuses) {
    tags.push({ key: status, label: activityStatusLabel(status), next: { ...filter, statuses: filter.statuses.filter(item => item !== status) } });
  }
  const query = filter.query.trim();
  if (query) tags.push({ key: 'query', label: `「${query}」`, next: { ...filter, query: '' } });
  if (tags.length === 0) return null;

  return (
    <div className="dir-tags" role="group" aria-label={`已选 ${tags.length} 项`}>
      {tags.map(tag => (
        <button key={tag.key} type="button" className="dir-tag" aria-label={`移除筛选条件：${tag.label}`} onClick={() => onChange(tag.next)}>
          <span>{tag.label}</span>
          <X size={13} aria-hidden="true" />
        </button>
      ))}
      {tags.length > 1 ? (
        <button type="button" className="dir-btn dir-btn--ghost"
          onClick={() => onChange({ ...EMPTY_DIRECTORY_FILTER, folderId: filter.folderId })}>
          清空筛选
        </button>
      ) : null}
    </div>
  );
}

export interface DirectoryFolderMenuItemsProps {
  tree: readonly ActivityFolderTreeNode[];
  onPick: (folderId: string) => void;
  /** Folder the target event(s) already sit in; shown checked and not re-pickable. */
  currentFolderId?: string | null;
  onCreate?: () => void;
  /** Shown when `currentFolderId` is set, to move the event(s) back to 未分类. */
  onUnfile?: () => void;
  label?: string;
  disabled?: boolean;
}

/** Folder options for a Base UI menu, shared by the card folder menu and the batch folder menu. */
export function DirectoryFolderMenuItems({
  tree, onPick, currentFolderId = null, onCreate, onUnfile, label = '归入文件夹', disabled = false,
}: DirectoryFolderMenuItemsProps) {
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>{label}</MenuGroupLabel>
        {tree.length === 0 ? <MenuItem disabled>还没有文件夹</MenuItem> : null}
        {tree.map(node => {
          const current = node.folder.id === currentFolderId;
          return (
            <MenuItem key={node.folder.id} className="dir-menu-folder" disabled={disabled || current}
              data-current={current ? 'true' : undefined}
              style={{ paddingInlineStart: `${10 + node.depth * 14}px` }}
              onClick={() => onPick(node.folder.id)}>
              <FolderIcon icon={node.folder.icon} tone={node.folder.colorTone} size={15} />
              <span className="dir-menu-folder-name">{node.folder.name}</span>
              {current ? <Check size={14} aria-hidden="true" /> : null}
            </MenuItem>
          );
        })}
      </MenuGroup>
      {onUnfile && currentFolderId ? (
        <MenuItem disabled={disabled} onClick={onUnfile}>
          <FolderMinus size={15} aria-hidden="true" />
          <span>移出文件夹</span>
        </MenuItem>
      ) : null}
      {onCreate ? (
        <>
          <MenuSeparator />
          <MenuItem disabled={disabled} onClick={onCreate}>
            <FolderPlus size={15} aria-hidden="true" />
            <span>新建文件夹</span>
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

export function DirectoryEmptyState({
  title = '此条件下暂无匹配活动',
  hint = '可调整筛选条件，或从其他目录将活动归入此文件夹。',
  loading = false,
}: { title?: string; hint?: string; loading?: boolean }) {
  if (loading) {
    return (
      <div className="dir-empty" role="status" data-loading="true">
        <Loader2 size={22} className="dir-spin" aria-hidden="true" />
        <strong>正在载入活动…</strong>
      </div>
    );
  }
  return (
    <div className="dir-empty" role="note">
      <SearchX size={22} aria-hidden="true" />
      <strong>{title}</strong>
      {hint ? <span>{hint}</span> : null}
    </div>
  );
}
