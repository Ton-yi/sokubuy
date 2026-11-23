import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { MapPin, Search, X } from 'lucide-react';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { fieldChatBoothKey, type FieldChatBooth } from '../lib/field-chat-booths.ts';
import { filterFieldMapBooths } from '../lib/field-map-search.ts';
import FieldTodoRows from './FieldTodoRows.tsx';
import { useFieldSheetDrag } from './useFieldSheetDrag.ts';
import './field-map-search.css';

const noEmptyBooths: readonly FieldChatBooth[] = [];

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
  function close() {
    focusedMapSearch()?.blur();
    onClose();
  }

  return <form className="live-field-map-search-bar" role="search" aria-label="搜索地图摊位"
    onSubmit={event => { event.preventDefault(); onOpen(); focusedMapSearch()?.blur(); }}
    onKeyDown={event => {
      if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    }}>
    <label>
      <Search size={20} aria-hidden="true" />
      <input type="search" inputMode="search" enterKeyHint="search" autoComplete="off" maxLength={300} data-field-map-query data-field-park-nav
        aria-label="搜索摊位号、社团名或描述" placeholder="搜索摊位号、社团名或描述" value={query}
        onFocus={onOpen} onClick={onOpen} onChange={event => onQuery(event.target.value)} />
    </label>
    {open && <button type="button" aria-label="关闭摊位搜索" onClick={close}><X size={20} /></button>}
  </form>;
}

export function FieldMapSearchResults({ groups, emptyBooths = noEmptyBooths, query, renderCard, onOpenEmpty, boothForGroup, onClose, children }: {
  groups: readonly FieldBoothTodo[];
  emptyBooths?: readonly FieldChatBooth[];
  query: string;
  renderCard: (group: FieldBoothTodo) => ReactNode;
  onOpenEmpty: (booth: FieldChatBooth, target: HTMLElement) => void;
  boothForGroup?: (group: FieldBoothTodo) => FieldChatBooth | undefined;
  onClose: () => void;
  children?: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => filterFieldMapBooths(groups, emptyBooths, query, boothForGroup), [groups, emptyBooths, query, boothForGroup]);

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
      if (target instanceof Element && target.matches('input[data-field-map-query]')) snap('high');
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

  return <section ref={panel} className="live-field-map-results" aria-label="地图摊位列表">
    <div className="live-field-map-results-header" data-field-sheet-grip>
      <button type="button" className="live-field-map-results-close" data-no-swipe aria-label="退出摊位搜索" onClick={requestClose}><X size={16} /></button>
      <span className="live-field-map-results-grip" aria-hidden="true" />
    </div>
    <div ref={scroller} className="live-field-map-results-scroll">
      <div className="field-sheet-content">
      {children}
      {visible.groups.length > 0 && <FieldTodoRows groups={visible.groups} renderCard={renderCard} />}
      {visible.emptyBooths.length > 0 && <ul className="live-field-map-empty-booths">{visible.emptyBooths.map(booth =>
        <li key={fieldChatBoothKey(booth)}><button type="button" onClick={event => onOpenEmpty(booth, event.currentTarget)}>
          <MapPin size={19} aria-hidden="true" />
          <span><strong>{booth.code} {booth.boothName}</strong><small>暂无任务</small></span>
        </button></li>)}</ul>}
      {!visible.groups.length && !visible.emptyBooths.length && <p className="field-empty" role="status">
        {query.trim() ? '没有符合条件的摊位' : '暂无可浏览的摊位'}
      </p>}
      </div>
    </div>
  </section>;
}
