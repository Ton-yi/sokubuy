import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowLeft, Camera, Check, ChevronDown, ClipboardList, Image as ImageIcon, ListChecks, Map as MapIcon, MapPin, MessageCircle, Minus, Plus, Search, Settings, Share2 } from 'lucide-react';
import { eventFieldHash, type EventMapLocation, type EventMapRow } from '../lib/event-maps.ts';
import { loadCloudDemandTasks, type CloudDemandTask } from '../lib/cloud-demand.ts';
import { executeFieldOperation, FieldReadAccessError, loadFieldOperations, subscribeFieldOperations, withFieldRequestDeadline, type FieldOperation, type FieldOperationsSnapshot, type FieldTaskState } from '../lib/field-operations.ts';
import { FieldPurchaseStorageError, type PurchaseDraft, type PurchaseRecordCommand } from '../lib/field-purchase-recovery.ts';
import { createFieldRefresh } from '../lib/field-refresh.ts';
import { moveFieldChromeSwipe, startFieldChromeSwipe, type FieldChromeSwipe } from '../lib/field-chrome.ts';
import { DEFAULT_FIELD_REMINDER, useFieldPreferences, type FieldAction, type FieldGesture, type FieldTab } from '../lib/field-preferences.ts';
import { useFieldDeferrals, type FieldDeferralReminder } from '../lib/field-deferrals.ts';
import { displayDayHours, eventDayTimes, type EventDayHours } from '../lib/event-calendar.ts';
import { loadFieldPhotos, saveFieldPhoto } from '../lib/field-photos.ts';
import { loadEventDayRoster } from '../lib/event-day-access.ts';
import { operationId } from '../lib/id.ts';
import { cloudConfig } from '../lib/supabase.ts';
import FieldMapCanvas from './FieldMapCanvas.tsx';
import EventMapSelector from './EventMapSelector.tsx';
import { FieldSheet, type FieldActivity } from './FieldPage.tsx';
import FieldPreferences from './FieldPreferences.tsx';
import FieldPushSettings from './FieldPushSettings.tsx';
import FieldPurchaseEditor, { FieldPartialCompletion, FieldTaskAssignment, fieldInteger, fieldMoney, type PurchaseEditorRecovery, type PurchaseIntent } from './FieldPurchaseEditor.tsx';
import FieldSettlementReview from './FieldSettlementReview.tsx';
import LiveFieldTaskCard from './LiveFieldTaskCard.tsx';
import FieldDeferral, { FieldEventSchedule } from './FieldDeferral.tsx';
import FieldChat from './FieldChat.tsx';
import FieldMentionToast from './FieldMentionToast.tsx';
import FieldTeamTools from './FieldTeamTools.tsx';
import { useFieldGesture } from './useFieldGesture.ts';
import { useFieldPurchaseQueue } from './useFieldPurchaseQueue.ts';
import './live-field-page.css';

type Props = {
  client: SupabaseClient;
  userId: string;
  location: EventMapLocation;
  activity?: FieldActivity;
  mapError?: string;
  maps: readonly EventMapRow[];
  eventDays?: readonly string[];
  eventDayHours?: readonly EventDayHours[];
  onMapChange: (id: string) => void;
  onRetryMap: () => void;
  onBack: () => void;
};
type Sheet = { kind: 'task'; id: string; intent: PurchaseIntent; showDeferral?: boolean; confirmedVersion?: string }
  | { kind: 'booth'; code: string }
  | { kind: 'image'; id: string; image: 'booth' | 'demand' | 'actual' }
  | { kind: 'settle'; scope: 'day' | 'event'; taskId?: string }
  | { kind: 'settings' | 'event' | 'add' };
type Data = { rows: CloudDemandTask[]; snapshot: FieldOperationsSnapshot };
type Notice = { body: string; signingTask?: string };
type Reminder = { id: string; body: string; tab: 'chat' | 'deferred'; roomId?: string; taskId?: string; sender?: string };
type PendingPhoto = { taskId: string; id: string; file: File };
const nav = {
  map: { icon: MapIcon, label: '地图' },
  tasks: { icon: ClipboardList, label: '待办' },
  differences: { icon: ListChecks, label: '对照' },
  chat: { icon: MessageCircle, label: '聊天' },
};
const tokyoDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', weekday: 'short' });
const tokyoDeferralTime = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const emptyTasks: CloudDemandTask[] = [];
const emptyStates: FieldTaskState[] = [];

const fieldEditableTarget = 'input, textarea, select, [contenteditable]';
function chromeSwipeExcluded(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest(
    `${fieldEditableTarget}, .field-map-viewport, .field-deferral-picker, .live-field-task__rail`,
  ));
}

function landscape() {
  const orientation = screen.orientation?.type;
  if (orientation) return orientation.startsWith('landscape');
  const legacyAngle = window.orientation;
  return typeof legacyAngle === 'number' ? Math.abs(legacyAngle) === 90 : window.matchMedia('(orientation: landscape)').matches;
}

function NavigationButton({ tab, current, trigger, deferred, onSelect, onDeferred }: {
  tab: FieldTab; current: boolean; trigger?: 'double' | 'hold'; deferred: boolean;
  onSelect: () => void; onDeferred: () => void;
}) {
  const { icon: Icon, label } = nav[tab];
  const gestures = useFieldGesture({
    onSingle: onSelect,
    onDouble: trigger === 'double' ? onDeferred : undefined,
    onHold: trigger === 'hold' ? onDeferred : undefined,
  });
  return <button type="button" aria-current={current ? 'page' : undefined} {...gestures}>
    <Icon size={21} /><span>{deferred && tab === 'tasks' ? '滞后' : label}</span>
  </button>;
}

function DeferredCheckbox({ run, disabled, version }: { run: (gesture: FieldGesture, target: HTMLElement) => void; disabled: boolean; version?: string }) {
  const handlers = useFieldGesture({
    onSingle: target => run('single', target),
    onDouble: target => run('double', target),
    onHold: target => run('hold', target),
    disabled, scope: version,
  });
  return <button type="button" className="field-icon-button live-field-deferred-check" aria-label="购买确认" disabled={disabled} {...handlers}><Check size={20} /></button>;
}

function PhotoGallery({ client, teamId, eventId, userId, taskId }: {
  client: SupabaseClient; teamId: string; eventId: string; userId: string; taskId: string;
}) {
  const [photos, setPhotos] = useState<string[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    const request = new AbortController();
    setPhotos(undefined);
    setError('');
    void loadFieldPhotos(client, { teamId, eventId, userId, taskId }, request.signal).then(value => {
      if (!request.signal.aborted) setPhotos(value);
    }).catch(cause => { if (!request.signal.aborted) setError(cause.message); });
    return () => request.abort();
  }, [client, teamId, eventId, userId, taskId]);
  return error ? <p className="field-error" role="alert">{error}</p>
    : !photos ? <p role="status">正在读取照片…</p>
      : <Gallery images={photos.map((url, index) => ({ url, alt: '实拍图 ' + (index + 1) }))} />;
}

function Gallery({ images }: { images: readonly { url: string; alt: string }[] }) {
  return images.length ? <div className="live-field-gallery">{images.map((image, index) => <a key={image.url + index}
    href={image.url} target="_blank" rel="noreferrer"><img src={image.url} alt={image.alt || '任务图片 ' + (index + 1)}
      loading="lazy" referrerPolicy="no-referrer" /></a>)}</div> : <p className="field-shared-empty">这项任务还没有此类图片。</p>;
}

function BoothThumbnail({ unit }: { unit?: FieldActivity['map']['units'][number] }) {
  if (!unit) return <MapPin size={23} aria-hidden="true" />;
  const { x, y, width, height } = unit.hitArea;
  return <svg className="live-field-mini-map" viewBox="0 0 100 100" aria-hidden="true">
    <rect x="1" y="1" width="98" height="98" rx="10" fill="#eef3e9" stroke="#cfdbca" />
    <rect x={x * 94 + 3} y={y * 94 + 3} width={Math.max(width * 94, 4)} height={Math.max(height * 94, 4)} rx="2" fill="#315c44" />
  </svg>;
}

function AddOrder({ activity, boothCode, busy, onSave }: {
  activity: FieldActivity; boothCode?: string; busy: boolean;
  onSave: (command: Extract<FieldOperation, { type: 'add' }>) => void;
}) {
  const [boothId, setBoothId] = useState(activity.map.units.find(booth => booth.code === boothCode)?.id ?? '');
  const [error, setError] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const count = fieldInteger(String(values.get('quantity') ?? ''), 1_000_000);
    const priceInput = String(values.get('price') ?? '').trim();
    const unitPriceMinor = priceInput ? fieldInteger(priceInput) : null;
    if (!count || (priceInput && unitPriceMinor === null) || !activity.map.units.some(booth => booth.id === boothId)) {
      setError('请选择摊位，并填写有效的数量和预期单价。');
      return;
    }
    setError('');
    onSave({ type: 'add', boothId, itemName: String(values.get('item') ?? '').trim(), quantity: count,
      unitPriceMinor, customerName: String(values.get('customer') ?? '').trim() || '现场追加', note: String(values.get('note') ?? '').trim() });
  }
  return <form className="live-field-form" onSubmit={submit}>
    <label>摊位 · {activity.hallName}<select value={boothId} onChange={event => setBoothId(event.target.value)} required>
      <option value="">选择摊位</option>{activity.map.units.map(booth => <option key={booth.id} value={booth.id}>{booth.code}</option>)}
    </select></label>
    <label>商品<input name="item" maxLength={300} required /></label>
    <div className="field-entry-grid">
      <label>数量<input name="quantity" inputMode="numeric" defaultValue="1" required /></label>
      <label>预期单价（日元）<input name="price" inputMode="numeric" placeholder="可留空" /></label>
    </div>
    <label>客户<input name="customer" maxLength={200} placeholder="现场追加" /></label>
    <label>需求说明<textarea name="note" rows={2} maxLength={2000} /></label>
    {error && <p className="field-error" role="alert">{error}</p>}
    <button className="field-primary" disabled={busy}>{busy ? '正在添加…' : '添加到共享待办'}</button>
  </form>;
}

export default function LiveFieldPage({ client, userId, location, activity, mapError, maps, eventDays, eventDayHours, onMapChange, onRetryMap, onBack }: Props) {
  const { teamId, eventId, mapId } = location;
  const [preferences, setPreferences] = useFieldPreferences('stallrun:' + userId);
  const [data, setData] = useState<Data>();
  const [readError, setReadError] = useState('');
  const [accessLost, setAccessLost] = useState(false);
  const [writeError, setWriteError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preparingMark, setPreparingMark] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [tab, setTab] = useState<FieldTab>(() => location.view === 'chat' ? 'chat'
    : location.view === 'deferred' ? 'tasks' : preferences.rotate && landscape() ? 'map' : 'tasks');
  const [deferred, setDeferred] = useState(location.view === 'deferred');
  const [sheet, setSheet] = useState<Sheet>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'pending' | 'all' | 'mine'>('pending');
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [zoom, setZoom] = useState(1);
  const [notice, setNotice] = useState<Notice>();
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [reminderRoom, setReminderRoom] = useState<string>();
  const [reminderTask, setReminderTask] = useState<string>();
  const [sharedTask, setSharedTask] = useState<{ id: string; label: string }>();
  const [sharedDraft, setSharedDraft] = useState<{ body: string; kind: 'rescue' }>();
  const [pendingPhoto, setPendingPhoto] = useState<PendingPhoto>();
  const [activeBooth, setActiveBooth] = useState<{ mapId: string; code: string }>();
  const [viewportBounds, setViewportBounds] = useState<{ height: number; top: number }>();
  const [chromeHidden, setChromeHidden] = useState(false);
  const chromeTouch = useRef<{ id: number; swipe: FieldChromeSwipe }>(undefined);
  const chromeWheel = useRef({ at: 0, distance: 0 });
  const opener = useRef<HTMLElement | SVGElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const mainViewport = useRef<HTMLElement>(null);
  const mapViewport = useRef<HTMLDivElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const photoTask = useRef<string>(undefined);
  const write = useRef<AbortController>(undefined);
  const retry = useRef<{ key: string; id: string }>(undefined);
  const closeAfterPurchase = useRef<string>(undefined);
  const mounted = useRef(true);
  const openedLink = useRef<string>(undefined);
  const rows = data?.rows ?? emptyTasks;
  const states = useMemo(() => new Map((data?.snapshot.tasks ?? emptyStates).map(state => [state.taskId, state])), [data?.snapshot]);
  const canWrite = Boolean(data?.snapshot.canWrite && !data.snapshot.finalized && online && !readError);
  const task = sheet && (sheet.kind === 'task' || sheet.kind === 'image') ? rows.find(row => row.taskId === sheet.id) : undefined;
  const taskState = task && states.get(task.taskId);
  const taskDetailOpen = sheet?.kind === 'task';
  const activeMap = maps.find(map => map.id === mapId);
  const selectedDay = activeMap?.event_day ?? activity?.eventDay ?? null;
  const chatDay = activeMap || activity?.eventDay !== undefined ? selectedDay : undefined;
  const rowsByBooth = useMemo(() => {
    const groups = new Map<string, CloudDemandTask[]>();
    for (const row of rows) {
      if (row.eventMapId !== mapId) continue;
      const group = groups.get(row.boothCode);
      if (group) group.push(row);
      else groups.set(row.boothCode, [row]);
    }
    return groups;
  }, [rows, mapId]);
  const boothUnits = useMemo(() => new Map(activity?.map.units.map(unit => [unit.id, unit])), [activity?.map]);
  const venues = useMemo(() => [...new Map(maps.flatMap(map => map.hall?.venue ? [[map.hall.venue.id, map.hall.venue] as const] : [])).values()], [maps]);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const enqueueReminder = useCallback((value: Reminder) => setReminders(queue => queue.some(item => item.id === value.id) ? queue : [...queue, value]), []);
  const reminder = useCallback((message: FieldDeferralReminder) => enqueueReminder({ id: message.taskId + ':' + message.dueAt,
    body: message.body, tab: 'deferred', taskId: message.taskId }), [enqueueReminder]);
  const deferrals = useFieldDeferrals(client, { teamId, eventId, userId }, { enabled: preferences.deferral.enabled, onReminder: reminder });
  const deferralRows = useMemo(() => new Map((deferrals.snapshot?.rows ?? [])
    .filter(row => row.recipientId === userId || row.notifyMe).map(row => [row.taskId, row])), [deferrals.snapshot, userId]);
  const allDeferrals = useMemo(() => new Map((deferrals.snapshot?.rows ?? []).map(row => [row.taskId, row])), [deferrals.snapshot]);
  const deferralOutcomes = useMemo(() => new Map((deferrals.snapshot?.outcomes ?? []).map(row => [row.taskId, row])), [deferrals.snapshot]);
  const inDeferred = deferred && preferences.deferral.enabled && tab === 'tasks';
  const reminderOnly = useMemo(() => {
    if (!data || !inDeferred) return [];
    const taskIds = new Set(rows.map(row => row.taskId));
    return [...deferralRows.values()].filter(row => !taskIds.has(row.taskId));
  }, [data, inDeferred, rows, deferralRows]);
  const focusedReminder = reminderTask ?? (location.view === 'deferred' ? location.taskId : undefined);
  const taskPreferences = inDeferred ? preferences.deferred : preferences.normal;

  const reads = useMemo(() => createFieldRefresh(async signal => {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const [demandResult, fieldResult] = await withFieldRequestDeadline(signal, deadline => Promise.allSettled([
          loadCloudDemandTasks(client, teamId, eventId, deadline),
          loadFieldOperations(client, teamId, eventId, deadline, userId),
        ]));
        if (signal.aborted) return;
        if (fieldResult.status === 'rejected') throw fieldResult.reason;
        if (demandResult.status === 'rejected') throw demandResult.reason;
        const currentRows = demandResult.value;
        const snapshot = fieldResult.value;
        const currentStates = new Map(snapshot.tasks.map(state => [state.taskId, state]));
        // Import and purchase can commit between these reads. Only present a pair
        // after the demand rows and the snapshot agree on the visible task state.
        if (currentRows.length !== currentStates.size || !currentRows.every(row => {
          const state = currentStates.get(row.taskId);
          return state && row.assignedTo === state.assignedTo && row.executionStatus === state.executionStatus && row.resultStatus === state.resultStatus;
        })) continue;
        setData(previous => previous && BigInt(previous.snapshot.revision) > BigInt(snapshot.revision) ? previous : { rows: currentRows, snapshot });
        setReadError('');
        setAccessLost(false);
        return;
      }
      setReadError('共享待办正在更新，请稍候或重试。');
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof FieldReadAccessError) {
        setData(undefined);
        setSheet(undefined);
        setAccessLost(true);
      }
      setReadError(cause instanceof Error ? cause.message : '共享任务暂时无法读取。');
    }
  }), [client, teamId, eventId, userId]);
  const { refresh } = reads;
  const [lastSyncedPurchase, setLastSyncedPurchase] = useState<{ taskId: string; receiptId: string; version?: string }>();
  const purchaseQueue = useFieldPurchaseQueue(client, {
    projectRef: cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local', teamId, eventId, userId,
  }, !accessLost, {
    onConfirmed(attempt, receipt) {
      const { taskId, quantity } = attempt.command;
      if (closeAfterPurchase.current === attempt.id) {
        closeAfterPurchase.current = undefined;
        setSheet(current => current?.kind === 'task' && current.id === taskId ? undefined : current);
      }
      setLastSyncedPurchase({ taskId, receiptId: attempt.id, version: receipt.taskVersion });
      setNotice({ body: '现场记录已同步', signingTask: quantity > 0 && preferences.deferral.enabled ? taskId : undefined });
      void refresh();
    },
    onRejected() { void refresh(); },
  });
  const canSaveHeld = (state?: FieldTaskState) => Boolean(data?.snapshot.canWrite && !data.snapshot.finalized && state?.assignedTo === userId);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeFieldOperations(client, eventId, () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => void refresh(), 120);
    });
    const poll = setInterval(() => { if (!document.hidden && navigator.onLine && !write.current) void refresh(); }, 7000);
    function connectivity() { setOnline(navigator.onLine); if (navigator.onLine && !document.hidden) void refresh(); }
    window.addEventListener('online', connectivity);
    window.addEventListener('offline', connectivity);
    document.addEventListener('visibilitychange', connectivity);
    return () => {
      mounted.current = false;
      reads.stop();
      write.current?.abort();
      clearTimeout(debounce);
      clearInterval(poll);
      unsubscribe();
      window.removeEventListener('online', connectivity);
      window.removeEventListener('offline', connectivity);
      document.removeEventListener('visibilitychange', connectivity);
    };
  }, [client, eventId, reads, refresh]);

  useEffect(() => {
    setMembers([]);
    if (chatDay === undefined) return;
    const request = new AbortController();
    void loadEventDayRoster(client, userId, teamId, eventId, chatDay, request.signal).then(roster => {
      if (!request.signal.aborted) setMembers(roster.map(member => ({ id: member.userId, name: member.displayName })));
    }).catch(() => { if (!request.signal.aborted) setMembers([]); });
    return () => request.abort();
  }, [client, userId, teamId, eventId, chatDay, taskDetailOpen]);

  useEffect(() => {
    if (!preferences.rotate) return;
    let previous = landscape();
    const orientation = screen.orientation;
    const media = window.matchMedia('(orientation: landscape)');
    function rotated() {
      const next = landscape();
      if (previous === next) return;
      previous = next;
      setChromeHidden(false);
      setDeferred(false);
      setTab(next ? 'map' : 'tasks');
    }
    orientation?.addEventListener('change', rotated);
    window.addEventListener('orientationchange', rotated);
    media.addEventListener('change', rotated);
    return () => {
      orientation?.removeEventListener('change', rotated);
      window.removeEventListener('orientationchange', rotated);
      media.removeEventListener('change', rotated);
    };
  }, [preferences.rotate]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      const height = Math.round(viewport.height);
      const top = Math.round(viewport.offsetTop);
      setViewportBounds(previous => previous?.height === height && previous.top === top ? previous : { height, top });
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
    };
  }, []);

  useEffect(() => {
    setReminderRoom(undefined);
    setReminderTask(undefined);
    setChromeHidden(false);
    if (location.view === 'chat') { setTab('chat'); setDeferred(false); }
    if (location.view === 'deferred') { setTab('tasks'); setDeferred(true); }
  }, [mapId, location.view, location.taskId, location.chatRoomId]);

  useEffect(() => {
    if (!focusedReminder || !reminderOnly.some(row => row.taskId === focusedReminder)) return;
    mainViewport.current?.querySelector(`[data-field-reminder="${CSS.escape(focusedReminder)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [focusedReminder, reminderOnly]);

  useEffect(() => {
    const id = location.taskId;
    if (!data || !id || location.view === 'deferred' || openedLink.current === id || !data.rows.some(row => row.taskId === id)) return;
    openedLink.current = id;
    setSheet({ kind: 'task', id, intent: 'detail' });
  }, [location.taskId, location.view, data]);

  useEffect(() => {
    if (!activeBooth || activeBooth.mapId !== mapId || !activity || tab !== 'map') return;
    mapViewport.current?.querySelector('[data-field-booth="' + CSS.escape(activeBooth.code) + '"]')?.scrollIntoView({ block: 'center', inline: 'center' });
  }, [activeBooth, activity, mapId, tab]);

  function chooseTab(next: FieldTab) {
    setChromeHidden(false);
    setTab(next);
    setDeferred(false);
    setSelected(null);
    mainViewport.current?.scrollTo({ top: 0 });
  }

  function showDeferred(toggle = false) {
    if (!preferences.deferral.enabled) return;
    setChromeHidden(false);
    setTab('tasks');
    setDeferred(value => toggle && tab === 'tasks' ? !value : true);
    setSelected(null);
    setNotice(undefined);
    mainViewport.current?.scrollTo({ top: 0 });
  }

  function openSheet(value: Sheet, target?: HTMLElement | SVGElement, focus?: string) {
    if (write.current) return;
    if (!sheet) opener.current = target ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setWriteError('');
    if (focus) {
      flushSync(() => setSheet(value));
      root.current?.querySelector<HTMLElement>('.field-sheet ' + focus)?.focus();
    } else setSheet(value);
  }

  function closeSheet() {
    if (write.current) return;
    setSheet(undefined);
    setWriteError('');
  }

  async function save(command: FieldOperation, close = false, preparingEditor = false, draft?: PurchaseDraft) {
    if (write.current) return false;
    if ('taskId' in command && purchaseQueue.tasks.get(command.taskId)?.pending) {
      setWriteError('这项任务的购买记录正在等待同步。');
      return false;
    }
    if ('taskId' in command && lastSyncedPurchase?.taskId === command.taskId && lastSyncedPurchase.version &&
      BigInt(command.version) < BigInt(lastSyncedPurchase.version)) {
      setWriteError('购买记录已同步，正在读取最新结果。');
      void refresh();
      return false;
    }
    const key = JSON.stringify(command);
    const id = retry.current?.key === key ? retry.current.id : operationId();
    if (command.type === 'record' && canSaveHeld(states.get(command.taskId))) {
      if (purchaseQueue.tasks.get(command.taskId)?.rejected) {
        setWriteError('请先核对这项任务上次未同步的购买记录。');
        return false;
      }
      try {
        const attempt = purchaseQueue.journal.queue(command, draft, id);
        retry.current = undefined;
        if (close) closeAfterPurchase.current = attempt.id;
        setWriteError('');
        setNotice({ body: '购买记录已保存在此设备，等待同步。' });
        purchaseQueue.retry();
        return true;
      } catch (cause) {
        if (!(cause instanceof FieldPurchaseStorageError) || !navigator.onLine) {
          setWriteError(cause instanceof Error ? cause.message : '本机购买记录暂时无法保存。');
          return false;
        }
        // Keep the existing online path available if local storage is blocked.
      }
    }
    if (!navigator.onLine) return false;
    retry.current = { key, id };
    const request = new AbortController();
    write.current = request;
    setBusy(true);
    if (preparingEditor) setPreparingMark(true);
    setWriteError('');
    try {
      const receipt = await withFieldRequestDeadline(request.signal, signal =>
        executeFieldOperation(client, teamId, eventId, id, command, { expectedUserId: userId, signal }));
      if (request.signal.aborted || !mounted.current) return false;
      retry.current = undefined;
      if (draft) {
        try { purchaseQueue.journal.discardDraft(draft); }
        catch { /* The cloud write was confirmed even if local storage is unavailable. */ }
      }
      if (close) setSheet(undefined);
      if (preparingEditor && command.type === 'mark') {
        setSheet(current => current?.kind === 'task' && current.id === command.taskId
          ? { ...current, confirmedVersion: receipt.taskVersion } : current);
      }
      setNotice({ body: command.type === 'claim' ? '领取已同步' : command.type === 'add' ? '已加入共享待办'
        : command.type === 'finalize' ? '结算已确认' : command.type === 'mark' ? '任务标记已同步'
          : command.type === 'handoff' ? command.assigneeId ? '任务已转交' : '任务已释放' : '现场记录已同步',
        signingTask: command.type === 'record' && command.quantity > 0 && preferences.deferral.enabled ? command.taskId : undefined });
      await refresh();
      return true;
    } catch (cause) {
      if (!request.signal.aborted && mounted.current) {
        setWriteError(cause instanceof Error ? cause.message : '暂时无法保存，请重试。');
        void refresh();
      }
      return false;
    } finally {
      if (write.current === request) write.current = undefined;
      if (mounted.current) {
        setBusy(false);
        if (preparingEditor) setPreparingMark(false);
      }
    }
  }

  function beginPhoto(id: string) {
    if (!canWrite) { setWriteError('当前账号或网络状态无法上传照片。'); return; }
    photoTask.current = id;
    camera.current?.click();
  }

  async function uploadPhoto(photo: PendingPhoto) {
    setPendingPhoto(photo);
    if (write.current || !navigator.onLine) { setWriteError('照片已保留。等当前保存完成或恢复联网后重试上传。'); return; }
    const request = new AbortController();
    write.current = request;
    setBusy(true);
    setWriteError('');
    try {
      await saveFieldPhoto(client, { teamId, eventId, userId, taskId: photo.taskId }, photo.file, photo.id, request.signal);
      if (request.signal.aborted || !mounted.current) return;
      setPendingPhoto(undefined);
      setNotice({ body: '实拍图已上传' });
    } catch (cause) {
      if (!request.signal.aborted && mounted.current) {
        setPendingPhoto(photo);
        setWriteError(cause instanceof Error ? cause.message : '照片暂时无法上传。');
      }
    } finally {
      if (write.current === request) write.current = undefined;
      if (mounted.current) setBusy(false);
    }
  }

  function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const id = photoTask.current;
    event.target.value = '';
    photoTask.current = undefined;
    if (id && file) void uploadPhoto({ file, taskId: id, id: operationId() });
  }

  function changeSelection(id: string) {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function perform(row: CloudDemandTask, action: FieldAction, target: HTMLElement) {
    const state = states.get(row.taskId);
    const canRecord = state && (canSaveHeld(state) || canWrite && !state.assignedTo);
    const recovered = purchaseQueue.tasks.get(row.taskId);
    const taskSheet = (intent: PurchaseIntent, focus?: string) => openSheet({ kind: 'task', id: row.taskId, intent }, target, focus);
    if (action === 'detail') { taskSheet('detail'); return; }
    if (action === 'select') { changeSelection(row.taskId); return; }
    if (action === 'booth-image' || action === 'demand-images') {
      openSheet({ kind: 'image', id: row.taskId, image: action === 'booth-image' ? 'booth' : 'demand' }, target);
      return;
    }
    if (action === 'camera') { beginPhoto(row.taskId); return; }
    if (action === 'focus-price') { taskSheet('price', '[data-field-price]:enabled'); return; }
    if (action === 'focus-note') { taskSheet('note', '[data-field-note]:enabled'); return; }
    if (action === 'complete-partial') {
      if (!canRecord || state.executionStatus === 'done') { taskSheet('detail'); return; }
      taskSheet('complete-partial', '[data-field-quantity]:enabled');
      return;
    }
    if (action === 'edit-partial' || action === 'edit-unavailable') {
      const mark = action === 'edit-partial' ? 'partial' : 'unavailable';
      taskSheet(mark, mark === 'partial' ? '[data-field-price]:enabled' : '[data-field-note]:enabled');
      if (canWrite && canRecord && !recovered && state.executionStatus !== 'done' && state.provisional !== mark) {
        void save({ type: 'mark', taskId: row.taskId, version: state.version, mark }, false, true);
      }
      return;
    }
    if (!canRecord) {
      taskSheet('detail');
      return;
    }
    if (state.executionStatus === 'done') { taskSheet('detail'); return; }
    if (action === 'mark-partial' || action === 'mark-unavailable') {
      if (!canWrite || recovered?.pending) { taskSheet('detail'); return; }
      void save({ type: 'mark', taskId: row.taskId, version: state.version, mark: action === 'mark-partial' ? 'partial' : 'unavailable' });
      return;
    }
    if (action === 'complete-full' || action === 'complete-unavailable' || action === 'complete-cancelled') {
      if (recovered) { taskSheet('detail'); return; }
      const full = action === 'complete-full';
      void save({ type: 'record', taskId: row.taskId, version: state.version, quantity: full ? row.quantityRequested : 0,
        unitPriceMinor: full ? row.maxUnitPriceMinor : null, note: '',
        resultStatus: full ? 'purchased' : action === 'complete-cancelled' ? 'cancelled' : 'unavailable' });
    }
  }

  function deferralPanel(row: CloudDemandTask, editable: boolean, detail = false) {
    if (!preferences.deferral.enabled || !deferrals.snapshot) return undefined;
    const settings = preferences.deferral;
    const existing = allDeferrals.get(row.taskId);
    const eventDay = row.eventDay ?? maps.find(map => map.id === row.eventMapId)?.event_day;
    const dailyHours = eventDayHours?.find(hours => hours.date === eventDay);
    const times = eventDayTimes(dailyHours);
    const { startsAt, endsAt } = times ?? deferrals.snapshot;
    return <FieldDeferral key={`${row.taskId}:${eventDay ?? ''}`} eventDay={eventDay} compact={!detail}
      startsAt={startsAt} endsAt={endsAt} useActivityDayWindow={Boolean(times)}
      defaultTime={settings.defaultTime} step={settings.timeStep} leadMinutes={settings.leadMinutes}
      messageTemplate={settings.reminderTemplate.trim() || DEFAULT_FIELD_REMINDER} checkSide={settings.checkSide} existing={existing}
      outcome={detail ? deferralOutcomes.get(row.taskId) : undefined}
      members={members} venues={venues} showNote={detail}
      disabled={!deferrals.snapshot.canWrite || Boolean(existing && !existing.canEdit) || !online}
      purchaseControl={<DeferredCheckbox version={states.get(row.taskId)?.version} disabled={!editable || busy}
        run={(gesture, target) => perform(row, settings.checkbox[gesture], target)} />}
      onSave={input => deferrals.save(row.taskId, input)}
      onResolve={detail && existing?.canEdit ? async (resolution, revision) => {
        await deferrals.resolve(row.taskId, resolution, revision);
        setReminders(queue => queue.filter(item => item.tab !== 'deferred' || !item.id.startsWith(row.taskId + ':')));
        setNotice({ body: resolution === 'signed' ? '已记录签名完成' : '已取消返摊安排' });
      } : undefined} />;
  }

  function openBooth(code: string, target?: SVGElement) {
    openSheet({ kind: 'booth', code }, target);
  }

  function openTask(id: string) {
    if (write.current) return;
    const row = rows.find(item => item.taskId === id);
    if (!row) { setNotice({ body: '暂时找不到这项任务，请刷新共享清单。' }); return; }
    if (row.eventMapId !== mapId && maps.some(map => map.id === row.eventMapId)) onMapChange(row.eventMapId);
    openSheet({ kind: 'task', id, intent: 'detail' });
  }

  function share(row: CloudDemandTask) {
    if (write.current) return;
    closeSheet();
    setSharedTask({ id: row.taskId, label: row.boothCode + ' · ' + row.itemName });
    chooseTab('chat');
  }

  const dayIndex = selectedDay ? eventDays?.indexOf(selectedDay) ?? -1 : -1;
  const dayName = dayIndex >= 0 ? `第${dayIndex + 1}天` : undefined;
  const dayHoursLabel = displayDayHours(eventDayHours?.find(hours => hours.date === selectedDay));
  const dayMaps = selectedDay ? maps.filter(map => map.event_day === selectedDay) : maps;
  const dayMapIds = new Set(dayMaps.map(map => map.id));
  const dayRows = rows.filter(row => {
    if (selectedDay) return row.eventDay === selectedDay || (row.eventDay == null && (dayMapIds.has(row.eventMapId) || row.eventMapId === mapId));
    if (activeMap || activity?.eventDay === null) return row.eventDay == null;
    return row.eventMapId === mapId;
  });
  const normalized = query.normalize('NFKC').trim().toLowerCase();
  const shown = (inDeferred ? rows : dayRows).filter(row => {
    const state = states.get(row.taskId);
    if (inDeferred !== deferralRows.has(row.taskId)) return false;
    if (!inDeferred && filter === 'pending' && state?.executionStatus === 'done') return false;
    if (!inDeferred && filter === 'mine' && state?.assignedTo !== userId) return false;
    return !normalized || [row.boothCode, row.itemName, row.customerName, row.hallName, row.venueName]
      .some(value => value.normalize('NFKC').toLowerCase().includes(normalized));
  });
  const sorted = shown.slice().sort((a, b) => {
    if (inDeferred) return (deferralRows.get(a.taskId)?.dueAt ?? '').localeCompare(deferralRows.get(b.taskId)?.dueAt ?? '');
    return a.hallName.localeCompare(b.hallName, 'ja') || a.boothCode.localeCompare(b.boothCode, 'ja', { numeric: true });
  });
  const progress = data?.snapshot;
  const dayProgress = selectedDay && progress ? dayRows.reduce((total, row) => {
    const purchase = states.get(row.taskId)?.purchase;
    if (!purchase) total.remainingCount++;
    else if (purchase.amountMinor === null) total.pendingPriceCount++;
    else total.knownTotalMinor += purchase.amountMinor;
    return total;
  }, { knownTotalMinor: 0, remainingCount: 0, pendingPriceCount: 0 }) : undefined;
  const displayedProgress = dayProgress ?? progress;
  const canManageEvent = progress?.canManageEvent || progress?.canFinalize;
  const activeNav = preferences.nav.filter(item => item.visible);
  const editable = canWrite && Boolean(taskState && (!taskState.assignedTo || taskState.assignedTo === userId));
  const purchaseEditable = editable || canSaveHeld(taskState);
  const taskRecovery = taskState && purchaseQueue.tasks.get(taskState.taskId);
  const recoveredDraft = taskRecovery?.pending?.draft ?? taskRecovery?.draft;
  const purchaseSyncing = taskState?.taskId === purchaseQueue.syncingTaskId;
  const confirmedPurchase = lastSyncedPurchase?.taskId === taskState?.taskId ? lastSyncedPurchase : undefined;
  const waitingForPurchaseRead = Boolean(taskState && confirmedPurchase?.version && BigInt(taskState.version) < BigInt(confirmedPurchase.version));
  const recovery: PurchaseEditorRecovery | undefined = taskState && (canSaveHeld(taskState) || taskRecovery) ? {
    draft: recoveredDraft,
    pending: Boolean(taskRecovery?.pending),
    rejected: taskRecovery?.rejected?.error,
    offline: !online,
    persistDraft(input, previous) { return purchaseQueue.journal.saveDraft(taskState.taskId, previous?.id ?? operationId(), input, previous); },
    onRetry: purchaseQueue.retry,
    onReview: editable && taskRecovery?.rejected ? () => {
      try { purchaseQueue.journal.discardRejected(taskRecovery.rejected!); setWriteError(''); }
      catch (cause) { setWriteError(cause instanceof Error ? cause.message : '暂时无法更新本机记录。'); }
    } : undefined,
  } : undefined;
  const partialOnly = !recoveredDraft || !recoveredDraft.price.trim() && !recoveredDraft.note.trim() && !recoveredDraft.cancelled;
  const recoveryRows = [...purchaseQueue.tasks.entries()];
  const mentions = reminders.filter(item => item.tab === 'chat');
  const mention = mentions[0];
  const deferredReminder = reminders.find(item => item.tab === 'deferred');
  function dismissReminder(id: string) { setReminders(queue => queue.filter(item => item.id !== id)); }
  const activeDate = selectedDay ? `${selectedDay}T12:00:00+09:00` : deferrals.snapshot?.startsAt ?? progress?.startsAt;
  const errors = writeError && <p role="alert" className="field-error">{writeError}</p>;
  const capture = pendingPhoto && <button type="button" className="secondary" disabled={busy} onClick={() => void uploadPhoto(pendingPhoto)}>重试上传同一张照片</button>;

  function card(row: CloudDemandTask) {
    const state = states.get(row.taskId);
    const late = deferralRows.get(row.taskId);
    return <LiveFieldTaskCard key={row.taskId} task={row} state={state} preferences={taskPreferences}
      selected={selected?.has(row.taskId)} selecting={selected !== null} onSelect={() => changeSelection(row.taskId)}
      onStartSelect={() => changeSelection(row.taskId)} onAction={(action, target) => perform(row, action, target)}
      mapPreview={<BoothThumbnail unit={row.eventMapId === activity?.map.id ? boothUnits.get(row.eventBoothId) : undefined} />}
      onImage={(image, target) => {
        if (image !== 'map') { openSheet({ kind: 'image', id: row.taskId, image }, target); return; }
        closeSheet();
        chooseTab('map');
        setActiveBooth({ mapId: row.eventMapId, code: row.boothCode });
        if (row.eventMapId !== mapId) { setZoom(1); onMapChange(row.eventMapId); }
      }}
      deferPanel={deferralPanel(row, canWrite && (!state?.assignedTo || state.assignedTo === userId))}
      deferredLabel={late ? tokyoDeferralTime.format(new Date(late.dueAt)) + (Date.parse(late.dueAt) <= deferrals.now ? ' · 已到时间' : '') : undefined}
      busy={busy} />;
  }

  if (accessLost) return <main className="main-content">
    <section className="panel event-maps" aria-label="活动现场">
      <h1>活动现场</h1>
      <p role="alert">当前账号无法进入这场活动。</p>
      <div className="map-draft-actions">
        <button type="button" className="secondary" onClick={onBack}>返回活动工作区</button>
        <button type="button" className="text-button" onClick={() => void refresh()}>重新读取权限</button>
      </div>
    </section>
  </main>;

  return <div className="field-page live-field-page" ref={root}
    style={viewportBounds ? { '--live-field-viewport': viewportBounds.height + 'px', '--live-field-viewport-top': viewportBounds.top + 'px' } as CSSProperties : undefined}>
    <div className="field-frame" inert={Boolean(sheet)} data-chrome-hidden={chromeHidden}>
      <header className="field-topbar" onFocusCapture={() => setChromeHidden(false)}>
        <button type="button" className="field-icon-button" aria-label="返回活动工作区" onClick={onBack}><ArrowLeft size={21} /></button>
        <div><button type="button" className="live-field-event-heading" title={activity?.eventName} onClick={event => openSheet({ kind: 'event' }, event.currentTarget)}>
          <strong>{activity?.eventName ?? '活动现场'}</strong>
          {activeDate && <span>{dayName && `${dayName} · `}{tokyoDate.format(new Date(activeDate))}</span>}<ChevronDown size={15} />
        </button></div>
        <button type="button" className="field-icon-button" aria-label="现场设置" onClick={event => openSheet({ kind: 'settings' }, event.currentTarget)}><Settings size={21} /></button>
      </header>
      <main className="field-main" ref={mainViewport}
        onTouchStartCapture={event => {
          const touch = event.touches[0];
          chromeTouch.current = event.touches.length === 1 && !chromeSwipeExcluded(event.target) && !document.activeElement?.matches(fieldEditableTarget)
            ? { id: touch.identifier, swipe: startFieldChromeSwipe(touch.clientX, touch.clientY) } : undefined;
        }} onTouchMoveCapture={event => {
          const active = chromeTouch.current;
          const touch = event.touches[0];
          if (!active || event.touches.length !== 1 || touch.identifier !== active.id) { chromeTouch.current = undefined; return; }
          const next = moveFieldChromeSwipe(active.swipe, touch.clientX, touch.clientY);
          if (next !== undefined) setChromeHidden(next);
        }} onTouchEndCapture={() => { chromeTouch.current = undefined; }} onTouchCancelCapture={() => { chromeTouch.current = undefined; }}
        onWheelCapture={event => {
          if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX) || chromeSwipeExcluded(event.target) || document.activeElement?.matches(fieldEditableTarget)) return;
          const wheel = chromeWheel.current;
          const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? event.currentTarget.clientHeight : 1);
          wheel.distance = event.timeStamp - wheel.at < 160 && Math.sign(wheel.distance) === Math.sign(delta) ? wheel.distance + delta : delta;
          wheel.at = event.timeStamp;
          if (wheel.distance >= 24) setChromeHidden(true);
          else if (wheel.distance <= -14) setChromeHidden(false);
        }} onFocusCapture={event => { if (event.target.matches(fieldEditableTarget)) setChromeHidden(false); }}>
        {!online && <p className="field-notice" role="status">网络已断开。可继续录入已领取任务的购买结果，保存后等待联网同步。</p>}
        {purchaseQueue.error && <p className="field-error" role="status">此设备暂时无法使用本机购买草稿，可联网提交。</p>}
        {readError && <div className="field-error" role="alert">{readError} <button className="text-button" onClick={() => void refresh()}>重试</button></div>}
        {!sheet && errors}{!sheet && capture}
        <section hidden={tab !== 'map'} aria-label="活动地图">
          {maps.length > 1 && <div className="field-map-picker"><EventMapSelector maps={maps} selectedMapId={mapId} eventDays={eventDays} disabled={busy}
            onChange={id => { setZoom(1); setActiveBooth(undefined); onMapChange(id); }} /></div>}
          <FieldTeamTools client={client} teamId={teamId} eventId={eventId} userId={userId} maps={dayMaps} tasks={dayRows} mapId={mapId} eventDay={selectedDay}
            onNavigate={(id, code) => {
              chooseTab('map');
              if (code) setActiveBooth({ mapId: id, code });
              if (id !== mapId) { setZoom(1); onMapChange(id); }
            }} onRescueDraft={body => { setSharedDraft({ body, kind: 'rescue' }); chooseTab('chat'); }} />
          {activity && mapError && <p className="field-error" role="alert">{mapError} <button className="text-button" onClick={onRetryMap}>重试</button></p>}
          {activity ? <div className="field-map-section">
            <div className="field-map-tools"><div>{[activity.venueName, activity.hallName].filter(Boolean).join(' · ')}</div><div>
              <button type="button" className="field-icon-button" aria-label="缩小地图" onClick={() => setZoom(value => Math.max(1, value - .5))}><Minus size={18} /></button>
              <button type="button" className="field-fit" onClick={() => { setZoom(1); mapViewport.current?.scrollTo(0, 0); }}>{Math.round(zoom * 100)}%</button>
              <button type="button" className="field-icon-button" aria-label="放大地图" onClick={() => setZoom(value => Math.min(8, value + .5))}><Plus size={18} /></button>
            </div></div>
            <div className="field-map-viewport" ref={mapViewport}>
              <FieldMapCanvas map={activity.map} zoom={zoom} published background={activity.background}
                requestCount={code => rowsByBooth.get(code)?.length ?? 0}
                tone={code => {
                  const booth = rowsByBooth.get(code);
                  if (activeBooth?.mapId === mapId && activeBooth.code === code) return 'mine';
                  if (!data) return 'unknown';
                  return !booth?.length ? 'empty' : booth.every(row => states.get(row.taskId)?.executionStatus === 'done') ? 'recorded'
                    : booth.some(row => states.get(row.taskId)?.assignedTo === userId) ? 'mine' : 'pending';
                }} open={openBooth} />
            </div>
          </div> : mapError ? <p className="field-error" role="alert">{mapError} <button className="text-button" onClick={onRetryMap}>重试</button></p> : <p role="status">正在读取地图…</p>}
          {activeBooth?.mapId === mapId && activity && <button type="button" className="secondary live-field-route-stop"
            onClick={() => openBooth(activeBooth.code)}>查看 {activeBooth.code} 摊位</button>}
        </section>
        <section hidden={tab !== 'tasks'} className="field-task-section" aria-label={inDeferred ? '滞后任务' : '待办任务'}>
          {preferences.deferral.enabled && deferrals.error && <p className="field-notice" role="status">{deferrals.error}</p>}
          {recoveryRows.length > 0 && <details className="live-field-recovery">
            <summary>本机购买记录 · {recoveryRows.length} 项</summary>
            <ul>{recoveryRows.map(([taskId, item]) => {
              const row = rows.find(candidate => candidate.taskId === taskId);
              const draft = item.pending?.draft ?? item.draft;
              const label = item.pending ? (purchaseQueue.syncingTaskId === taskId ? '正在同步' : '待同步') : item.rejected ? '需核对' : '草稿';
              return <li key={taskId}>
                {row ? <button type="button" className="text-button" onClick={() => openTask(taskId)}>{row.boothCode} · {row.itemName}</button>
                  : <span>{draft ? `数量 ${draft.quantity || '—'} · 单价 ${draft.price || '待补价'}` : '购买记录'}</span>}
                <small>{label}</small>
                {!row && draft?.note && <p>{draft.note}</p>}
                {!row && item.rejected?.error && <p>{item.rejected.error}</p>}
              </li>;
            })}</ul>
            {online && recoveryRows.some(([, item]) => item.pending) && <button type="button" className="text-button"
              disabled={Boolean(purchaseQueue.syncingTaskId)} onClick={purchaseQueue.retry}>重试待同步记录</button>}
          </details>}
          <label className="field-search"><Search size={17} /><input placeholder="搜索摊位、商品或客户" value={query} onChange={event => setQuery(event.target.value)} /></label>
          {!inDeferred && <div className="field-filters">{([['pending', '待办'], ['mine', '我负责'], ['all', '全部']] as const).map(([value, label]) =>
            <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>}
          {selected && <div className="live-field-list-tools"><span>已选 {selected.size} 项</span><button className="secondary"
            disabled={busy || !canWrite || !selected.size} onClick={() => {
              const items = [...selected].flatMap(id => {
                const state = states.get(id);
                return state ? [{ taskId: id, version: state.version }] : [];
              });
              if (items.length === selected.size) void save({ type: 'claim', items }).then(ok => { if (ok) setSelected(null); });
            }}>领取所选</button><button type="button" className="text-button" onClick={() => setSelected(null)}>结束多选</button></div>}
          <div className="field-task-list">{sorted.map(card)}</div>
          {reminderOnly.length > 0 && <section className="field-task-list live-field-reminders" aria-label="其他日期的返摊提醒">
            <h3>其他日期的返摊提醒</h3>
            {reminderOnly.map(row => <article key={row.taskId} data-field-reminder={row.taskId} className="field-difference-card">
              <strong>{row.boothCode} · {row.itemName}</strong>
              <span>{tokyoDeferralTime.format(new Date(row.dueAt))} · {row.audienceLabel}</span>
              {row.signingNote && <p>{row.signingNote}</p>}
            </article>)}
          </section>}
          {!sorted.length && !reminderOnly.length && <p className="field-empty">{!data && !readError ? '正在读取共享任务…' : inDeferred ? '没有滞后任务' : '没有符合条件的待办'}</p>}
          {canWrite && activity && !inDeferred && !selected && <button type="button" className="live-field-add" aria-label="添加临时订单"
            onClick={event => { setActiveBooth(undefined); openSheet({ kind: 'add' }, event.currentTarget); }}><Plus size={24} /></button>}
        </section>
        <section hidden={tab !== 'differences'} className="field-differences" aria-label="购买对照">
          <div className="live-field-summary">
            <strong>{dayName ? `${dayName}购买对照` : selectedDay ? '当日购买对照' : '购买对照'}</strong>
            {displayedProgress && <span>已知金额 {fieldMoney(Number.isSafeInteger(displayedProgress.knownTotalMinor) ? displayedProgress.knownTotalMinor : null)} · 待记录 {displayedProgress.remainingCount} · 待补价 {displayedProgress.pendingPriceCount}</span>}
            {progress && <div className="live-field-detail-actions">
              <button type="button" className="secondary" onClick={event => openSheet({ kind: 'settle', scope: 'day' }, event.currentTarget)}>
                {selectedDay ? '当天结算' : '结算明细'}</button>
              {selectedDay && <button type="button" className="text-button" onClick={event => openSheet({ kind: 'settle', scope: 'event' }, event.currentTarget)}>汇总结算</button>}
            </div>}
          </div>
          {dayRows.map(row => {
            const actual = states.get(row.taskId)?.purchase;
            return <button type="button" className="field-difference-card" key={row.taskId}
              onClick={event => openSheet({ kind: 'settle', scope: 'day', taskId: row.taskId }, event.currentTarget)}>
              <div><strong>{row.boothCode} · {row.itemName}</strong><span>{row.hallName} · {row.customerName}</span></div>
              <dl><div><dt>要买</dt><dd>{row.quantityRequested} {row.unitLabel}<span>预期单价 {fieldMoney(row.maxUnitPriceMinor)}</span></dd></div>
              <div><dt>买到</dt><dd>{actual ? actual.resultStatus === 'unavailable' ? '无货' : actual.resultStatus === 'cancelled' ? '已取消' : actual.quantity + ' ' + row.unitLabel : '尚未记录'}
                {actual && <span>{actual.quantity > 0 && '实际单价 ' + fieldMoney(actual.unitPriceMinor) + ' · '}金额 {fieldMoney(actual.amountMinor)}</span>}</dd></div></dl>
              {actual && (actual.quantity !== row.quantityRequested || (actual.unitPriceMinor !== null && row.maxUnitPriceMinor !== null && actual.unitPriceMinor !== row.maxUnitPriceMinor)) &&
                <p className="field-delta">与原需求有差异</p>}
            </button>;
          })}
        </section>
        <section hidden={tab !== 'chat'} aria-label="活动聊天">
          <FieldChat client={client} teamId={teamId} eventId={eventId} userId={userId}
            eventDay={chatDay} requestedRoomId={reminderRoom ?? location.chatRoomId}
            onRequestedRoomConsumed={reminderRoom ? () => setReminderRoom(undefined) : undefined}
            sharedTask={sharedTask} onSharedTaskConsumed={() => setSharedTask(undefined)}
            sharedDraft={sharedDraft} onSharedDraftConsumed={() => setSharedDraft(undefined)}
            onTaskOpen={openTask} taskHref={id => {
              const row = rows.find(item => item.taskId === id);
              return row ? eventFieldHash({ teamId, eventId, mapId: row.eventMapId, taskId: id }) : undefined;
            }} active={tab === 'chat'} onMention={message => enqueueReminder({ id: message.id, body: message.body || '打开聊天查看消息',
              tab: 'chat', roomId: message.roomId, sender: message.authorName })} />
        </section>
      </main>
      <nav className="field-bottom-nav live-field-nav" aria-label="现场导航" onFocusCapture={() => setChromeHidden(false)}
        style={{ gridTemplateColumns: 'repeat(' + activeNav.length + ',1fr)' }}>
        {activeNav.map(({ tab: item }) => <NavigationButton key={item} tab={item} current={item === tab} deferred={inDeferred}
          trigger={preferences.deferral.enabled && item === preferences.deferral.trigger.tab ? preferences.deferral.trigger.gesture : undefined}
          onSelect={() => chooseTab(item)} onDeferred={() => showDeferred(true)} />)}
      </nav>
      {mention && <FieldMentionToast key={mention.id} body={mention.body} sender={mention.sender} more={mentions.length - 1}
        onOpen={() => { setReminderRoom(mention.roomId); chooseTab('chat'); dismissReminder(mention.id); }}
        onDismiss={() => dismissReminder(mention.id)} />}
      {deferredReminder ? <div className="live-field-notice" role="status">
        <button type="button" onClick={() => {
          setReminderTask(deferredReminder.taskId);
          showDeferred();
          dismissReminder(deferredReminder.id);
        }}>{deferredReminder.body}</button>
        <button type="button" className="text-button" onClick={() => dismissReminder(deferredReminder.id)}>关闭</button>
      </div> : notice && <div className="live-field-notice" role="status">
        <span>{notice.body}</span>
        {notice.signingTask && <button type="button" onClick={() => {
          if (write.current || !notice.signingTask) return;
          openSheet({ kind: 'task', id: notice.signingTask, intent: 'detail', showDeferral: true });
          setNotice(undefined);
        }}>安排返摊</button>}
        <button type="button" className="text-button" onClick={() => setNotice(undefined)}>关闭</button>
      </div>}
    </div>
    <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={choosePhoto} />
    {sheet && <FieldSheet title={sheet.kind === 'task' ? task ? task.boothCode + ' · ' + task.itemName : '任务详情'
      : sheet.kind === 'booth' ? sheet.code : sheet.kind === 'settings' ? '现场设置' : sheet.kind === 'event' ? activity?.eventName ?? '活动详情'
        : sheet.kind === 'add' ? '临时追加订单' : sheet.kind === 'image' ? '任务图片' : '购买结算'} close={closeSheet} restoreTo={opener.current} label="现场操作"
      dragBody={sheet.kind === 'task' || sheet.kind === 'booth'} dismissDisabled={busy}>
      {errors}{capture}
      {sheet.kind === 'settings' && <div className="live-field-form"><FieldPushSettings client={client} userId={userId} />
        <FieldPreferences value={preferences} onChange={setPreferences} /></div>}
      {sheet.kind === 'event' && <div className="live-field-form">
        {maps.length > 1 ? <EventMapSelector maps={maps} selectedMapId={mapId} eventDays={eventDays} disabled={busy} onChange={id => {
          setZoom(1); setSelected(null); closeSheet(); onMapChange(id);
        }} /> : activity && <p>{[activity.venueName, activity.hallName].filter(Boolean).join(' · ')}</p>}
        {selectedDay && eventDayHours && <p>{dayName && `${dayName} · `}{selectedDay} · {dayHoursLabel ?? '时间未设置'}（日本时间）</p>}
        {(!selectedDay || !eventDayHours) && deferrals.snapshot && <FieldEventSchedule startsAt={deferrals.snapshot.startsAt} endsAt={deferrals.snapshot.endsAt}
          scheduleRevision={deferrals.snapshot.scheduleRevision} canManage={deferrals.snapshot.canManage} onSave={deferrals.saveSchedule} />}
      </div>}
      {sheet.kind === 'task' && task && (sheet.intent === 'complete-partial' && taskState && taskState.executionStatus !== 'done' &&
        purchaseEditable && partialOnly && !waitingForPurchaseRead
        ? <FieldPartialCompletion key={`${task.taskId}:${confirmedPurchase?.receiptId ?? ''}`} task={task} state={taskState}
          busy={busy || purchaseSyncing} recovery={recovery} onSave={(command, draft) => void save(command, true, false, draft)} />
        : <div className="live-field-detail">
        <p className="field-fixture-customer">{task.customerName} · {task.hallName}</p>
        <div className="field-original"><span>原需求<strong>{task.quantityRequested} {task.unitLabel}</strong></span><span>预期单价<strong>{fieldMoney(task.maxUnitPriceMinor)}</strong></span></div>
        {task.note && <p className="field-request-note">{task.note}</p>}
        {task.boothCustomerNote && <p className="field-request-note">{task.boothCustomerNote}</p>}
        <div className="live-field-detail-actions">
          <button className="secondary" onClick={() => share(task)}><Share2 size={15} />分享到聊天</button>
          <button className="secondary" onClick={() => openSheet({ kind: 'image', id: task.taskId, image: 'demand' })}><ImageIcon size={15} />需求图</button>
          <button className="secondary" onClick={() => openSheet({ kind: 'image', id: task.taskId, image: 'booth' })}>品书图</button>
          <button className="secondary" onClick={() => openSheet({ kind: 'image', id: task.taskId, image: 'actual' })}>实拍图</button>
          {canWrite && <button className="secondary" onClick={() => beginPhoto(task.taskId)}><Camera size={15} />拍照</button>}
        </div>
        {!purchaseEditable && taskState && <p className="field-notice">{taskState.assignedTo && taskState.assignedTo !== userId
          ? (members.find(member => member.id === taskState.assignedTo)?.name ?? '队友') + '负责此任务'
          : progress?.finalized ? '本场购买已结算' : '当前只能查看此任务'}</p>}
        {taskState?.provisional && <p className="field-notice">已暂记{taskState.provisional === 'partial' ? '少货' : '无货'}，仍在待办。</p>}
        {editable && taskState && !taskState.assignedTo && taskState.executionStatus !== 'done' && <button className="secondary" disabled={busy} onClick={() => void save({
          type: 'claim', items: [{ taskId: task.taskId, version: taskState.version }],
        })}>领取任务</button>}
        {canWrite && taskState?.assignedTo && !taskRecovery?.pending && taskState.executionStatus !== 'done' && (taskState.assignedTo === userId || canManageEvent)
          && <FieldTaskAssignment key={taskState.taskId + ':' + taskState.assignedTo} state={taskState} members={members}
            busy={busy} onSave={command => void save(command)} />}
        {waitingForPurchaseRead ? <p role="status">购买记录已同步，正在读取最新结果…</p> : taskState
          ? <FieldPurchaseEditor key={`${task.taskId}:${sheet.intent}:${confirmedPurchase?.receiptId ?? ''}`} task={task} state={taskState}
            intent={sheet.intent} canEdit={purchaseEditable} busy={busy || purchaseSyncing} recovery={recovery}
            preparingMark={preparingMark} confirmedVersion={sheet.confirmedVersion}
            onSave={(command, draft) => void save(command, true, false, draft)} /> : <p role="status">正在读取购买记录…</p>}
        {preferences.deferral.enabled && (deferrals.snapshot?.canWrite || deferralRows.has(task.taskId) || deferralOutcomes.has(task.taskId)) &&
          <details className="live-field-detail-defer" open={sheet.showDeferral || deferralRows.has(task.taskId) || deferralOutcomes.has(task.taskId) || undefined}>
          <summary>滞后与返摊签名</summary>{deferralPanel(task, editable, true)}</details>}
      </div>)}
      {sheet.kind === 'image' && task && (sheet.image === 'actual'
        ? <PhotoGallery client={client} teamId={teamId} eventId={eventId} userId={userId} taskId={task.taskId} />
        : <Gallery images={sheet.image === 'booth' ? task.boothImage : task.requestImage} />)}
      {sheet.kind === 'booth' && <div className="field-task-list">
        {rowsByBooth.get(sheet.code)?.map(card)}
        {!rowsByBooth.has(sheet.code) && <p className="field-shared-empty">此摊位没有共享需求。</p>}
        {canWrite && activity && <button className="secondary" onClick={() => {
          setActiveBooth({ mapId, code: sheet.code });
          setSheet({ kind: 'add' });
        }}>为此摊位添加临时订单</button>}
      </div>}
      {sheet.kind === 'add' && activity && <AddOrder activity={activity} boothCode={activeBooth?.mapId === mapId ? activeBooth.code : undefined}
        busy={busy} onSave={command => void save(command, true)} />}
      {sheet.kind === 'settle' && <FieldSettlementReview client={client} userId={userId} teamId={teamId} eventId={eventId}
        revision={progress?.revision} eventDay={sheet.scope === 'day' ? selectedDay : undefined} focusTaskId={sheet.taskId} />}
    </FieldSheet>}
  </div>;
}
