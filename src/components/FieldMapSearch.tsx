import { useMemo, useRef, type ReactNode } from 'react';
import { MapPin, Search, X } from 'lucide-react';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { fieldChatBoothKey, type FieldChatBooth } from '../lib/field-chat-booths.ts';
import { filterFieldMapBooths } from '../lib/field-map-search.ts';
import FieldTodoRows from './FieldTodoRows.tsx';
import './field-map-search.css';

const noEmptyBooths: readonly FieldChatBooth[] = [];

function blurMapSearch() {
  const input = document.activeElement;
  if (input instanceof HTMLElement && input.hasAttribute('data-field-map-query')) input.blur();
}

export function FieldMapSearchBar({ open, query, onOpen, onQuery, onClose }: {
  open: boolean;
  query: string;
  onOpen: () => void;
  onQuery: (query: string) => void;
  onClose: () => void;
}) {
  function close() {
    blurMapSearch();
    onClose();
  }

  return <form className="live-field-map-search-bar" role="search" aria-label="搜索地图摊位"
    onSubmit={event => { event.preventDefault(); onOpen(); blurMapSearch(); }}
    onKeyDown={event => {
      if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    }}>
    <label>
      <Search size={20} aria-hidden="true" />
      <input type="search" inputMode="search" enterKeyHint="search" autoComplete="off" maxLength={300} data-field-map-query
        aria-label="搜索摊位号、社团名或描述" placeholder="搜索摊位号、社团名或描述" value={query}
        onFocus={onOpen} onClick={onOpen} onChange={event => onQuery(event.target.value)} />
    </label>
    {open && <button type="button" aria-label="关闭摊位搜索" onClick={close}><X size={20} /></button>}
  </form>;
}

export function FieldMapSearchResults({ groups, emptyBooths = noEmptyBooths, query, renderCard, onOpenEmpty, boothForGroup, children }: {
  groups: readonly FieldBoothTodo[];
  emptyBooths?: readonly FieldChatBooth[];
  query: string;
  renderCard: (group: FieldBoothTodo) => ReactNode;
  onOpenEmpty: (booth: FieldChatBooth, target: HTMLElement) => void;
  boothForGroup?: (group: FieldBoothTodo) => FieldChatBooth | undefined;
  children?: ReactNode;
}) {
  const touchStart = useRef<{ x: number; y: number } | undefined>(undefined);
  const visible = useMemo(() => filterFieldMapBooths(groups, emptyBooths, query, boothForGroup), [groups, emptyBooths, query, boothForGroup]);

  return <section className="live-field-map-results" aria-label="地图摊位列表">
    <span className="live-field-map-results-grip" aria-hidden="true" />
    <div className="live-field-map-results-scroll"
      onTouchStart={event => {
        const finger = event.touches.length === 1 ? event.touches[0] : undefined;
        touchStart.current = finger && { x: finger.clientX, y: finger.clientY };
      }}
      onTouchMove={event => {
        const start = touchStart.current;
        const finger = event.touches.length === 1 ? event.touches[0] : undefined;
        if (!start || !finger) return;
        const dy = finger.clientY - start.y;
        const dx = Math.abs(finger.clientX - start.x);
        if (dy > 12 && dy > dx) {
          touchStart.current = undefined;
          blurMapSearch();
        }
      }}
      onTouchEnd={() => { touchStart.current = undefined; }}
      onTouchCancel={() => { touchStart.current = undefined; }}>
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
  </section>;
}
