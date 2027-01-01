import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, LocateFixed, MapPin, Search, X } from 'lucide-react';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { fieldChatBoothKey, type FieldChatBooth } from '../lib/field-chat-booths.ts';
import {
  countFieldMapSearchFilters,
  filterFieldMapBooths,
  mapSearchDismissOnKey,
  mapSearchFocusOnActivation,
  FIELD_MAP_SEARCH_FILTERS,
  type FieldMapSearchFilter,
  type FieldMapSearchFilterContext,
} from '../lib/field-map-search.ts';
import { observeSoftKeyboardDismiss } from '../lib/field-search-keyboard.ts';
import FieldTodoRows from './FieldTodoRows.tsx';
import { useFieldSheetDrag } from './useFieldSheetDrag.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-map-search.css';

const noEmptyBooths: readonly FieldChatBooth[] = [];

function focusedMapSearch() {
  const input = document.activeElement;
  if (input instanceof HTMLInputElement && input.hasAttribute('data-field-map-query')) return input;
}

function isMapSearchInput(target: EventTarget | null) {
  return target instanceof Element && target.matches('input[data-field-map-query]');
}

export function FieldMapHeaderSearch({ mapSearch, children }: {
  mapSearch: boolean;
  children: (mapSearchExpanded: boolean, setMapSearchExpanded: (expanded: boolean) => void) => ReactNode;
}) {
  const [state, setState] = useState({ open: mapSearch, expanded: mapSearch });
  if (state.open !== mapSearch) setState({ open: mapSearch, expanded: mapSearch });
  const setMapSearchExpanded = useCallback((expanded: boolean) => setState(current =>
    current.open && current.expanded !== expanded ? { open: true, expanded } : current), []);
  return children(mapSearch && (state.open === mapSearch ? state.expanded : mapSearch), setMapSearchExpanded);
}

export function FieldMapSearchBar({ open, query, onOpen, onQuery, onClose, onExpandedChange }: {
  open: boolean;
  query: string;
  onOpen: () => void;
  onQuery: (query: string) => void;
  onClose: () => void;
  /** Header expansion: true on every open and on input focus; false once the keyboard is dismissed. */
  onExpandedChange?: (expanded: boolean) => void;
}) {
  const { t } = useFieldDeepMessages();
  const searchPlaceholder = t('mapSearchPlaceholder');
  const input = useRef<HTMLInputElement>(null);
  // Keyboard/AT activation moves focus to the new input. A tap just opens the results.
  const focusOnOpen = useRef(false);
  // Reset during render so the opening frame is already expanded; closing always retracts.
  const [expansion, setExpansion] = useState({ open, expanded: open });
  if (expansion.open !== open) setExpansion({ open, expanded: open });
  const expanded = open && (expansion.open === open ? expansion.expanded : open);

  useEffect(() => {
    onExpandedChange?.(open);
    if (!open) { focusOnOpen.current = false; return; }
    if (!focusOnOpen.current) return;
    focusOnOpen.current = false;
    input.current?.focus();
  }, [open]);

  function setExpanded(next: boolean) {
    if (!open) return;
    setExpansion(current => current.expanded === next ? current : { ...current, expanded: next });
    onExpandedChange?.(next);
  }

  // Keyboard dismissed: drop focus so the next tap re-expands, and retract the bar between the
  // side buttons. The results drawer stays open and browsable.
  function dismissKeyboard() {
    focusedMapSearch()?.blur();
    setExpanded(false);
  }

  // Android / WKWebView may hide the keyboard without blurring the input: retract on the viewport rebound.
  useEffect(() => {
    if (!expanded) return;
    return observeSoftKeyboardDismiss(() => Boolean(input.current) && focusedMapSearch() === input.current, dismissKeyboard);
  }, [expanded]);

  function close() {
    focusedMapSearch()?.blur();
    onClose();
  }

  function clear() {
    const typing = focusedMapSearch() === input.current && Boolean(input.current);
    onQuery('');
    // Never summon the keyboard from a clear; only keep it if it was already up.
    if (open && typing) input.current?.focus();
  }

  return <form className="live-field-map-search-bar" role="search" aria-label={t('mapSearchBarAria')} data-open={open || undefined}
    data-expanded={expanded || undefined}
    onSubmit={event => { event.preventDefault(); onOpen(); dismissKeyboard(); }}
    onKeyDown={event => {
      if (!open || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (mapSearchDismissOnKey(event.nativeEvent)) { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        dismissKeyboard();
      }
    }}>
    {open ? <label>
      <Search size={20} aria-hidden="true" />
      <input ref={input} type="search" inputMode="search" enterKeyHint="search" autoComplete="off" maxLength={300} data-field-map-query data-field-park-nav
        aria-label={searchPlaceholder} placeholder={searchPlaceholder} value={query}
        onFocus={() => { setExpanded(true); onOpen(); }} onChange={event => onQuery(event.target.value)}
        onBlur={event => {
          // Focus moving to the bar's own clear / close buttons keeps it expanded; anything else retracts it.
          const next = event.relatedTarget;
          if (next instanceof Node && event.currentTarget.form?.contains(next)) return;
          setExpanded(false);
        }} />
    </label> : <button type="button" className="live-field-map-search-trigger" aria-label={searchPlaceholder}
      onClick={event => { focusOnOpen.current = mapSearchFocusOnActivation(event); onOpen(); }}>
      <Search size={20} aria-hidden="true" />
      <span className="live-field-map-search-trigger__text" data-placeholder={query ? undefined : true}>{query || searchPlaceholder}</span>
    </button>}
    {query && <button type="button" className="live-field-map-search-clear" aria-label={t('mapSearchClearAria')}
      // Keep the soft keyboard up: clearing must not blur the focused input.
      onPointerDown={event => event.preventDefault()} onClick={clear}>
      <span aria-hidden="true"><X size={14} strokeWidth={2.6} /></span>
    </button>}
    {open && <button type="button" className="live-field-map-search-close" aria-label={t('mapSearchCloseAria')} onClick={close}><X size={20} /></button>}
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
  const { t } = useFieldDeepMessages();
  const displayCode = useBoothCodeDisplay();
  const filterLabels: Record<FieldMapSearchFilter, string> = {
    all: t('mapSearchFilterAll'), todo: t('mapSearchFilterTodo'), high: t('mapSearchFilterHigh'),
    marked: t('mapSearchFilterMarked'), route: t('mapSearchFilterRoute'),
  };
  const filterShortLabels: Record<FieldMapSearchFilter, string> = {
    all: t('mapSearchFilterAll'), todo: t('mapSearchShortTodo'), high: t('mapSearchShortHigh'),
    marked: t('mapSearchFilterMarked'), route: t('mapSearchShortRoute'),
  };
  const panel = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const gripPress = useRef<{ id: number; y: number }>(undefined);
  // 'all' is the implicit "no chip pressed" state; there is no visible tab for it.
  const [quickFilter, setQuickFilter] = useState<FieldMapSearchFilter>('all');
  const [peek, setPeek] = useState<number | null>(null);
  const [typing, setTyping] = useState(() => Boolean(focusedMapSearch()));

  const counts = useMemo(() => countFieldMapSearchFilters(groups, emptyBooths, query, boothForGroup, filterContext),
    [groups, emptyBooths, query, boothForGroup, filterContext]);
  const showRoute = hasRoute;
  const activeFilter: FieldMapSearchFilter = quickFilter === 'route' && !showRoute ? 'all' : quickFilter;
  const visible = useMemo(() => filterFieldMapBooths(groups, emptyBooths, query, boothForGroup, activeFilter, filterContext),
    [groups, emptyBooths, query, boothForGroup, activeFilter, filterContext]);
  const taskCount = visible.groups.length;
  const emptyCount = visible.emptyBooths.length;
  const total = taskCount + emptyCount;
  const filtered = activeFilter !== 'all';
  const peeked = peek !== null;
  const emptyText = filtered ? t('mapSearchFilteredEmpty', { filter: filterLabels[activeFilter] }) : query.trim() ? t('mapSearchQueryEmpty') : t('mapSearchBrowseEmpty');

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
      if (!isMapSearchInput(event.target)) return;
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

  // Typing state drives the CSS-only "lift to the search bar" height; no per-frame JS.
  useEffect(() => {
    function track(event: FocusEvent) {
      const next = isMapSearchInput(event.type === 'focusin' ? event.target : event.relatedTarget);
      setTyping(next);
      if (next) setPeek(null);
    }
    document.addEventListener('focusin', track);
    document.addEventListener('focusout', track);
    return () => {
      document.removeEventListener('focusin', track);
      document.removeEventListener('focusout', track);
    };
  }, []);

  function requestClose() {
    focusedMapSearch()?.blur();
    snap('closed');
  }

  // Lower the sheet to its single header row so the map stays visible.
  // Measured once per toggle; the motion itself is a pure transform transition.
  function collapse() {
    focusedMapSearch()?.blur();
    const row = head.current;
    setPeek(row ? Math.ceil(row.offsetTop + row.offsetHeight) : 48);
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

  const filters = FIELD_MAP_SEARCH_FILTERS.filter(filter => filter !== 'all' && (filter !== 'route' || showRoute));

  return <section ref={panel} className="live-field-map-results" aria-label={t('mapSearchResultsAria')}
    data-peek={peeked || undefined} data-typing={typing || undefined}
    style={peeked ? { '--field-map-results-peek-visible': `${peek}px` } as CSSProperties : undefined}
    onPointerUp={sheetUp} onPointerCancel={() => { gripPress.current = undefined; }}>
    <div ref={head} className="live-field-map-results-header" data-field-sheet-grip onPointerDown={gripDown}>
      <span className="live-field-map-results-grip" aria-hidden="true" />
      <button type="button" className="live-field-map-results-close" data-no-swipe aria-label={t('mapSearchExitAria')} onClick={requestClose}><X size={18} /></button>
      <div className="live-field-map-filters" role="group" aria-label={t('mapSearchQuickFilterAria')} data-no-swipe>
        {filters.map(filter => {
          const pressed = activeFilter === filter;
          return <button key={filter} type="button" className="live-field-map-filter" data-filter={filter}
            aria-pressed={pressed} aria-label={t('mapSearchFilterChipAria', { label: filterLabels[filter], count: counts[filter] })}
            onClick={() => chooseFilter(filter)}>
            <span>{filterShortLabels[filter]}</span>
            <span className="live-field-map-filter__count" aria-hidden="true">{counts[filter]}</span>
          </button>;
        })}
      </div>
      <button type="button" className="live-field-map-results-peek" data-no-swipe aria-expanded={!peeked}
        aria-label={peeked ? t('mapSearchExpandListAria') : t('mapSearchCollapseListAria')} onClick={togglePeek}>
        {peeked ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
        <span>{peeked ? t('mapSearchExpandBtn') : t('mapSearchCollapseBtn')}</span>
      </button>
    </div>
    {/* Screen-reader-only result count; the visual summary row is intentionally gone. */}
    <p className="live-field-map-results-status" role="status">{total > 0 ? t('mapSearchTotalStatus', { count: total }) : emptyText}</p>
    <div ref={scroller} className="live-field-map-results-scroll" inert={peeked} aria-hidden={peeked || undefined}>
      <div className="field-sheet-content">
      {children}
      {taskCount > 0 && <div className="live-field-map-result-section" data-kind="task" role="group"
        aria-label={t('mapSearchTaskSectionAria', { count: taskCount })} onClick={handleTaskClick}>
        <FieldTodoRows groups={visible.groups} renderCard={renderCard} />
      </div>}
      {emptyCount > 0 && <div className="live-field-map-result-section" data-kind="empty" role="group"
        aria-label={t('mapSearchEmptySectionAria', { count: emptyCount })}>
        {taskCount > 0 && <span className="live-field-map-results-divider" aria-hidden="true" />}
        <ul className="live-field-map-empty-booths">{visible.emptyBooths.map(booth =>
          <li key={fieldChatBoothKey(booth)}>
            <button type="button" className="live-field-map-empty-booth"
              aria-label={t('mapSearchEmptyBoothAria', { code: displayCode(booth.code), name: booth.boothName ? ` ${booth.boothName}` : '' })}
              onClick={event => openEmpty(booth, event.currentTarget)}>
              <span className="live-field-map-empty-booth__icon" aria-hidden="true"><MapPin size={17} /></span>
              <span className="live-field-map-empty-booth__text">
                <strong><span className="live-field-map-empty-booth__code">{displayCode(booth.code)}</span>
                  {booth.boothName && <span className="live-field-map-empty-booth__name">{booth.boothName}</span>}</strong>
                <small><span className="live-field-map-empty-booth__tag">{t('routeEdNoTasks')}</span>
                  {booth.hallName && <span className="live-field-map-empty-booth__hall">{booth.hallName}</span>}</small>
              </span>
              <span className="live-field-map-empty-booth__locate" aria-hidden="true"><LocateFixed size={14} /><span>{t('mapSearchLocateLabel')}</span></span>
            </button>
          </li>)}</ul>
      </div>}
      {total === 0 && <div className="field-empty live-field-map-results-empty">
        <p>{filtered ? t('mapSearchFilterEmptyMsg') : query.trim() ? t('mapSearchQueryEmpty') : t('mapSearchBrowseEmpty')}</p>
        {filtered && <button type="button" className="text-button" onClick={() => chooseFilter('all')}>{t('mapSearchViewAllBtn')}</button>}
      </div>}
      </div>
    </div>
  </section>;
}
