import FieldCachedImage from './FieldCachedImage.tsx';
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Check, Image as ImageIcon, Images, ListChecks, Map as MapIcon, Plus, Trash2, X } from 'lucide-react';
import type { EventMapRow } from '../lib/event-maps.ts';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { buildFieldImageGallery, useFieldImageSource } from '../lib/field-image-gallery.ts';
import { filterFieldMapBooths } from '../lib/field-map-search.ts';
import type { FieldRouteStop } from '../lib/field-route.ts';
import type { FieldSavedRoute } from '../lib/field-route-library.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { classifyTaskCardSwipe, taskCardSwipeIntent } from '../lib/swipe.ts';
import { FieldSearchBox } from './FieldTaskSearch.tsx';
import { useFieldGesture } from './useFieldGesture.ts';
import './live-field-task-card.css';
import './field-route-editor.css';

type ImageKind = 'catalog' | 'booth';
type Point = { x: number; y: number };
type RouteDrag = { ids: ReadonlySet<string>; before?: string; targeted?: true; point: Point; name: string };
type EditorProps = {
  draft: FieldSavedRoute;
  maps: readonly EventMapRow[];
  groups: readonly FieldBoothTodo[];
  scope: FieldTaskLocationScope;
  resolveBooth: (code: string) => FieldRouteStop | undefined;
  onName: (name: string) => void;
  onMapChange: (mapId: string) => void;
  onAdd: (stop: FieldRouteStop) => void;
  onRemove: (ids: readonly string[]) => void;
  onOrder: (stops: FieldRouteStop[]) => void;
  onOpenBooth: (stop: FieldRouteStop, trigger: HTMLElement) => void;
  onSave: () => void;
  onCancel: () => void;
  onPreview: () => void;
  searchTarget: HTMLElement | null;
  footerTarget: HTMLElement | null;
  error?: string;
};

const imageLabels: Record<ImageKind, string> = { catalog: '品书图', booth: '摊位图' };
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const oppositeImage = (kind: ImageKind): ImageKind => kind === 'catalog' ? 'booth' : 'catalog';

function reorderStops(stops: readonly FieldRouteStop[], ids: ReadonlySet<string>, before?: string) {
  const moved = stops.filter(stop => ids.has(stop.boothId));
  const remaining = stops.filter(stop => !ids.has(stop.boothId));
  const index = before === undefined ? remaining.length : remaining.findIndex(stop => stop.boothId === before);
  if (!moved.length || index < 0) return;
  const ordered = [...remaining.slice(0, index), ...moved, ...remaining.slice(index)];
  if (ordered.some((stop, position) => stop !== stops[position])) return ordered;
}

function RouteThumbnail({ group, kind, scope, onToggle }: {
  group?: FieldBoothTodo;
  kind: ImageKind;
  scope: FieldTaskLocationScope;
  onToggle: () => void;
}) {
  const target = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState<string>();
  const entry = useMemo(() => group && buildFieldImageGallery(group.rows).find(image => image.kind === kind), [group, kind]);
  const entries = useMemo(() => visible && entry ? [entry] : [], [entry, visible]);
  const { images } = useFieldImageSource(scope, entries);
  const image = images[0];
  useEffect(() => {
    if (visible || !target.current) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(results => {
      if (!results.some(result => result.isIntersecting)) return;
      observer.disconnect();
      setVisible(true);
    }, { rootMargin: '80px' });
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [visible]);
  return <button ref={target} type="button" className="live-field-task__thumbnail"
    aria-label={`${imageLabels[kind]} · 切换到${imageLabels[oppositeImage(kind)]}`} onClick={onToggle}>
    {image?.url && image.url !== failed ? <FieldCachedImage resource={image.resource} src={image.url} alt={image.alt} loading="lazy" decoding="async"
      draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(image.url)} /> : <ImageIcon size={23} aria-hidden="true" />}
    <span>{imageLabels[kind]}</span>
  </button>;
}

function RouteStopBody({ stop, selecting, selected, onSelect, onOpen, onDrag, children }: {
  stop: FieldRouteStop;
  selecting: boolean;
  selected: boolean;
  onSelect: () => void;
  onOpen: (target: HTMLElement) => void;
  onDrag: (target: HTMLElement) => void;
  children: ReactNode;
}) {
  const gesture = useFieldGesture({
    retainNativeClick: true,
    disabled: !selecting,
    scope: `${stop.mapId}:${stop.boothId}:${selecting}`,
    onSingle: onSelect,
    onDouble: onOpen,
    onHold: onDrag,
  });
  return <button type="button" className="live-field-task__body" aria-pressed={selecting ? selected : undefined}
    {...gesture} onClick={event => {
      if (!selecting) onOpen(event.currentTarget);
      else if (event.detail === 0) onSelect();
    }}>{children}</button>;
}

type DragHandling = {
  list: RefObject<HTMLOListElement | null>;
  ghost: RefObject<HTMLDivElement | null>;
  mapId: string;
  stops: readonly FieldRouteStop[];
  selected: ReadonlySet<string>;
  selecting: boolean;
  onDrag: (drag?: RouteDrag) => void;
  onSwipe: (id: string) => void;
  onOrder: (stops: FieldRouteStop[]) => void;
};

type RoutePress = {
  kind: 'touch' | 'pointer';
  id: number;
  boothId: string;
  row: HTMLElement;
  start: Point;
  point: Point;
  at: number;
  timer?: ReturnType<typeof setTimeout>;
  phase: 'waiting' | 'swipe' | 'drag';
  visual?: RouteDrag;
  remaining?: readonly HTMLElement[];
  moved: boolean;
};

function useRouteDrag(options: DragHandling) {
  const latest = useRef(options);
  const beginBodyDrag = useRef<(target: HTMLElement) => void>(undefined);
  latest.current = options;
  const { list, mapId } = options;

  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const scroller = root.closest<HTMLElement>('.field-main');
    const toolbar = root.closest('.field-route-editor')?.querySelector('.field-route-editor__toolbar');
    let press: RoutePress | undefined;
    let frame = 0;
    let suppressClickUntil = 0;

    function cancel() {
      if (!press) return;
      if (press.phase !== 'waiting') suppressClickUntil = performance.now() + 500;
      clearTimeout(press.timer);
      cancelAnimationFrame(frame);
      press.row.style.removeProperty('--route-swipe-transform');
      if (press.phase === 'drag') latest.current.onDrag();
      press = undefined;
    }

    function start(target: EventTarget | null, kind: RoutePress['kind'], id: number, x: number, y: number, at: number) {
      if (!(target instanceof Element)) return;
      const row = target.closest<HTMLElement>('[data-route-stop]');
      const boothId = row?.dataset.routeStop;
      if (!row || !boothId || !root?.contains(row)) return;
      cancel();
      suppressClickUntil = 0;
      const next: RoutePress = { kind, id, boothId, row, start: { x, y }, point: { x, y }, at, phase: 'waiting', moved: false };
      press = next;
      // The body resolves taps and holds together while it is selecting.
      if (latest.current.selecting && target.closest('.live-field-task__body')) return;
      next.timer = setTimeout(() => beginDrag(next), 520);
    }

    function beginDrag(next: RoutePress) {
      if (!root || press !== next || next.phase !== 'waiting' || !next.row.isConnected || next.row.closest('[hidden],[inert]')) return;
      const { selected, stops, onDrag } = latest.current;
      const stop = stops.find(item => item.boothId === next.boothId);
      if (!stop) { cancel(); return; }
      const ids = selected.has(next.boothId) ? new Set(selected) : new Set([next.boothId]);
      next.phase = 'drag';
      next.remaining = Array.from(root.querySelectorAll<HTMLElement>('[data-route-stop]')).filter(item => !ids.has(item.dataset.routeStop ?? ''));
      next.visual = { ids, name: stop.boothCode, point: next.point };
      onDrag(next.visual);
      frame = requestAnimationFrame(trackDrag);
    }

    beginBodyDrag.current = target => {
      if (press?.row.contains(target)) beginDrag(press);
    };

    function dropBefore(items: readonly HTMLElement[], y: number) {
      let left = 0;
      let right = items.length;
      while (left < right) {
        const middle = (left + right) >>> 1;
        const rect = items[middle].getBoundingClientRect();
        if (rect.top + rect.height / 2 <= y) left = middle + 1;
        else right = middle;
      }
      return items[left]?.dataset.routeStop;
    }

    function trackDrag() {
      if (!press?.visual || !press.remaining) return;
      const { x, y } = press.point;
      if (latest.current.ghost.current) {
        latest.current.ghost.current.style.left = `${x}px`;
        latest.current.ghost.current.style.top = `${y}px`;
      }
      if (press.moved) {
        if (scroller) {
          const bounds = scroller.getBoundingClientRect();
          const toolbarBottom = toolbar?.getBoundingClientRect().bottom ?? bounds.top;
          const top = Math.max(bounds.top, toolbarBottom) + 38;
          const bottom = bounds.bottom - 90;
          if (top < bottom && y < top) scroller.scrollTop -= Math.min(18, (top - y) / 3);
          else if (top < bottom && y > bottom) scroller.scrollTop += Math.min(18, (y - bottom) / 3);
        }
        const before = dropBefore(press.remaining, y);
        if (!press.visual.targeted || before !== press.visual.before) {
          press.visual = { ...press.visual, before, targeted: true, point: { x, y } };
          latest.current.onDrag(press.visual);
        }
      }
      frame = requestAnimationFrame(trackDrag);
    }

    function move(event: Event, kind: RoutePress['kind'], id: number, x: number, y: number) {
      if (press?.kind !== kind || press.id !== id) return;
      if (press.row.closest('[hidden],[inert]')) { cancel(); return; }
      const dx = x - press.start.x;
      const dy = y - press.start.y;
      press.point = { x, y };
      if (press.phase === 'waiting') {
        const intent = taskCardSwipeIntent(dx, dy);
        if (intent === 'vertical' || !intent && Math.abs(dy) > 16) { cancel(); return; }
        if (intent !== 'horizontal') return;
        clearTimeout(press.timer);
        press.phase = 'swipe';
      }
      if (event.cancelable) event.preventDefault();
      if (press.phase === 'swipe') press.row.style.setProperty('--route-swipe-transform', `translateX(${Math.max(-36, Math.min(36, dx * .6))}px)`);
      else if (Math.abs(dy) > 6) press.moved = true;
    }

    function end(event: Event, kind: RoutePress['kind'], id: number, x: number, y: number) {
      if (press?.kind !== kind || press.id !== id) return;
      const current = press;
      if (current.phase !== 'waiting' && event.cancelable) event.preventDefault();
      cancel();
      if (current.row.closest('[hidden],[inert]')) return;
      if (current.phase === 'swipe') {
        const direction = classifyTaskCardSwipe({ x: x - current.start.x, y: y - current.start.y, durationMs: event.timeStamp - current.at }, true);
        if (direction) latest.current.onSwipe(current.boothId);
      }
      if (current.visual && current.remaining && current.moved) {
        const bounds = root?.getBoundingClientRect();
        if (!bounds || x < bounds.left - 24 || x > bounds.right + 24) return;
        const ordered = reorderStops(latest.current.stops, current.visual.ids, dropBefore(current.remaining, y));
        if (ordered) latest.current.onOrder(ordered);
      }
    }

    function pointerDown(event: PointerEvent) {
      if (event.pointerType !== 'touch' && event.button === 0 && event.isPrimary) start(event.target, 'pointer', event.pointerId, event.clientX, event.clientY, event.timeStamp);
    }
    function pointerMove(event: PointerEvent) {
      if (event.pointerType !== 'touch') move(event, 'pointer', event.pointerId, event.clientX, event.clientY);
    }
    function pointerEnd(event: PointerEvent) {
      if (event.pointerType !== 'touch') end(event, 'pointer', event.pointerId, event.clientX, event.clientY);
    }
    function pointerCancel(event: PointerEvent) {
      if (press?.kind === 'pointer' && press.id === event.pointerId) cancel();
    }
    function touchStart(event: TouchEvent) {
      if (event.touches.length !== 1) { cancel(); return; }
      const touch = event.touches[0];
      start(event.target, 'touch', touch.identifier, touch.clientX, touch.clientY, event.timeStamp);
    }
    function touchMove(event: TouchEvent) {
      if (event.touches.length !== 1) { cancel(); return; }
      const touch = event.touches[0];
      move(event, 'touch', touch.identifier, touch.clientX, touch.clientY);
    }
    function touchEnd(event: TouchEvent) {
      const touch = Array.from(event.changedTouches).find(item => item.identifier === press?.id);
      if (touch) end(event, 'touch', touch.identifier, touch.clientX, touch.clientY);
    }
    function click(event: MouseEvent) {
      if (event.detail && performance.now() < suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickUntil = 0;
      }
    }
    function contextMenu(event: Event) {
      if (press?.kind === 'touch' && event.cancelable) event.preventDefault();
    }

    root.addEventListener('pointerdown', pointerDown);
    window.addEventListener('pointermove', pointerMove, true);
    window.addEventListener('pointerup', pointerEnd, true);
    window.addEventListener('pointercancel', pointerCancel, true);
    window.addEventListener('blur', cancel);
    root.addEventListener('touchstart', touchStart, { passive: true });
    root.addEventListener('touchmove', touchMove, { passive: false });
    root.addEventListener('touchend', touchEnd, { passive: false });
    root.addEventListener('touchcancel', cancel, { passive: true });
    root.addEventListener('click', click, true);
    root.addEventListener('contextmenu', contextMenu);
    return () => {
      beginBodyDrag.current = undefined;
      cancel();
      root.removeEventListener('pointerdown', pointerDown);
      window.removeEventListener('pointermove', pointerMove, true);
      window.removeEventListener('pointerup', pointerEnd, true);
      window.removeEventListener('pointercancel', pointerCancel, true);
      window.removeEventListener('blur', cancel);
      root.removeEventListener('touchstart', touchStart);
      root.removeEventListener('touchmove', touchMove);
      root.removeEventListener('touchend', touchEnd);
      root.removeEventListener('touchcancel', cancel);
      root.removeEventListener('click', click, true);
      root.removeEventListener('contextmenu', contextMenu);
    };
  }, [list, mapId]);
  return beginBodyDrag;
}

export default function FieldRouteEditor(props: EditorProps) {
  return <RouteEditor key={props.draft.id} {...props} />;
}

function RouteEditor({ draft, maps, groups, scope, resolveBooth, onName, onMapChange, onAdd, onRemove, onOrder, onOpenBooth,
  onSave, onCancel, onPreview, searchTarget, footerTarget, error }: EditorProps) {
  const list = useRef<HTMLOListElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [imageKind, setImageKind] = useState<ImageKind>('catalog');
  const [imageOverrides, setImageOverrides] = useState<ReadonlyMap<string, ImageKind>>(() => new Map());
  const [selection, setSelection] = useState<ReadonlySet<string>>();
  const [drag, setDrag] = useState<RouteDrag>();
  const stops = draft.stops;
  const ids = new Set(stops.map(stop => stop.boothId));
  const selected = new Set([...(selection ?? [])].filter(id => ids.has(id)));
  const byBooth = useMemo(() => new Map(groups.filter(group => group.task.eventMapId === draft.mapId && group.task.boothIsMapped !== false)
    .map(group => [group.task.eventBoothId, group])), [groups, draft.mapId]);

  function toggleSelection(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelection(next);
  }

  const beginBodyDrag = useRouteDrag({ list, ghost, mapId: draft.mapId, stops, selected, selecting: Boolean(selection),
    onDrag: setDrag, onSwipe: toggleSelection, onOrder });

  function add(stop: FieldRouteStop | undefined) {
    if (!stop || stop.mapId !== draft.mapId) {
      setNotice('请输入完整摊位号，或选择有任务的摊位。');
      return;
    }
    if (ids.has(stop.boothId)) { setNotice(`${stop.boothCode} 已在路线中。`); return; }
    onAdd(stop);
    setQuery('');
    setNotice(`已追加 ${stop.boothCode}`);
  }

  function changeHall(mapId: string) {
    if (mapId === draft.mapId) return;
    onMapChange(mapId);
    setQuery('');
    setNotice('');
    setSelection(undefined);
    setImageOverrides(new Map());
  }

  function remove(routeIds: readonly string[]) {
    if (!routeIds.length) return;
    onRemove(routeIds);
    setNotice(`已从路线移除 ${routeIds.length} 个摊位`);
    if (selection) setSelection(new Set([...selected].filter(id => !routeIds.includes(id))));
  }

  function moveBy(idsToMove: ReadonlySet<string>, direction: 'up' | 'down') {
    const active = stops.filter(stop => idsToMove.has(stop.boothId));
    if (!active.length) return;
    const edge = stops.indexOf(direction === 'up' ? active[0] : active[active.length - 1]);
    const neighbour = stops[edge + (direction === 'up' ? -1 : 1)];
    if (!neighbour) return;
    const before = direction === 'up' ? neighbour.boothId : stops.slice(edge + 2).find(stop => !idsToMove.has(stop.boothId))?.boothId;
    const ordered = reorderStops(stops, idsToMove, before);
    if (ordered) onOrder(ordered);
  }

  const activeBlock = stops.filter(stop => selected.has(stop.boothId));
  const searchBox = <FieldSearchBox query={query} compact inputRef={input}
    label="搜索要添加的摊位" placeholder="搜索或输入完整摊位号" maxLength={100}
    onQuery={value => { setQuery(value); setNotice(''); }} onSubmit={() => {
      if (query.trim()) add(resolveBooth(query));
    }} results={() => {
      const candidates = filterFieldMapBooths([...byBooth.values()].filter(group => !ids.has(group.task.eventBoothId)), [], query).groups.slice(0, 12);
      if (!candidates.length) return null;
      return <ul className="field-route-editor__candidates" aria-label="有任务的摊位">
        {candidates.map(({ task }) => <li key={task.eventBoothId}><button type="button" onClick={() => {
          input.current?.focus({ preventScroll: true });
          add({ mapId: task.eventMapId, boothId: task.eventBoothId, boothCode: task.boothCode, visited: false });
        }}><Plus size={16} aria-hidden="true" /><strong>{task.boothCode}</strong>{task.boothName && <span>{task.boothName}</span>}</button></li>)}
      </ul>;
    }} />;
  const footer = <div className="field-route-editor__footer">
    <button type="button" className="primary field-route-editor__preview" onClick={onPreview}><MapIcon size={15} aria-hidden="true" />预览</button>
    <button type="button" className="text-button" onClick={onCancel}>退出编辑</button>
    <button type="button" className="primary" disabled={!draft.name.trim()} onClick={onSave}>保存路线</button>
  </div>;
  return <section className="field-route-editor" aria-label="编排路线" data-no-swipe>
    {searchTarget && createPortal(searchBox, searchTarget)}
    <div className="field-route-editor__settings">
      <input aria-label="路线名" placeholder="路线名" value={draft.name} maxLength={80} onChange={event => onName(event.target.value)} />
      <select aria-label="所属展厅" value={draft.mapId} onChange={event => changeHall(event.target.value)}>
        {maps.map(map => <option key={map.id} value={map.id}>{map.hall?.name ? `${map.hall.name} · ${map.name}` : map.name}</option>)}
      </select>
    </div>
    <div className="live-field-task-filter-bar field-route-editor__toolbar">
      <div className="field-route-editor__actions">
        <span role="status">{selection ? `已选 ${selected.size} 个摊位` : `${stops.length} 个摊位`}</span>
        {selection ? <>
          <button type="button" className="text-button" aria-label="上移所选" disabled={!activeBlock.length || activeBlock[0] === stops[0]}
            onClick={() => moveBy(selected, 'up')}><ArrowUp size={15} aria-hidden="true" /></button>
          <button type="button" className="text-button" aria-label="下移所选" disabled={!activeBlock.length || activeBlock.at(-1) === stops.at(-1)}
            onClick={() => moveBy(selected, 'down')}><ArrowDown size={15} aria-hidden="true" /></button>
          <button type="button" className="text-button" disabled={!selected.size} onClick={() => remove([...selected])}>删除所选</button>
          <button type="button" className="text-button" onClick={() => setSelection(undefined)}>结束多选</button>
        </> : <>
          <button type="button" className="text-button" disabled={!stops.length} onClick={() => {
            setImageKind(oppositeImage(imageKind)); setImageOverrides(new Map());
          }}><Images size={15} aria-hidden="true" />全看{imageLabels[oppositeImage(imageKind)]}</button>
          <button type="button" className="text-button" disabled={!stops.length} onClick={() => setSelection(new Set())}>
            <ListChecks size={15} aria-hidden="true" />多选</button>
          <button type="button" className="text-button" disabled={!stops.length} onClick={() => remove([...ids])}>
            <Trash2 size={14} aria-hidden="true" />清空</button>
        </>}
      </div>
    </div>
    {notice && <p className="field-route-editor__notice" role="status">{notice}</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    <ol ref={list} className="field-task-list field-route-editor__list field-list-motion" data-list-content="tasks" aria-label="路线摊位顺序"
      data-drop-end={drag?.targeted && !drag.before ? true : undefined}>
      {stops.map((stop, index) => {
        const group = byBooth.get(stop.boothId);
        const kind = imageOverrides.get(stop.boothId) ?? imageKind;
        const products = group?.summary.products.map(({ name, quantity, unitPriceMinor }) =>
          `${name} ${unitPriceMinor === null ? '—' : yen.format(unitPriceMinor)} ×${quantity}`).join(' · ');
        const total = group?.summary.totalMinor;
        return <li key={stop.boothId} className="live-field-task field-route-editor__stop" data-route-stop={stop.boothId}
          data-check="true" data-check-side="left" data-selected={selected.has(stop.boothId)}
          data-picked={drag?.ids.has(stop.boothId) || undefined} data-drop-before={drag?.before === stop.boothId || undefined}
          onKeyDown={event => {
            if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
            event.preventDefault();
            moveBy(selected.has(stop.boothId) ? selected : new Set([stop.boothId]), event.key === 'ArrowUp' ? 'up' : 'down');
          }}>
          <div className="live-field-task__face">
            <button type="button" className="live-field-task__check" data-route-remove={!selection || undefined}
              aria-label={selection ? `选择 ${stop.boothCode}` : `从路线移除 ${stop.boothCode}`}
              aria-pressed={selection ? selected.has(stop.boothId) : undefined}
              onClick={() => selection ? toggleSelection(stop.boothId) : remove([stop.boothId])}>
              <span className="live-field-task__check-mark">{selection ? <Check size={16} aria-hidden="true" /> : <X size={15} aria-hidden="true" />}</span>
            </button>
            <div className="live-field-task__row">
              <RouteStopBody stop={stop} selecting={Boolean(selection)} selected={selected.has(stop.boothId)}
                onSelect={() => toggleSelection(stop.boothId)} onOpen={target => onOpenBooth(stop, target)}
                onDrag={target => beginBodyDrag.current?.(target)}>
                <strong className="live-field-task__title"><span className="field-route-editor__order">{index + 1}</span>
                  <span className="live-field-task__heading">{stop.boothCode}</span>
                  {group?.task.boothName && <span className="live-field-task__circle">{group.task.boothName}</span>}</strong>
                <span className="live-field-task__products">{products || '暂无任务'}</span>
                {group && <span className="live-field-task__total"><span>合计</span> {total == null ? '待补价' : yen.format(total)}</span>}
              </RouteStopBody>
              <RouteThumbnail group={group} kind={kind} scope={scope} onToggle={() => setImageOverrides(previous => new Map(previous).set(stop.boothId, oppositeImage(kind)))} />
            </div>
          </div>
        </li>;
      })}
    </ol>
    {!stops.length && <p className="field-route-editor__empty">这条路线还没有摊位。可搜索摊位，或从地图上追加。</p>}
    {footerTarget && createPortal(footer, footerTarget)}
    {drag && createPortal(<div ref={ghost} className="field-route-editor__ghost" style={{ left: drag.point.x, top: drag.point.y }} aria-hidden="true">
      {drag.ids.size > 1 ? `${drag.ids.size} 个摊位` : drag.name}
    </div>, document.body)}
  </section>;
}
