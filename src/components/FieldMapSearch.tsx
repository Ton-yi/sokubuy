import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, LocateFixed, MapPin, Search, X } from 'lucide-react';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { fieldChatBoothKey, type FieldChatBooth } from '../lib/field-chat-booths.ts';
import {
  countFieldMapSearchFilters,
  filterFieldMapBooths,
  FIELD_MAP_SEARCH_FILTERS,
  type FieldMapSearchFilter,
  type FieldMapSearchFilterContext,
} from '../lib/field-map-search.ts';
import FieldTodoRows from './FieldTodoRows.tsx';
import { useFieldSheetDrag } from './useFieldSheetDrag.ts';
import './field-map-search.css';

const noEmptyBooths: readonly FieldChatBooth[] = [];

const filterLabels: Record<FieldMapSearchFilter, string> = {
  all: '全部',
  todo: '全部待办摊位',
  high: '高优先级',
  marked: '已标记',
  route: '当前路线',
};

function focusedMapSearch() {
  const input = document.activeElement;
  if (input instanceof HTMLInputElement && input.hasAttribute('data-field-map-query')) return input;
}

export function FieldMapSearchBar({ open, query, onOpen, onQuery, onClose }: {
  open: boolean;
  query: string;
  onOpen: () => void;
  onQuery: (query: string) => void;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);

  function close() {
    focusedMapSearch()?.blur();
    onClose();
  }

  function clear() {
    onQuery('');
    if (open) input.current?.focus();
  }

  return <form className="live-field-map-search-bar" role="search" aria-label="搜索地图摊位"
    onSubmit={event => { event.preventDefault(); onOpen(); focusedMapSearch()?.blur(); }}
    onKeyDown={event => {
      if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    }}>
    <label>
      <Search size={20} aria-hidden="true" />
      <input ref={input} type="search" inputMode="search" enterKeyHint="search" autoComplete="off" maxLength={300} data-field-map-query data-field-park-nav
        aria-label="搜索摊位号、社团名或描述" placeholder="搜索摊位号、社团名或描述" value={query}
        onFocus={onOpen} onClick={onOpen} onChange={event => onQuery(event.target.value)} />
    </label>
    {query && <button type="button" className="live-field-map-search-clear" aria-label="清空搜索文字"
      // Keep the soft keyboard up: clearing must not blur the focused input.
      onPointerDown={event => event.preventDefault()} onClick={clear}>
      <span aria-hidden="true"><X size={14} strokeWidth={2.6} /></span>
    </button>}
    {open && <button type="button" className="live-field-map-search-close" aria-label="关闭摊位搜索" onClick={close}><X size={20} /></button>}
  </form>;
}

export function FieldMapSearchResults({
  groups, emptyBooths = noEmptyBooths, query, renderCard, onOpenEmpty, boothForGroup, onClose,
  filterContext, hasRoute = false, onLocateGroup, children,
}: {
  groups: readonly FieldBoothTodo[];
  emptyBooths?: readonly FieldChatBooth[];
  query: string;
  renderCard: (group: FieldBoothTodo) => ReactNode;
  onOpenEmpty: (booth: FieldChatBooth, target: HTMLElement) => void;
  boothForGroup?: (group: FieldBoothTodo) => FieldChatBooth | undefined;
  onClose: () => void;
  filterContext?: FieldMapSearchFilterContext;
  hasRoute?: boolean;
  onLocateGroup?: (group: FieldBoothTodo, target: HTMLElement) => void;
  children?: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const gripPress = useRef<{ id: number; y: number }>(undefined);
  const [quickFilter, setQuickFilter] = useState<FieldMapSearchFilter>('all');
  const [peek, setPeek] = useState<number | null>(null);

  const counts = useMemo(() => countFieldMapSearchFilters(groups, emptyBooths, query, boothForGroup, filterContext),
    [groups, emptyBooths, query, boothForGroup, filterContext]);
  const showRoute = hasRoute || counts.route > 0;
  const activeFilter: FieldMapSearchFilter = quickFilter === 'route' && !showRoute ? 'all' : quickFilter;
  const visible = useMemo(() => filterFieldMapBooths(groups, emptyBooths, query, boothForGroup, activeFilter, filterContext),
    [groups, emptyBooths, query, boothForGroup, activeFilter, filterContext]);
  const taskCount = visible.groups.length;
  const emptyCount = visible.emptyBooths.length;
  const total = taskCount + emptyCount;
  const filtered = activeFilter !== 'all';
  const peeked = peek !== null;

  function close() {
    focusedMapSearch()?.blur();
    onClose();
  }

  const snap = useFieldSheetDrag(panel, close, true, false, {
    scrollArea: scroller,
    allowDragFrom: control => control.matches('.live-field-task'),
    keyboardInput: focusedMapSearch,
  });

  useEffect(() => {
    function reopen(event: Event) {
      const target = event.target;
      if (!(target instanceof Element) || !target.matches('input[data-field-map-query]')) return;
      setPeek(null);
      snap('high');
    }
    document.addEventListener('focusin', reopen);
    document.addEventListener('pointerdown', reopen);
    return () => {
      document.removeEventListener('focusin', reopen);
      document.removeEventListener('pointerdown', reopen);
    };
  }, [snap]);

  function requestClose() {
    focusedMapSearch()?.blur();
    snap('closed');
  }

  // Lower the sheet to a compact strip (grip + quick filters) so the map stays visible.
  // Measured once per toggle; the motion itself is a pure transform transition.
  function collapse() {
    focusedMapSearch()?.blur();
    const head = top.current;
    setPeek(head ? Math.ceil(head.offsetTop + head.offsetHeight) : 112);
  }

  function togglePeek() {
    if (peeked) setPeek(null);
    else collapse();
  }

  function chooseFilter(filter: FieldMapSearchFilter) {
    const next = filter !== 'all' && filter === activeFilter ? 'all' : filter;
    setQuickFilter(next);
    setPeek(null);
    if (scroller.current) scroller.current.scrollTop = 0;
  }

  function openEmpty(booth: FieldChatBooth, target: HTMLElement) {
    focusedMapSearch()?.blur();
    onOpenEmpty(booth, target);
  }

  // Bubble-phase on purpose: the sheet drag swallows post-drag clicks in capture,
  // so a scroll gesture never reaches here and the keyboard is not dismissed by it.
  function handleTaskClick(event: MouseEvent<HTMLDivElement>) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const body = target.closest<HTMLElement>('.live-field-task__body');
    const card = body?.closest('.live-field-task');
    if (!body || !card || card.hasAttribute('data-selecting')) return;
    if (card.querySelector('.live-field-task__slide[data-swipe-open="true"]')) return;
    focusedMapSearch()?.blur();
    if (!onLocateGroup) return;
    const id = body.closest('[data-field-todo-booth]')?.getAttribute('data-field-todo-booth');
    const group = id ? visible.groups.find(item => item.id === id) : undefined;
    if (group) onLocateGroup(group, body);
  }

  function gripDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary) return;
    gripPress.current = { id: event.pointerId, y: event.clientY };
  }

  // A clear upward flick on the grip lifts a lowered sheet back to full height.
  function sheetUp(event: PointerEvent<HTMLElement>) {
    const press = gripPress.current;
    gripPress.current = undefined;
    if (!press || press.id !== event.pointerId || !peeked) return;
    if (press.y - event.clientY > 24) setPeek(null);
  }

  const filters = FIELD_MAP_SEARCH_FILTERS.filter(filter => filter !== 'route' || showRoute);

  return <section ref={panel} className="live-field-map-results" aria-label="地图摊位列表"
    data-peek={peeked || undefined}
    style={peeked ? { '--field-map-results-peek-visible': `${peek}px` } as CSSProperties : undefined}
    onPointerUp={sheetUp} onPointerCancel={() => { gripPress.current = undefined; }}>
    <div className="live-field-map-results-header" data-field-sheet-grip onPointerDown={gripDown}>
      <button type="button" className="live-field-map-results-close" data-no-swipe aria-label="退出摊位搜索" onClick={requestClose}><X size={16} /></button>
      <span className="live-field-map-results-grip" aria-hidden="true" />
      <button type="button" className="live-field-map-results-peek" data-no-swipe aria-expanded={!peeked}
        aria-label={peeked ? '展开摊位列表' : '收起摊位列表，查看地图'} onClick={togglePeek}>
        {peeked ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
        <span>{peeked ? '展开' : '收起'}</span>
      </button>
    </div>
    <div ref={top} className="live-field-map-results-top">
      <div className="live-field-map-filters" role="group" aria-label="快捷筛选">
        {filters.map(filter => {
          const pressed = activeFilter === filter;
          return <button key={filter} type="button" className="live-field-map-filter" data-filter={filter}
            aria-pressed={pressed} aria-label={`${filterLabels[filter]}，${counts[filter]} 个摊位`}
            onClick={() => chooseFilter(filter)}>
            <span>{filterLabels[filter]}</span>
            <span className="live-field-map-filter__count" aria-hidden="true">{counts[filter]}</span>
          </button>;
        })}
      </div>
      <div className="live-field-map-results-summary" role="status">
        {total > 0 ? <>
          <span className="live-field-map-results-summary__total">共 {total} 个摊位</span>
          <span className="live-field-map-results-summary__detail">有任务 {taskCount} · 空摊位 {emptyCount}</span>
        </> : <span className="live-field-map-results-summary__total" data-empty>
          {filtered ? `「${filterLabels[activeFilter]}」下没有匹配的摊位` : query.trim() ? '没有符合条件的摊位' : '暂无可浏览的摊位'}
        </span>}
        {filtered && <button type="button" className="live-field-map-results-summary__clear" onClick={() => chooseFilter('all')}>清除筛选</button>}
      </div>
    </div>
    <div ref={scroller} className="live-field-map-results-scroll" inert={peeked} aria-hidden={peeked || undefined}>
      <div className="field-sheet-content">
      {children}
      {taskCount > 0 && <div className="live-field-map-result-section" data-kind="task" onClick={handleTaskClick}>
        <h3 className="live-field-map-section-head">
          <span>有任务摊位</span>
          <span className="live-field-map-section-head__count">{taskCount}</span>
        </h3>
        <FieldTodoRows groups={visible.groups} renderCard={renderCard} />
      </div>}
      {emptyCount > 0 && <div className="live-field-map-result-section" data-kind="empty">
        <h3 className="live-field-map-section-head" data-kind="empty">
          <span>空摊位（无任务）</span>
          <span className="live-field-map-section-head__count">{emptyCount}</span>
        </h3>
        <ul className="live-field-map-empty-booths">{visible.emptyBooths.map(booth =>
          <li key={fieldChatBoothKey(booth)}>
            <button type="button" className="live-field-map-empty-booth"
              aria-label={`定位空摊位 ${booth.code}${booth.boothName ? ` ${booth.boothName}` : ''}，暂无任务`}
              onClick={event => openEmpty(booth, event.currentTarget)}>
              <span className="live-field-map-empty-booth__icon" aria-hidden="true"><MapPin size={17} /></span>
              <span className="live-field-map-empty-booth__text">
                <strong><span className="live-field-map-empty-booth__code">{booth.code}</span>
                  {booth.boothName && <span className="live-field-map-empty-booth__name">{booth.boothName}</span>}</strong>
                <small><span className="live-field-map-empty-booth__tag">暂无任务</span>
                  {booth.hallName && <span className="live-field-map-empty-booth__hall">{booth.hallName}</span>}</small>
              </span>
              <span className="live-field-map-empty-booth__locate" aria-hidden="true"><LocateFixed size={14} /><span>定位</span></span>
            </button>
          </li>)}</ul>
      </div>}
      {total === 0 && <div className="field-empty live-field-map-results-empty">
        <p>{filtered ? '当前筛选下没有摊位' : query.trim() ? '没有符合条件的摊位' : '暂无可浏览的摊位'}</p>
        {filtered && <button type="button" className="text-button" onClick={() => chooseFilter('all')}>查看全部摊位</button>}
      </div>}
      </div>
    </div>
  </section>;
}
