import { highestPriority, isDemandPriority } from '../domain/priority.ts';
import { FieldPriorityPill } from './FieldPriorityPill.tsx';
import { NOTICE_DURATION_MS } from './useNoticeTimeout.ts';
import { useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AppearanceSwitcher } from '../ui/index.ts';
import { liveQuery } from 'dexie';
import { useFieldBackdropDismiss } from './useFieldBackdropDismiss.ts';
import { FieldSheetLayers, handleFieldPanelKey } from './FieldSheetSubpanel.tsx';
import { ArrowLeft, Check, CheckCircle2, ChevronRight, ClipboardList, CloudOff, ListChecks, Map as MapIcon, MapPin, Minus, Plus, Search, X } from 'lucide-react';
import { DEMO_ACTORS } from '../data/demo.ts';
import { normalizeBoothText, type PurchaseRecord, type WorkbenchState } from '../domain/index.ts';
import { commitDemo, loadDemo, saveFieldRehearsalRequest, type ActivityRehearsal } from '../lib/demo-store.ts';
import { buildFieldBooths, createFieldRehearsal, findFieldRecords, parseFieldPurchase, purchaseDraft } from '../lib/field-view.ts';
import { operationId } from '../lib/id.ts';
import type { EventMapRow } from '../lib/event-maps.ts';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import type { FixtureHall } from '../lib/fixture-rehearsal.ts';
import { SharedDemandTasks } from './CloudDemandImport.tsx';
import EventMapSelector from './EventMapSelector.tsx';
import FieldMapCanvas, { type FieldMapBackground } from './FieldMapCanvas.tsx';
import { FieldImageGallery } from './FieldPhotoGallery.tsx';
import { useFieldSheetDrag } from './useFieldSheetDrag.ts';
import { mapSheetExpandLabel } from './fieldMapSheetDrag.ts';
import type { MapSheetDragMode, MapSheetLevel } from '../lib/field-map-sheet-motion.ts';
import { fieldEditorScrollDelta } from '../lib/field-viewport.ts';
import { useFieldSheetEditorVisibility } from './useFieldViewport.ts';
import { FieldDetailHeader, type FieldDetailHeaderOptions } from './FieldDetailHeader.tsx';
import { useSwipe } from './useSwipe.ts';
import './field-page.css';

type Tab = 'map' | 'tasks' | 'differences';
type Draft = ReturnType<typeof purchaseDraft>;
type DraftEntry = { value: Draft; initial: string; recordId: string | null };
export interface FieldActivity extends ActivityRehearsal {
  eventName: string;
  eventDay?: string | null;
  venueName?: string;
  hallName: string;
  background?: FieldMapBackground;
}
export type FieldSharedRequests = { onRefresh: () => void } & (
  { status: 'loading' } | { status: 'error'; error: string } | { status: 'ready'; rows: readonly CloudDemandTask[] }
);
type Props = {
  onBack: () => void;
  activity?: FieldActivity;
  maps?: readonly EventMapRow[];
  onMapChange?: (id: string) => void;
  mapListNotice?: ReactNode;
  sharedRequests?: FieldSharedRequests;
  fixture?: { hall: FixtureHall; generation: number };
};
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const money = (amount: number | null) => amount === null ? '待补价' : yen.format(amount);
const resultLabels = { not_recorded: '待记录', purchased: '全部买到', partial: '部分买到', unavailable: '无货', cancelled: '已取消' };
const dirty = (entry: DraftEntry) => JSON.stringify(entry.value) !== entry.initial;
const noSharedRows: readonly CloudDemandTask[] = [];
// Retain local-preview input when hash-history navigation remounts this screen.
// Saved purchase facts still live only in demo-store; a hard unload warns below.
const retainedDrafts = new Map<string, Record<string, DraftEntry>>();

type MapSheet = {
  identity: string;
  level: MapSheetLevel;
  onLevel: (level: MapSheetLevel) => void;
  control?: RefObject<((level: MapSheetLevel, onSettled?: () => void) => void) | null>;
  productRows: number;
  onSubpanelChange?: (open: boolean) => void;
  /** 'snap' (default) = three stops; 'free' = stepless drawer that parks where released. */
  dragMode?: MapSheetDragMode;
  /** Host-owned free parking height, so a remounted drawer reopens where it was parked. */
  parkedHeightRef?: { current: number | undefined };
  /** Free mode: the height the drawer rests at / heads to; `undefined` once closed or back in snap mode. */
  onParkedChange?: (height: number | undefined) => void;
};

export function FieldSheet({ title, close, beforeClose, restoreTo, children, label = '摊位详情', closeLabel, initialFocus, dragBody = false, dismissDisabled = false, mapSheet, settingsList = false, detailHeader, headerAction, revealEditor = false, navigation, back, stacked = false }: {
  title: string; close: () => boolean | void; beforeClose?: () => boolean; restoreTo: HTMLElement | SVGElement | null; children: ReactNode;
  label?: string; closeLabel?: string; initialFocus?: string; dragBody?: boolean; dismissDisabled?: boolean; mapSheet?: MapSheet; settingsList?: boolean;
  detailHeader?: FieldDetailHeaderOptions; headerAction?: ReactNode; revealEditor?: boolean; navigation?: RefObject<HTMLElement | null>;
  back?: { label?: string; onBack: () => void };
  stacked?: boolean;
}) {
  const panel = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const parentLayers = useContext(FieldSheetLayers);
  const mapPreview = Boolean(mapSheet);
  const freeMapSheet = mapSheet?.dragMode === 'free';
  const titleId = useId();
  const closeRef = useRef(close);
  closeRef.current = close;
  function closeFromSurface(): boolean {
    if (host.current?.firstElementChild || document.querySelector('dialog[open]')) return false;
    return closeRef.current() !== false;
  }
  const requestCloseRef = useRef<() => void>(() => {});
  const backdropHandlers = useFieldBackdropDismiss(() => requestCloseRef.current());
  useFieldSheetEditorVisibility(panel, Boolean(detailHeader) || revealEditor);
  const returnAfterDeferral = useRef<MapSheetLevel | null>(null);
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const snap = useFieldSheetDrag(panel, closeFromSurface, dragBody, dismissDisabled, {
    beforeClose: () => beforeCloseRef.current?.() !== false,
    nativeScroll: settingsList,
    mapSheet: mapSheet && { level: mapSheet.level, onLevel(level) {
      if (level !== 'high') returnAfterDeferral.current = null;
      mapSheet.onLevel(level);
    }, free: freeMapSheet, parked: mapSheet.parkedHeightRef, onParkedChange: mapSheet.onParkedChange },
  });
  function activeMapLevel(fallback: MapSheetLevel) {
    return (panel.current?.dataset.mapTargetLevel as MapSheetLevel | undefined) ?? fallback;
  }
  const deferralSpace = useRef<(expand: boolean) => void>(() => {});
  deferralSpace.current = expand => {
    if (!mapSheet) return;
    const level = activeMapLevel(mapSheet.level);
    if (expand && level !== 'high') {
      returnAfterDeferral.current = level;
      snap('high');
    } else if (!expand && returnAfterDeferral.current) {
      const level = returnAfterDeferral.current;
      returnAfterDeferral.current = null;
      snap(level);
    }
  };
  const onSubpanelChange = mapSheet?.onSubpanelChange;
  const layers = useMemo(() => ({ host, backdrop, navigation, onSubpanelChange, deferralSpace: mapPreview ? deferralSpace : undefined }),
    [navigation, mapPreview, onSubpanelChange]);
  useEffect(() => { if (!mapPreview) returnAfterDeferral.current = null; }, [mapPreview]);
  useImperativeHandle(mapSheet?.control, () => snap, [snap]);
  const currentSheet = useRef(mapSheet);
  currentSheet.current = mapSheet;
  const previousIdentity = useRef(mapSheet?.identity);
  useLayoutEffect(() => {
    const next = currentSheet.current;
    const previous = previousIdentity.current;
    previousIdentity.current = next?.identity;
    const drawer = panel.current;
    if (!previous || !next || next.identity === previous || !drawer) return;
    returnAfterDeferral.current = null;
    // A free drawer keeps its parked height across booths (stops().middle is the
    // parking memory); only the reading position resets to the top.
    drawer.scrollTop = 0;
    if (drawer.dataset.sheetMotion && drawer.dataset.sheetMotion !== 'rest') {
      // A free drawer lets an in-flight park / expand land where it was heading.
      snap(next.dragMode === 'free' ? (drawer.dataset.mapTargetLevel as MapSheetLevel | undefined) ?? next.level : next.level);
    }
  }, [mapSheet?.identity, snap]);
  const requestClose = () => {
    if (beforeCloseRef.current?.() === false) return;
    if (dismissDisabled) return;
    if (mapSheet) snap('closed');
    else if (!host.current?.firstElementChild && !document.querySelector('dialog[open]')) snap('closed');
  };
  requestCloseRef.current = requestClose;
  const backRef = useRef(back);
  backRef.current = back;
  const keyState = useRef({ requestClose, level: mapSheet?.level });
  keyState.current = { requestClose, level: mapSheet?.level };
  const tabbing = useRef(false);

  function revealPreviewFocus(target: HTMLElement) {
    const drawer = panel.current;
    const grip = drawer?.firstElementChild;
    if (mapSheet?.level !== 'middle' || !drawer || !grip || !drawer.contains(target) || grip.contains(target) || host.current?.firstElementChild) return;
    const bounds = target.getBoundingClientRect();
    const clipped = bounds.top < grip.getBoundingClientRect().bottom || bounds.bottom > drawer.getBoundingClientRect().bottom;
    if (!target.matches('textarea[data-field-comment]') && !(tabbing.current && clipped)) return;
    snap('high', () => {
      if (document.activeElement !== target || !drawer.contains(target)) return;
      const delta = fieldEditorScrollDelta(target.getBoundingClientRect(), grip.getBoundingClientRect().bottom, drawer.getBoundingClientRect().bottom);
      if (delta) drawer.scrollBy({ top: delta, behavior: 'instant' });
    });
  }

  useLayoutEffect(() => {
    const drawer = panel.current;
    const page = drawer?.closest<HTMLElement>('.live-field-page');
    if (!mapPreview || !drawer || !page) return;
    const measure = () => {
      if (drawer.dataset.sheetMotion && drawer.dataset.sheetMotion !== 'rest') return;
      const height = page.getBoundingClientRect().bottom - drawer.getBoundingClientRect().top;
      page.style.setProperty('--live-field-map-sheet-height', Math.max(0, height) + 'px');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(drawer);
    return () => {
      observer.disconnect();
      page.style.removeProperty('--live-field-map-sheet-height');
    };
  }, [mapPreview]);
  const restoration = useRef(restoreTo);
  restoration.current = restoreTo;
  useEffect(() => {
    const previous = document.activeElement;
    // Only the root FieldSheet owns the body scroll lock; stacked children rely
    // on the root's lock so cleanup cannot race with the parent restoring overflow.
    const overflow = document.body.style.overflow;
    if (!stacked) document.body.style.overflow = 'hidden';
    if (!host.current?.firstElementChild && !panel.current?.contains(document.activeElement)) {
      (panel.current?.querySelector<HTMLElement>(initialFocus ?? 'button') ?? panel.current?.querySelector('button'))?.focus({ preventScroll: true });
    }
    let tabReset: number | undefined;
    function keydown(event: KeyboardEvent) {
      if (!panel.current || host.current?.firstElementChild) return;
      const { requestClose, level } = keyState.current;
      // The exposed part of the map remains keyboard-accessible in both preview sizes.
      if (event.key === 'Tab' && level && level !== 'high') {
        // The browser chooses the next control as the default action of this keypress.
        if (level === 'middle' && !event.defaultPrevented) {
          tabbing.current = true;
          window.clearTimeout(tabReset);
          tabReset = window.setTimeout(() => { tabbing.current = false; }, 0);
        }
        return;
      }
      // When a back handler is provided and we're inside a focused subpage (no
      // subpanel or open dialog), Escape pops up a level instead of closing.
      if (event.key === 'Escape' && backRef.current && !event.defaultPrevented &&
        !document.querySelector('dialog[open]:not([data-field-navigation-dialog])')) {
        event.preventDefault();
        backRef.current.onBack();
        return;
      }
      handleFieldPanelKey(event, panel.current, requestClose, navigation?.current);
    }
    document.addEventListener('keydown', keydown);
    return () => {
      if (!stacked) document.body.style.overflow = overflow;
      document.removeEventListener('keydown', keydown);
      window.clearTimeout(tabReset);
      tabbing.current = false;
      const target = restoration.current ?? previous;
      const active = document.activeElement;
      const usingMap = mapPreview && active?.closest('.live-field-workspace, .field-rehearsal .field-frame') && !active.closest('[inert]');
      if (!usingMap && !navigation?.current?.contains(active) && (target instanceof HTMLElement || target instanceof SVGElement) &&
        target.isConnected && target.getClientRects().length && !target.closest('[inert]')) {
        target.focus({ preventScroll: true });
      }
    };
  }, [initialFocus, navigation, mapPreview, stacked]);

  // When stacked, lock the underlying parent sheet while mounted so focus, Tab,
  // and clicks naturally yield to this child drawer.
  useLayoutEffect(() => {
    if (!stacked) return;
    const parentBackdrop = parentLayers?.backdrop.current;
    if (!parentBackdrop) return;
    const previousInert = parentBackdrop.inert;
    parentBackdrop.inert = true;
    return () => { parentBackdrop.inert = previousInert; };
  }, [stacked, parentLayers]);
  const content = <FieldSheetLayers.Provider value={layers}>
    <div ref={backdrop} className="field-backdrop" data-map-preview={mapPreview || undefined}
      data-stacked={stacked || undefined} data-field-sheet-stacked={stacked ? '' : undefined}
      data-map-product-rows={mapSheet ? Math.min(2, mapSheet.productRows) : undefined} {...(mapSheet ? {} : backdropHandlers)}
      onClickCapture={event => {
        // A queued activation can still name a control in the now-inert drawer.
        // Portal events share this React ancestry, but their DOM targets are in the editing layer.
        if (host.current?.firstElementChild && event.currentTarget.contains(event.target as Node)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      <section className="field-sheet" ref={panel} role="dialog" aria-modal={!navigation && (!mapSheet || mapSheet.level === 'high') || undefined} aria-labelledby={titleId}
        data-drag-body={dragBody || undefined} data-map-level={mapSheet?.level}
        data-map-drag-mode={freeMapSheet ? 'free' : undefined}
        data-settings-sheet={settingsList ? '' : undefined}
        data-booth-detail={detailHeader ? true : undefined} onClick={event => event.stopPropagation()}
        onFocusCapture={event => revealPreviewFocus(event.target)}>
        <div className="field-sheet-grip">
          {mapSheet ? <button type="button" className="field-detail-expand" aria-label={mapSheetExpandLabel(mapSheet.level, freeMapSheet)}
            onClick={() => {
              const activeLevel = activeMapLevel(mapSheet.level);
              // Free: 'middle' is the parked height (or the default middle stop before any park).
              if (freeMapSheet) snap(activeLevel === 'high' ? 'middle' : 'high');
              else snap(activeLevel === 'middle' ? 'high' : 'middle');
            }}
            onKeyDown={event => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
              event.preventDefault();
              const activeLevel = activeMapLevel(mapSheet.level);
              if (freeMapSheet) {
                if (event.key === 'ArrowUp') snap('high');
                else snap(activeLevel === 'high' ? 'middle' : 'closed');
                return;
              }
              if (event.key === 'ArrowUp') snap(activeLevel === 'low' ? 'middle' : 'high');
              else snap(activeLevel === 'high' ? 'middle' : activeLevel === 'middle' ? 'low' : 'closed');
            }}><span className="field-sheet-handle" /></button> : <div className="field-sheet-handle" />}
          {detailHeader ? <FieldDetailHeader {...detailHeader} anchorMenu={mapSheet?.level === 'low' || mapSheet?.level === 'middle'}
            title={title} titleId={titleId} onClose={requestClose} closeLabel={closeLabel ?? ('关闭' + label)} />
            : <header data-has-back={back ? '' : undefined}>
              {back && <button type="button" data-no-swipe className="field-icon-button field-sheet-back"
                aria-label={back.label ?? '返回上一级'} onClick={back.onBack}><ArrowLeft size={20} aria-hidden="true" /></button>}
              <div><small>{label} · {mapSheet && mapSheet.level !== 'high' ? '上滑展开' : '下滑收起'}</small><h2 id={titleId}>{title}</h2></div>
              {headerAction ? (
                <div className="field-sheet-head-actions" data-no-swipe>
                  {headerAction}
                  <button type="button" data-no-swipe className="field-icon-button" onClick={requestClose} aria-label={closeLabel ?? ('关闭' + label)}><X size={21} /></button>
                </div>
              ) : (
                <button type="button" data-no-swipe className="field-icon-button" onClick={requestClose} aria-label={closeLabel ?? ('关闭' + label)}><X size={21} /></button>
              )}
            </header>}
        </div>
        <div className="field-sheet-content">{children}</div>
      </section>
    </div>
    <div ref={host} className="field-sheet-subpanel-host" />
  </FieldSheetLayers.Provider>;
  if (stacked) return createPortal(content, parentLayers?.host.current ?? document.body);
  return content;
}

export default function FieldPage(props: Props) {
  const scope = props.fixture ? `fixture:${props.fixture.generation}:${props.fixture.hall.map.id}`
    : props.activity ? `activity:${props.activity.scope}:${props.activity.map.id}` : 'demo';
  return <FieldWorkbench key={scope} scope={scope} {...props} />;
}

function FieldWorkbench({ onBack, activity, scope, maps, onMapChange, mapListNotice, sharedRequests, fixture }: Props & { scope: string }) {
  const [state, setState] = useState<WorkbenchState | null>(() => activity ? createFieldRehearsal(activity.map) : null);
  const [localReady, setLocalReady] = useState(false);
  const [localLoadError, setLocalLoadError] = useState('');
  const [tab, setTab] = useState<Tab>('map');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'pending' | 'recorded'>('all');
  const [zoom, setZoom] = useState(1);
  const maxZoom = activity ? 8 : 2.5;
  const [boothCode, setBoothCode] = useState<string | null>(null);
  const [mapSheetLevel, setMapSheetLevel] = useState<MapSheetLevel>('middle');
  const [requestId, setRequestId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, DraftEntry>>(() => retainedDrafts.get(scope) ?? {});
  const currentDrafts = useRef(drafts);
  currentDrafts.current = drafts;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const pending = useRef(false);
  const mounted = useRef(false);
  const viewport = useRef<HTMLDivElement>(null);
  const sheetOpener = useRef<HTMLElement | SVGElement | null>(null);
  const navigation = useRef<HTMLElement>(null);
  useEffect(() => () => {
    const dirtyDrafts = Object.fromEntries(Object.entries(currentDrafts.current).filter(([, draft]) => dirty(draft)));
    if (Object.keys(dirtyDrafts).length) retainedDrafts.set(scope, dirtyDrafts);
    else retainedDrafts.delete(scope);
  }, [scope]);
  const tabScroll = useRef<Record<Tab, number>>({ map: 0, tasks: 0, differences: 0 });

  useLayoutEffect(() => { window.scrollTo({ top: tabScroll.current[tab] }); }, [tab]);

  useEffect(() => {
    if (!savedMessage) return;
    const timer = setTimeout(() => setSavedMessage(''), NOTICE_DURATION_MS);
    return () => clearTimeout(timer);
  }, [savedMessage]);

  useEffect(() => {
    mounted.current = true;
    const subscription = liveQuery(() => loadDemo(activity)).subscribe({
      next: next => { if (mounted.current) { setState(current => !current || next.revision >= current.revision ? next : current); setLocalReady(true); } },
      error: () => { if (mounted.current) { const notice = '无法读取本机演练数据，请确认浏览器允许保存本站数据。共享地图与需求仍可查看。'; setLocalLoadError(notice); setError(notice); } },
    });
    return () => { mounted.current = false; subscription.unsubscribe(); };
  }, [activity]);

  const draftCount = Object.values(drafts).filter(dirty).length;
  const hasDraft = draftCount > 0;
  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) { if (hasDraft) { event.preventDefault(); event.returnValue = ''; } }
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [hasDraft]);

  const records = useMemo(() => state ? findFieldRecords(state) : new Map<string, PurchaseRecord>(), [state]);
  const allBooths = useMemo(() => state ? buildFieldBooths(state, 'all', '') : [], [state]);
  const boothsByCode = useMemo(() => new Map(allBooths.map(booth => [booth.code, booth])), [allBooths]);
  const sharedRows = sharedRequests?.status === 'ready' ? sharedRequests.rows : noSharedRows;
  const sharedByBooth = useMemo(() => {
    const groups = new Map<string, CloudDemandTask[]>();
    for (const row of sharedRows) {
      const group = groups.get(row.boothCode) ?? [];
      group.push(row); groups.set(row.boothCode, group);
    }
    return groups;
  }, [sharedRows]);
  const visibleSharedBooths = useMemo(() => {
    const search = normalizeBoothText(query).trim();
    return [...sharedByBooth].filter(([code, rows]) =>
      (!search || [code, ...rows.flatMap(row => [row.itemName, row.customerName, row.customerRef])].some(value => normalizeBoothText(value).includes(search))) &&
      (filter === 'all' || rows.some(row => (row.resultStatus !== 'not_recorded') === (filter === 'recorded'))));
  }, [sharedByBooth, query, filter]);
  const selectedSharedRows = boothCode ? sharedByBooth.get(boothCode) ?? noSharedRows : noSharedRows;
  const requestCount = useCallback((code: string) => (boothsByCode.get(code)?.requests.length ?? 0) + (sharedByBooth.get(code)?.length ?? 0), [boothsByCode, sharedByBooth]);
  const requestLabel = useCallback((code: string) => {
    if (!sharedRequests) return `${boothsByCode.get(code)?.requests.length ?? 0} 项需求`;
    const shared = sharedRequests.status === 'ready' ? `${sharedByBooth.get(code)?.length ?? 0} 项共享需求` : sharedRequests.status === 'loading' ? '共享需求读取中' : '共享需求暂不可读';
    const local = boothsByCode.get(code)?.requests.length ?? 0;
    return `${shared}${local ? `，${local} 项本机演练需求` : ''}`;
  }, [sharedRequests, boothsByCode, sharedByBooth]);
  const booths = useMemo(() => state ? buildFieldBooths(state, filter, query) : [], [state, filter, query]);
  const selectedBooth = boothCode ? boothsByCode.get(boothCode) : undefined;
  const emptyMapPreview = tab === 'map' && boothCode !== null && !selectedBooth?.requests.length &&
    (!sharedRequests || (sharedRequests.status === 'ready' && !selectedSharedRows.length));
  useEffect(() => { if (!emptyMapPreview) setMapSheetLevel('middle'); }, [emptyMapPreview]);
  const request = selectedBooth?.requests.find(row => row.id === requestId) ?? selectedBooth?.requests[0];
  const requestMeta = request && fixture?.hall.requestsById.get(request.id);
  const boothMeta = boothCode ? fixture?.hall.boothsByCode.get(boothCode) : undefined;
  const task = state?.tasks.find(row => row.requestId === request?.id);
  const record = request ? records.get(request.id) : undefined;
  const entry = request ? drafts[request.id] : undefined;
  const frozen = state?.settlements.some(snapshot => snapshot.status === 'finalized') ?? false;
  const runner = activity ? { ...DEMO_ACTORS.runner, eventId: activity.map.eventId } : DEMO_ACTORS.runner;
  const stale = Boolean(entry && (record?.id ?? null) !== entry.recordId);
  const zeroQuantity = Boolean(entry && /^0+$/.test(entry.value.quantity.normalize('NFKC').trim()));
  useEffect(() => {
    if (!request || entry) return;
    const value = purchaseDraft(request, record);
    setDrafts(current => current[request.id] ? current : { ...current,
      [request.id]: { value, initial: JSON.stringify(value), recordId: record?.id ?? null } });
  }, [request, record, entry]);
  const viewSwipe = useSwipe({
    axis: 'horizontal',
    ignoreSelector: '.field-map-viewport,.field-map-tools,.field-filters,.field-map-picker',
    onSwipe: direction => {
      const tabs: Tab[] = ['map', 'tasks', 'differences'];
      const next = tabs[tabs.indexOf(tab) + (direction === 'left' ? 1 : -1)];
      if (next) chooseTab(next);
    },
  });
  let parsed: ReturnType<typeof parseFieldPurchase> | null = null;
  if (entry && request) { try { parsed = parseFieldPurchase(entry.value, request.quantityRequested); } catch { /* Incomplete inputs remain editable. */ } }

  const openBooth = useCallback((code: string, opener?: HTMLElement | SVGElement, id?: string) => {
    if (pending.current) return;
    sheetOpener.current = opener ?? (document.activeElement instanceof HTMLElement || document.activeElement instanceof SVGElement ? document.activeElement : null);
    setBoothCode(code); setMessage(''); setSavedMessage(''); setError('');
    setRequestId(id ?? null);
  }, []);
  function closeSheet() {
    if (pending.current) return;
    setBoothCode(null); setMessage(''); setError('');
  }
  function chooseTab(next: Tab) {
    if (boothCode !== null) {
      navigation.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus({ preventScroll: true });
      setBoothCode(null);
      setMessage('');
      setError('');
    }
    if (tab === next) return;
    tabScroll.current[tab] = window.scrollY;
    setTab(next);
  }
  function back() {
    if (pending.current || (hasDraft && !window.confirm('还有未保存的现场输入。确定离开现场界面吗？'))) return;
    onBack();
  }
  function changeMap(id: string) {
    if (pending.current || (hasDraft && !window.confirm('当前地图有未保存输入，切回时会恢复。确定切换地图吗？'))) return;
    onMapChange?.(id);
  }
  function edit(change: Partial<Draft>) {
    if (!request || !entry) return;
    setDrafts(current => ({ ...current, [request.id]: { ...current[request.id], value: { ...current[request.id].value, ...change } } }));
    setError(''); setMessage('');
  }
  function stepQuantity(step: number) {
    if (!entry) return;
    const value = entry.value.quantity.normalize('NFKC').trim();
    const next = Math.max(0, (/^\d+$/.test(value) ? Number(value) : 0) + step);
    if (!Number.isSafeInteger(next)) { setError('数量超出可安全保存的范围。'); return; }
    edit({ quantity: String(next) });
  }
  function loadLatest() {
    if (!request || !entry || (dirty(entry) && !window.confirm('载入最新记录会替换当前未保存的输入，确定吗？'))) return;
    const value = purchaseDraft(request, record);
    setDrafts(current => ({ ...current, [request.id]: { value, initial: JSON.stringify(value), recordId: record?.id ?? null } }));
    setError(''); setMessage('已载入这项需求的最新记录。');
  }
  async function update(work: (current: WorkbenchState) => Promise<WorkbenchState>, onSuccess: (next: WorkbenchState) => void) {
    if (!state || pending.current) return;
    pending.current = true; setBusy(true); setError(''); setMessage('');
    try {
      const next = await work(state);
      if (!mounted.current) return;
      setState(current => !current || next.revision >= current.revision ? next : current);
      onSuccess(next);
    } catch (cause) {
      if (!mounted.current) return;
      setError((cause instanceof Error ? cause.message : '暂时无法保存。') + ' 当前输入已保留。');
      void loadDemo(activity).then(next => { if (mounted.current) setState(current => !current || next.revision >= current.revision ? next : current); }).catch(() => { /* Keep the visible state and draft if storage is unavailable. */ });
    } finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  function addRehearsal() {
    if (!activity || !selectedBooth || !localReady) return;
    const { code } = selectedBooth;
    return update(() => saveFieldRehearsalRequest(activity, code), () => setMessage('演练需求已添加。'));
  }
  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!request || !entry || !task || frozen || (record && !dirty(entry))) return;
    if (stale) { setError('其他页面已更新这项记录，请先核对并载入最新记录。当前输入已保留。'); return; }
    try {
      const value = parseFieldPurchase(entry.value, request.quantityRequested);
      void update(current => commitDemo({
        type: 'record_purchase', taskId: task.id, recordId: operationId(), opId: operationId(), expectedVersion: current.revision,
        ...value, reason: entry.value.reason, note: record?.note ?? '', occurredAt: new Date().toISOString(),
      }, runner, activity), next => {
        const saved = findFieldRecords(next).get(request.id);
        setDrafts(current => ({ ...current, [request.id]: { value: entry.value, initial: JSON.stringify(entry.value), recordId: saved?.id ?? null } }));
        setSavedMessage(`${request.boothCode} · ${record ? '已保存更正' : '已保存'}${value.quantity > 0 && value.unitPriceJpy === null ? ' · 单价待补' : ''}`);
        setBoothCode(null);
      });
    } catch (cause) { setError(cause instanceof Error ? cause.message : '请检查数量与单价。'); }
  }
  const tone = useCallback((code: string) => {
    const booth = boothsByCode.get(code);
    const shared = sharedByBooth.get(code) ?? noSharedRows;
    if (sharedRequests && sharedRequests.status !== 'ready') return 'unknown';
    if (shared.some(row => row.resultStatus === 'not_recorded')) return 'pending';
    if (shared.length && !booth?.requests.length) return 'recorded';
    if (!booth?.requests.length) return 'empty';
    if (booth.recorded === booth.requests.length) return 'recorded';
    return 'pending';
  }, [boothsByCode, sharedByBooth, sharedRequests]);
  function stepZoom(direction: -1 | 1) {
    setZoom(value => {
      const step = activity && (direction === 1 ? value >= 2 : value > 2) ? .5 : .25;
      return Math.max(1, Math.min(maxZoom, value + direction * step));
    });
  }

  return <div className="field-page field-rehearsal" data-ui-root="" data-ui-scene="expressive" data-sheet-navigation={boothCode !== null || undefined}>
    <div className="field-frame" inert={boothCode !== null && (!emptyMapPreview || mapSheetLevel === 'high')}>
      <header className="field-topbar"><button className="field-icon-button" aria-label={fixture ? '返回需求导入' : activity ? '返回活动工作区' : '返回工作台'} onClick={back}><ArrowLeft size={21} /></button><div><h1>现场操作 <span>{fixture ? 'v2 测试清单' : sharedRequests ? '共享地图' : '本机演练'}</span></h1><p>{activity ? `${activity.eventName} · ${activity.map.name}` : state?.map.name ?? '正在打开演练…'}</p></div><span className="field-device"><CloudOff size={15} />演练仅本机</span><AppearanceSwitcher variant="popover" compact scene="expressive" /></header>
      <main className="field-main" {...viewSwipe}>
        {activity && maps && maps.length > 1 && <div className="field-map-picker">
          <EventMapSelector maps={maps} selectedMapId={activity.map.id} disabled={busy} onChange={changeMap} />
        </div>}
        {mapListNotice}
        {sharedRequests && <div className={`field-shared-status${sharedRequests.status === 'error' ? ' field-error' : ''}`} role={sharedRequests.status === 'error' ? 'alert' : 'status'}>
          <span>{sharedRequests.status === 'ready' ? `当前地图共享需求 ${sharedRows.length} 项 · 只读` : sharedRequests.status === 'loading' ? '正在读取活动共享需求…' : `共享需求暂不可读：${sharedRequests.error}`}</span>
          <button type="button" className="text-button" disabled={sharedRequests.status === 'loading'} onClick={sharedRequests.onRefresh}>刷新共享需求</button>
        </div>}
        {localLoadError && <p className="field-error" role="alert">{localLoadError}</p>}
        {state ? <>
          <div className="field-progress"><span>{sharedRequests && '本机演练 · '}{!localReady ? localLoadError ? '数据暂不可读' : '正在读取…' : state.requests.length ? <><strong>{records.size}</strong> / {state.requests.length} 项已记录</> : '尚无本机演练需求'}</span><span aria-live="polite">{draftCount ? `${draftCount} 项输入尚未保存` : frozen ? '已结算冻结' : state.requests.length ? '实际数量与价格均可调整' : ''}</span>{state.requests.length > 0 && <div><i style={{ width: `${records.size / state.requests.length * 100}%` }} /></div>}</div>
          <section className="field-map-section" aria-label="活动地图" hidden={tab !== 'map'}>
            <div className="field-map-tools"><div><MapPin size={15} /><span>{activity ? [activity.venueName, activity.hallName, fixture ? '测试地图' : '已套用'].filter(Boolean).join(' · ') : '东展厅 · 示例'}</span></div><div><button className="field-icon-button" aria-label="缩小地图" disabled={zoom <= 1} onClick={() => stepZoom(-1)}><Minus size={19} /></button><button className="field-fit" onClick={() => { setZoom(1); viewport.current?.scrollTo({ top: 0, left: 0 }); }}>{Math.round(zoom * 100)}%</button><button className="field-icon-button" aria-label="放大地图" disabled={zoom >= maxZoom} onClick={() => stepZoom(1)}><Plus size={19} /></button></div></div>
            <div className="field-map-viewport" ref={viewport}>
              <FieldMapCanvas map={state.map} zoom={zoom} published={Boolean(activity)} managed={Boolean(activity)} background={activity?.background}
                tone={tone} requestCount={requestCount} requestLabel={requestLabel} open={openBooth} />
            </div>
            <div className="field-map-legend">{sharedRequests && sharedRequests.status !== 'ready' ? <span><i className="unknown" />共享需求状态未知</span> : <><span><i className="pending" />待记录</span><span><i className="recorded" />已记录</span><span><i className="empty" />无需求</span></>}</div>
            <p className="field-map-help">{sharedRequests ? '点摊位查看共享购买需求 · 本机演练与共享需求分开记录' : activity && !state.requests.length ? '点摊位添加一项本机演练需求' : '拖动浏览地图 · 左右滑动底栏切换视图'}</p>
          </section><section className="field-task-section" hidden={tab !== 'tasks'}>
            <label className="field-search"><Search size={18} /><input aria-label="搜索摊位或商品" placeholder="搜索摊位或商品" value={query} onChange={event => setQuery(event.target.value)} /></label>
            <div className="field-filters" aria-label="筛选需求">{([['all', '全部'], ['pending', '待记录'], ['recorded', '已记录']] as const).map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>
            {sharedRequests && <section className="field-shared-task-section" aria-label="共享需求待办"><div className="field-section-heading"><h2>共享购买需求</h2><p>此处可查看云端清单。</p></div>
              <div className="field-task-list">{visibleSharedBooths.map(([code, rows]) => <button key={code} className={`field-task-card ${rows.some(row => row.resultStatus === 'not_recorded') ? 'pending' : 'recorded'}`} onClick={event => openBooth(code, event.currentTarget)}>
                <div><strong>{code}</strong><span>共享 · 只读</span></div><h2>{rows.map(row => row.itemName).join(' / ')}</h2><p>{rows.length} 项需求 · {new Set(rows.map(row => row.customerRef)).size} 位客户<ChevronRight size={18} /></p>
              </button>)}</div>
              {sharedRequests.status === 'ready' && !visibleSharedBooths.length && <p className="field-shared-empty">没有符合当前条件的共享需求。</p>}
              {sharedRequests.status !== 'ready' && <p className="field-shared-empty">{sharedRequests.status === 'loading' ? '正在读取共享需求…' : '共享需求暂不可读，请使用上方刷新按钮重试。'}</p>}
            </section>}
            {sharedRequests && state.requests.length > 0 && <div className="field-section-heading"><h2>本机演练待办</h2><p>此设备的测试记录，不会更改共享清单。</p></div>}
            <div className="field-task-list">{booths.filter(booth => booth.requests.length).map(booth => <button key={booth.code} className={`field-task-card ${tone(booth.code)}`} onClick={event => openBooth(booth.code, event.currentTarget)}><div><strong>{booth.code}</strong>{fixture && <FieldPriorityPill priority={highestPriority(
              booth.requests.map(row => fixture.hall.requestsById.get(row.id)?.priority).filter(isDemandPriority))} />}<span>{booth.recorded === booth.requests.length ? '已记录' : `${booth.requests.length - booth.recorded} 项待记录`}</span></div><h2>{booth.requests.map(row => row.itemName).join(' / ')}</h2><p>{booth.requests.length} 项需求{fixture ? ` · ${new Set(booth.requests.map(row => fixture.hall.requestsById.get(row.id)?.customerRef)).size} 位客户` : ` · 需求数量 ${Number.isSafeInteger(booth.quantity) ? booth.quantity : '超出可显示范围'}`}<ChevronRight size={18} /></p></button>)}</div>
            {!booths.some(booth => booth.requests.length) && !sharedRequests && <div className="field-empty"><Search size={26} /><h2>没有符合条件的需求</h2><p>换个摊位号、商品名或筛选试试。</p></div>}
          </section>
          <section className="field-differences" hidden={tab !== 'differences'}>
            <div className="field-section-heading"><h2>{sharedRequests && '本机演练 · '}原需求与现场结果</h2><p>{sharedRequests ? '此处仅对照本机演练结果，共享需求请在地图或待办中查看。' : '未记录的需求会保留在这里。'}</p></div>
            {state.requests.map(row => {
              const meta = fixture?.hall.requestsById.get(row.id);
              const actual = records.get(row.id);
              const delta = actual ? actual.quantity - row.quantityRequested : 0;
              const over = actual && actual.quantity > 0 && actual.unitPriceJpy !== null && row.maxUnitPriceJpy !== null
                ? Math.max(0, actual.unitPriceJpy - row.maxUnitPriceJpy) : 0;
              return <button className="field-difference-card" key={row.id} onClick={event => openBooth(row.boothCode, event.currentTarget, row.id)}>
                <div><strong>{row.boothCode}</strong><span>{actual ? resultLabels[actual.result] : '尚未记录'}</span></div>
                {meta && <p className="field-fixture-customer">{meta.customerName} · {meta.customerRef}</p>}
                <h3>{row.itemName}</h3>
                <dl><div><dt>原需求</dt><dd>{row.quantityRequested}<span>单价上限 {row.maxUnitPriceJpy === null ? '未设' : money(row.maxUnitPriceJpy)}</span></dd></div>
                  <div><dt>实际记录</dt><dd>{actual?.quantity ?? '—'}<span>{actual ? actual.unitPriceJpy === null ? '单价待补' : `实际单价 ${money(actual.unitPriceJpy)}` : '等待录入'}</span></dd></div></dl>
                {actual && <p className={delta || over ? 'field-delta' : 'field-matched'}>{delta === 0 ? '数量一致' : `数量${delta < 0 ? '少' : '多'} ${Math.abs(delta)}`}{over > 0 ? ` · 单价超预算 ${money(over)}` : ''}<b>{money(actual.totalJpy)}</b></p>}
              </button>;
            })}
          </section>
        </> : <div className="field-empty"><MapPin size={28} /><h2>{error ? '暂时无法打开演练' : '正在读取本机数据…'}</h2><p>{error || '需求和已保存的记录会一同恢复。'}</p></div>}
      </main>
      <div className="field-saved-notice" role="status" aria-live="polite" aria-atomic="true">{savedMessage && <p><CheckCircle2 size={18} />{savedMessage}</p>}</div>
    </div>
    <nav ref={navigation} className="field-bottom-nav" aria-label="现场导航" {...viewSwipe}>{([['map', MapIcon, '地图'], ['tasks', ClipboardList, '待办'], ['differences', ListChecks, '对照']] as const).map(([value, Icon, label]) => <button type="button" key={value} data-tab={value} aria-current={tab === value ? 'page' : undefined} onClick={() => chooseTab(value)}><Icon size={22} /><span>{label}</span></button>)}</nav>
    {boothCode !== null && <FieldSheet navigation={navigation} title={boothCode} close={closeSheet}
      mapSheet={emptyMapPreview ? { identity: boothCode, level: mapSheetLevel, onLevel: setMapSheetLevel, productRows: 0 } : undefined}
      restoreTo={sheetOpener.current} dragBody dismissDisabled={busy}>
      {sharedRequests && <section className="field-shared-booth" aria-label="此摊位的共享购买需求">
        <h3>共享购买需求{sharedRequests.status === 'ready' ? ` · ${selectedSharedRows.length} 项` : ''}<small>只读</small></h3>
        {sharedRequests.status === 'ready' ? selectedSharedRows.length ? <SharedDemandTasks rows={selectedSharedRows} /> : <p>这个摊位暂无共享购买需求。</p>
          : <p role={sharedRequests.status === 'error' ? 'alert' : 'status'}>{sharedRequests.status === 'loading' ? '正在读取共享购买需求…' : `共享购买需求暂不可读：${sharedRequests.error}`}</p>}
        {sharedRequests.status !== 'loading' && <button type="button" className="text-button" onClick={sharedRequests.onRefresh}>刷新共享需求</button>}
        <p className="field-shared-boundary">下面的购买记录仅保存在此设备。</p>
      </section>}
      {boothMeta && (boothMeta.catalogImages.length > 0 || boothMeta.url) && <details className="field-fixture-booth">
        <summary>{boothMeta.catalogImages.length > 0 ? '品书图' : '摊位资料'}</summary>
        <FieldImageGallery images={boothMeta.catalogImages} label="品书图" className="field-fixture-images" empty={null} />
        {boothMeta.url && <a href={boothMeta.url} target="_blank" rel="noreferrer">摊位信息示例链接 ↗</a>}
      </details>}
      {selectedBooth?.requests.length ? <>
        {sharedRequests && <h3 className="field-local-heading">本机演练</h3>}
        {selectedBooth.requests.length > 1 && <div className="field-request-switch" aria-label="摊位内需求">{selectedBooth.requests.map(row => {
          const meta = fixture?.hall.requestsById.get(row.id);
          return <button key={row.id} aria-pressed={row.id === request?.id} onClick={() => setRequestId(row.id)} disabled={busy}>
            {meta && <small>{meta.customerName} · {meta.customerRef}</small>}{row.itemName}
          </button>;
        })}</div>}
        {request && entry && task && <div className="field-detail">
          {requestMeta && <p className="field-fixture-customer">{requestMeta.customerName} · {requestMeta.customerRef}</p>}
          <h3>{request.itemName} <FieldPriorityPill priority={requestMeta?.priority} /></h3>
          {request.note && <p className="field-request-note">{request.note}</p>}
          {requestMeta?.boothCustomerNote && <p className="field-fixture-note"><strong>客户在此摊位的备注</strong>{requestMeta.boothCustomerNote}</p>}
          <div className="field-original"><span>需求数量 <strong>{request.quantityRequested}</strong></span><span>单价上限 <strong>{request.maxUnitPriceJpy === null ? '未设置' : money(request.maxUnitPriceJpy)}</strong></span></div>
          {frozen && <p className="field-notice">此演练已结算冻结，现场记录只供查看。</p>}
          <form onSubmit={save}>
            {stale && <div className="field-notice">这项记录已在其他页面更新。当前输入已保留。<button type="button" onClick={loadLatest} disabled={busy}>载入最新记录</button></div>}
            <fieldset disabled={busy || frozen}>
              <div className="field-quick-actions"><button type="button" onClick={() => edit({ quantity: String(request.quantityRequested) })}>全部数量</button><button type="button" onClick={() => edit({ quantity: '0', zeroResult: 'unavailable' })} aria-pressed={zeroQuantity && entry.value.zeroResult === 'unavailable'}>无货</button><button type="button" onClick={() => edit({ quantity: '0', zeroResult: 'cancelled' })} aria-pressed={zeroQuantity && entry.value.zeroResult === 'cancelled'}>记为取消</button></div>
              <div className="field-entry-grid"><label>实际数量<div className="field-stepper"><button type="button" aria-label="减少购买数量" onClick={() => stepQuantity(-1)}><Minus size={18} /></button><input aria-label="实际购买数量" inputMode="numeric" pattern="[0-9０-９]*" value={entry.value.quantity} onChange={event => edit({ quantity: event.target.value })} required /><button type="button" aria-label="增加购买数量" onClick={() => stepQuantity(1)}><Plus size={18} /></button></div></label><label>实际单价 / 日元（选填）<div className="field-price"><span>¥</span><input aria-label="实际单价" inputMode="numeric" pattern="[0-9０-９]*" placeholder="可留空" value={entry.value.price} onChange={event => edit({ price: event.target.value })}  /></div></label></div>
              <label className="field-reason">现场说明（选填）<input value={entry.value.reason} onChange={event => edit({ reason: event.target.value })} placeholder="限购、价格变化，或其他备注" maxLength={500} /></label>
            </fieldset>
            {parsed && <div className="field-result-preview"><div><span>{resultLabels[parsed.result]}</span><strong>{money(parsed.quantity === 0 ? 0 : parsed.unitPriceJpy === null ? null : parsed.quantity * parsed.unitPriceJpy)}</strong></div><p>{parsed.quantity === request.quantityRequested ? '数量与需求一致' : `数量${parsed.quantity < request.quantityRequested ? '少' : '多'} ${Math.abs(parsed.quantity - request.quantityRequested)}`}{parsed.quantity > 0 && parsed.unitPriceJpy !== null && request.maxUnitPriceJpy !== null && parsed.unitPriceJpy > request.maxUnitPriceJpy ? ` · 单价超预算 ${money(parsed.unitPriceJpy - request.maxUnitPriceJpy)}` : ''}</p></div>}
            <div className="field-save-area"><button type="submit" className="field-primary" disabled={busy || frozen || stale || Boolean(record && !dirty(entry))}>{busy ? '正在保存…' : frozen ? '已结算冻结' : record && !dirty(entry) ? '已保存' : record ? '保存更正记录' : '保存现场记录'}<Check size={19} /></button><small>单价与说明均可留空 · 仅保存在此设备</small></div>
          </form>
          <div className="field-feedback" aria-live="polite">{error && <p className="field-error" role="alert">{error}</p>}{message && <p className="field-success" role="status"><CheckCircle2 size={17} />{message}</p>}</div>
        </div>}
      </> : <div className="field-empty"><MapPin size={26} /><h3>{sharedRequests ? '此摊位暂无本机演练需求' : '这个摊位暂无购买需求'}</h3>{activity && !fixture && selectedBooth ? <>
        <p>添加一项演练需求，试走录入与对照。演练记录仅保存在此设备。</p>
        {localLoadError && <p className="field-error" role="alert">{localLoadError}</p>}
        <button type="button" className="field-primary field-add-rehearsal" disabled={busy || !localReady} onClick={addRehearsal}>
          <Plus size={18} />{busy ? '正在添加…' : !localReady ? localLoadError ? '本机演练不可用' : '正在读取本机演练…' : '添加演练需求'}
        </button>
        {error && <p className="field-error" role="alert">{error}</p>}
      </> : <p>可在工作台导入清单，再回到地图查看。</p>}</div>}
    </FieldSheet>}
  </div>;
}
