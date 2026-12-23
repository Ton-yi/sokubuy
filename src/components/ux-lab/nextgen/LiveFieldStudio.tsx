import './nextgen-lab.css';
import './nextgen-studios-b.css';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { AlarmClock, ArrowRight, Check, ChevronDown, Minus, Plus, Undo2, Users, X, type LucideIcon } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { NEXTGEN_CLIENTS, createInitialEventWizard, createInitialRunners } from './nextgen-fixtures.ts';
import { formatJpy, tr } from './nextgen-i18n.ts';
import { NEXTGEN_RELATIVE_PRESETS, applyFieldItemAction, computeBoothFieldStats, computeNextgenRelativeClock } from './nextgen-model.ts';
import type { BoothItemState, DeferralInputMode, NextgenFieldBooth, NextgenFieldItem, NextgenStudioId } from './nextgen-types.ts';

export interface LiveFieldStudioProps {
  booths: NextgenFieldBooth[];
  focusedBooth?: { code: string; seq: number } | null;
  onBoothsChange: (next: NextgenFieldBooth[]) => void;
  onOpenStudio?: (studio: NextgenStudioId, boothCode?: string) => void;
  onToast: (msg: string) => void;
}

/** zh / ja / en copy, and `tr` bound to the current locale. */
type Phrase = readonly [zh: string, ja: string, en: string];
type Translate = (...phrase: Phrase) => string;
type Detent = 'peek' | 'mid' | 'full';
type MarkerState = 'open' | 'done' | 'deferred';
type LegPart = 'walked' | 'next' | 'ahead';
type QuickAct = 'bought' | 'partial' | 'soldout';
type Stops = ReadonlyArray<readonly [dx: number, dy: number]>;
interface ItemFilter { id: string; label: Phrase; states: readonly BoothItemState[] }

const minutesOf = (clock: string) => { const [hour, minute] = clock.split(':').map(Number); return hour * 60 + minute; };
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

const NOW_CLOCK = '10:35';
const NOW_MIN = minutesOf(NOW_CLOCK);
/** Latest time the pickers offer, as minutes from now. Anything past closing is clamped by the model. */
const MAX_OFFSET = 16 * 60 + 55 - NOW_MIN;
const [HOURS, MINUTES] = [[10, 11, 12, 13, 14, 15, 16], Array.from({ length: 12 }, (_, i) => i * 5)];
const DENSE_ITEMS = 6; // from this many items on, the list gets its filter bar
const RUNNERS = createInitialRunners();
const { priorityStyles: PRIORITY_STYLES } = createInitialEventWizard();

const DETENTS: ReadonlyArray<readonly [Detent, Phrase]> = [['peek', ['地图', '地図', 'Map']], ['mid', ['平衡', '半々', 'Both']], ['full', ['全单', '全件', 'List']]];
const NEXT_DETENT: Record<Detent, Detent> = { mid: 'full', full: 'peek', peek: 'mid' };
const QUICK_ACTS: ReadonlyArray<readonly [QuickAct, LucideIcon, Phrase]> = [['bought', Check, ['买齐', '購入済み', 'Bought']], ['partial', Minus, ['少货', '一部購入', 'Partial']], ['soldout', X, ['无货', '完売', 'Sold out']]];
const FILTERS: readonly ItemFilter[] = [
  { id: 'all', label: ['全部', 'すべて', 'All'], states: ['pending', 'bought', 'partial', 'soldout', 'deferred'] },
  { id: 'todo', label: ['待处理', '未処理', 'To do'], states: ['pending'] },
  { id: 'short', label: ['少/无货', '一部・完売', 'Short'], states: ['partial', 'soldout'] },
  { id: 'deferred', label: ['滞后', '後回し', 'Deferred'], states: ['deferred'] },
];
const MARKER_TEXT: Record<MarkerState, Phrase> = { open: ['进行中', '巡回中', 'open'], done: ['已处理完', '処理完了', 'done'], deferred: ['已滞后', '後回し中', 'deferred'] };

/** Venue plan, 400 x 300. Table rows are [x, y, width, height, step, count]; leg n leads to the booth with routeOrder n + 1. */
const HALLS = [['東1-3', 'M16 14H384V104H206V184H16Z', 214, 97], ['東4-6', 'M214 112H384V184H214Z', 336, 125], ['西1-2', 'M16 206H384V290H16Z', 336, 223]] as const;
const TABLES = [[24, 19, 18, 8, 22, 16], [36, 36, 12, 30, 28, 12], [40, 87, 24, 9, 30, 5], [36, 128, 12, 46, 28, 6], [226, 134, 12, 40, 26, 5], [36, 230, 12, 38, 28, 12], [24, 277, 18, 8, 22, 16]]
  .map(([x, y, w, h, step, count]) => Array.from({ length: count }, (_, i) => `M${x + i * step} ${y}h${w}v${h}h${-w}z`).join(''));
const LEGS = ['M24 196V108H112', 'M112 108H198V78H296', 'M296 78H372V196H192V216'];

/** Someone standing at a booth is drawn in the aisle beside it, so halo and marker never cover each other. Mina is walking. */
const STILL: Stops = [[0, 0]];
const MATE_STOPS: Partial<Record<string, Stops>> = { 'r-akira': [[0, 15]], 'r-kana': [[0, -14]], 'r-ren': [[0, 14]], 'r-mina': [[0, 0], [11, -0.5], [-8, 0]] };
const [PING_SEC, BEAT_SEC] = [24, 3];

const isUnresolved = ({ state }: NextgenFieldItem) => state === 'pending' || state === 'deferred';
const copiesOf = ({ splits }: NextgenFieldItem): [got: number, want: number] => [splits.reduce((sum, split) => sum + split.fulfilled, 0), splits.reduce((sum, split) => sum + split.requested, 0)];
const markerState = (booth: NextgenFieldBooth): MarkerState => (!booth.items.some(isUnresolved) ? 'done' : booth.deferredUntil ? 'deferred' : 'open');
/** Below 980px the sheet covers the map; above it they sit side by side. */
const sheetCoversMap = () => !window.matchMedia('(min-width: 980px)').matches;

/** Hands one client a share of what was bought, then lets the item's state follow the new total. */
function allocate(item: NextgenFieldItem, clientId: string, fulfilled: number): NextgenFieldItem {
  const splits = item.splits.map(split => (split.clientId === clientId ? { ...split, fulfilled: clamp(fulfilled, 0, split.requested) } : split));
  const [got, want] = copiesOf({ ...item, splits });
  return { ...item, splits, state: got === 0 ? 'soldout' : got < want ? 'partial' : 'bought' };
}

/** Highlights the leg leading into the next unfinished booth; everything up to the active booth is walked. */
function legParts(route: readonly NextgenFieldBooth[], currentId: string, nextId?: string): LegPart[] {
  const currentIdx = Math.max(0, route.findIndex(item => item.id === currentId));
  const nextIdx = nextId ? route.findIndex(item => item.id === nextId) : -1;
  return route.map((_, i) => (i === nextIdx ? 'next' : i <= currentIdx ? 'walked' : 'ahead'));
}

function FloorPlan({ t, parts }: { t: Translate; parts: readonly LegPart[] }) {
  return (
    <svg className="nx-fld-map" viewBox="0 0 400 300" lang="ja" role="img" aria-label={t('会场示意图与今日路线', '会場イメージと本日のルート', 'Venue sketch with today’s route')}>
      {HALLS.map(([code, outline]) => <path key={code} className="nx-fld-hall" d={outline} strokeLinejoin="round" />)}
      {TABLES.map(row => <path key={row} className="nx-fld-block" d={row} />)}
      {HALLS.map(([code, , x, y]) => <text key={code} className="nx-fld-label" x={x} y={y}>{code}</text>)}
      <text className="nx-fld-label" x={32} y={199}>入口</text>
      {LEGS.slice(0, parts.length).map((leg, i) => <path key={leg} className="nx-fld-leg" data-part={parts[i] === 'next' ? 'route' : parts[i]} d={leg} />)}
      {parts.includes('next') ? <path className="nx-fld-leg" data-part="next" d={LEGS[parts.indexOf('next')]} /> : null}
    </svg>
  );
}

/** Each halo ring empties as the last ping ages and refills when the next one arrives, which is also when a walking teammate moves. */
function MateLayer() {
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setBeat(prev => prev + 1), BEAT_SEC * 1000);
    return () => window.clearInterval(timer);
  }, []);
  return RUNNERS.map(({ id, name, initial, tone, mapX, mapY, lastPingSec }) => {
    const elapsed = lastPingSec + beat * BEAT_SEC;
    const stops = MATE_STOPS[id] ?? STILL;
    const [dx, dy] = stops[Math.floor(elapsed / PING_SEC) % stops.length];
    return (
      <div key={id} className="nx-fld-mate" data-runner-tone={tone} style={{ '--x': mapX + dx, '--y': mapY + dy } as CSSProperties}>
        <span className="nx-halo" aria-hidden="true" style={{ '--nx-fresh': Math.max(0.06, 1 - (elapsed % PING_SEC) / PING_SEC) } as CSSProperties}>{initial}</span><small lang="ja">{name}</small>
      </div>
    );
  });
}

/** Tap to cycle, or drag. The sheet follows the finger through --nx-cover on the root, so a drag never re-renders the item list. */
function SheetGrab({ t, detent, root, onDetent }: { t: Translate; detent: Detent; root: RefObject<HTMLDivElement | null>; onDetent: (next: Detent) => void }) {
  const drag = useRef<{ id: number; y: number; stops: Record<Detent, number>; moved: boolean } | null>(null);
  const swallowClick = useRef(false);
  const start = (event: PointerEvent<HTMLButtonElement>) => {
    const height = root.current?.clientHeight ?? 0;
    if (event.button !== 0 || height === 0) return;
    // The same three heights as --nx-cover in nextgen-studios-b.css.
    drag.current = { id: event.pointerId, y: event.clientY, stops: { peek: 138, mid: height * 0.54, full: height - 52 }, moved: false };
    swallowClick.current = false;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* The pointer is already up. */ }
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const [now, node] = [drag.current, root.current];
    if (!now || !node || event.pointerId !== now.id) return;
    const lift = now.y - event.clientY;
    if (!now.moved && Math.abs(lift) < 6) return;
    now.moved = true;
    node.dataset.dragging = 'true';
    node.style.setProperty('--nx-cover', `${Math.round(clamp(now.stops[detent] + lift, now.stops.peek, now.stops.full))}px`);
  };
  const end = (event: PointerEvent<HTMLButtonElement>, keep: boolean) => {
    const now = drag.current;
    if (!now || event.pointerId !== now.id) return;
    drag.current = null;
    if (!now.moved) return;
    swallowClick.current = true;
    root.current?.removeAttribute('data-dragging');
    root.current?.style.removeProperty('--nx-cover');
    if (!keep) return;
    // Settle on the nearest height. A clear pull that still ends nearest to where it began moves one step.
    const lift = now.y - event.clientY;
    const order = DETENTS.map(([id]) => id);
    const gap = (id: Detent) => Math.abs(now.stops[id] - now.stops[detent] - lift);
    const nearest = order.reduce((best, id) => (gap(id) < gap(best) ? id : best));
    onDetent(nearest !== detent || Math.abs(lift) < 44 ? nearest : order[clamp(order.indexOf(detent) + Math.sign(lift), 0, 2)]);
  };

  return (
    <button type="button" className="nx-fld-grab" aria-label={t('切换清单高度，可点按或上下拖动', 'リストの高さを切替（タップまたは上下にドラッグ）', 'Change the list height. Tap or drag')}
      onPointerDown={start} onPointerMove={move} onPointerUp={event => end(event, true)} onPointerCancel={event => end(event, false)}
      onClick={event => { if (swallowClick.current && event.detail > 0) swallowClick.current = false; else onDetent(NEXT_DETENT[detent]); }} />
  );
}

function ChipRow({ label, value, options, onPick }: { label: string; value: number; options: ReadonlyArray<readonly [value: number, text: string, disabled?: boolean]>; onPick: (value: number) => void }) {
  const row = useRef<HTMLDivElement>(null);
  // Bring the chosen chip into view once. Later taps leave the row where the thumb is.
  useEffect(() => {
    const chip = row.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row.current && chip) row.current.scrollLeft = chip.offsetLeft - row.current.offsetLeft - (row.current.clientWidth - chip.offsetWidth) / 2;
  }, []);
  return (
    <div ref={row} className="nx-fld-chips" role="group" aria-label={label}>
      {options.map(([id, text, disabled = false]) => <button key={id} type="button" className="nx-fld-chip" aria-pressed={id === value} disabled={disabled} onClick={() => onPick(id)}>{text}</button>)}
    </div>
  );
}

function DeferPanel({ t, booth, onConfirm, onCancel }: { t: Translate; booth: NextgenFieldBooth; onConfirm: (clock: string) => void; onCancel: () => void }) {
  const [mode, setMode] = useState<DeferralInputMode>('relative');
  /** Minutes from now. Both modes edit this one value, so switching keeps the chosen time. */
  const [offset, setOffset] = useState(() => (booth.deferredUntil ? clamp(minutesOf(booth.deferredUntil) - NOW_MIN, 5, MAX_OFFSET) : 20));
  const due = computeNextgenRelativeClock({ nowClock: NOW_CLOCK, offsetMinutes: offset });
  const [hour, minute] = [Math.floor((NOW_MIN + offset) / 60), (NOW_MIN + offset) % 60];
  const set = (next: number) => setOffset(clamp(next, 5, MAX_OFFSET));
  const count = booth.items.filter(isUnresolved).length;
  return (
    <section className="nx-fld-defer nx-enter" aria-label={t('滞后提醒', '後回し通知', 'Defer this booth')}>
      <div className="nx-seg" role="group" aria-label={t('时间输入方式', '時刻の入力方法', 'How to set the time')}>
        <button type="button" aria-pressed={mode === 'relative'} onClick={() => setMode('relative')}>{t('相对时间（默认）', '相対時間（標準）', 'From now (default)')}</button>
        <button type="button" aria-pressed={mode === 'absolute'} onClick={() => setMode('absolute')}>{t('绝对时间', '時刻指定', 'Clock time')}</button>
      </div>
      {mode === 'relative' ? (
        <>
          <ChipRow key="offset" label={t('多久以后', '何分後', 'How long from now')} value={offset} onPick={set} options={NEXTGEN_RELATIVE_PRESETS.map(m => [m, m < 60 ? `+${m}m` : `+${m / 60}h`] as const)} />
          <div className="nx-fld-step" role="group" aria-label={t('微调', '微調整', 'Fine-tune')}>
            <button type="button" className="nx-btn nx-btn--icon" aria-disabled={offset <= 5} aria-label={t('提前 5 分钟', '5分早める', '5 minutes earlier')} onClick={() => set(offset - 5)}>−5m</button>
            <output>{t(`${offset} 分钟`, `${offset}分`, `${offset} min`)}</output>
            <button type="button" className="nx-btn nx-btn--icon" aria-disabled={offset >= MAX_OFFSET} aria-label={t('推后 5 分钟', '5分遅らせる', '5 minutes later')} onClick={() => set(offset + 5)}>+5m</button>
          </div>
        </>
      ) : (
        <>
          <ChipRow key="hour" label={t('小时', '時', 'Hour')} value={hour} onPick={next => set(next * 60 + minute - NOW_MIN)} options={HOURS.map(h => [h, t(`${h} 时`, `${h}時`, `${h}h`)] as const)} />
          <ChipRow key="minute" label={t('分钟', '分', 'Minute')} value={minute} onPick={next => set(hour * 60 + next - NOW_MIN)} options={MINUTES.map(m => [m, `:${String(m).padStart(2, '0')}`, hour * 60 + m <= NOW_MIN] as const)} />
        </>
      )}
      <output className="nx-fld-due">
        <b key={due.targetClock} data-flash="">→ {due.targetClock} JST</b>
        <small>{due.clamped ? t('超过 16:30 离场时间，按 16:30 提醒', '16:30 の撤収を過ぎるため 16:30 に通知', 'Past the 16:30 close, so it is set to 16:30') : t(`${due.effectiveOffset} 分钟后提醒`, `${due.effectiveOffset}分後に通知`, `Reminds you in ${due.effectiveOffset} min`)}</small>
      </output>
      <div className="nx-tsk-acts">
        <button type="button" className="nx-btn nx-btn--primary" onClick={() => onConfirm(due.targetClock)}><AlarmClock size={16} aria-hidden="true" />{t('确认挂起并提醒', '後回しにして通知', 'Defer and remind me')}<span className="nx-mono">{t(`${count} 件`, `${count} 種`, `(${count})`)}</span></button>
        {booth.deferredUntil ? <button type="button" className="nx-btn nx-btn--ghost" onClick={onCancel}>{t('取消滞后', '後回しを解除', 'Cancel deferral')}</button> : null}
      </div>
    </section>
  );
}

function ItemRow({ t, item, open, flash, onAct, onSplit, onToggle }: {
  t: Translate; item: NextgenFieldItem; open: boolean; flash: boolean;
  onAct: (act: QuickAct) => void; onSplit: (clientId: string, fulfilled: number) => void; onToggle: () => void;
}) {
  const [got, want] = copiesOf(item);
  const { limitPerPerson: limit } = item;
  return (
    <li className="nx-fld-item" data-state={item.state}>
      <p className="nx-fld-name">
        <span lang="ja">{item.name}</span>
        <small><span lang="ja">{item.variant}</span> · {formatJpy(item.unitPriceJpy)} {limit === null ? null : <span className="nx-badge" data-tone={want > limit ? 'warn' : undefined}>{t(`每人限 ${limit}`, `1人 ${limit} 点まで`, `Limit ${limit} each`)}</span>}</small>
      </p>
      <span className="nx-fld-qty"><b key={got} data-flash={flash ? '' : undefined}>{got}</b>/{want}</span>
      <div className="nx-fld-acts" role="group" aria-label={item.name}>
        {QUICK_ACTS.map(([act, Icon, label]) => (
          <button key={act} type="button" className="nx-fld-act" data-act={act} aria-pressed={item.state === act} disabled={act === 'partial' && want < 2} onClick={() => onAct(act)}><Icon size={14} strokeWidth={2.6} aria-hidden="true" />{t(...label)}</button>
        ))}
        <button type="button" className="nx-fld-act" data-act="more" aria-expanded={open} aria-controls={`nx-split-${item.id}`} onClick={onToggle}>{t('拆分', '内訳', 'Split')}<ChevronDown size={14} aria-hidden="true" style={open ? { transform: 'rotate(180deg)' } : undefined} /></button>
      </div>
      <div className="nx-fld-splits" id={`nx-split-${item.id}`} data-open={open}>
        <div>
          {item.splits.map(({ clientId, requested, fulfilled }) => {
            const client = NEXTGEN_CLIENTS.find(entry => entry.id === clientId);
            return client ? (
              <div key={clientId} className="nx-fld-split" data-runner-tone={client.tone} role="group" aria-label={client.name}>
                <i className="nx-tsk-face" lang="ja" aria-hidden="true">{client.name.charAt(0)}</i><span lang="ja">{client.name}</span>
                <span className="nx-fld-step">
                  <button type="button" className="nx-btn nx-btn--icon" aria-disabled={fulfilled === 0} aria-label={t(`${client.name} 减一份`, `${client.name} を1点減らす`, `One less for ${client.name}`)} onClick={() => { if (fulfilled > 0) onSplit(clientId, fulfilled - 1); }}><Minus size={16} aria-hidden="true" /></button>
                  <output>{fulfilled}/{requested}</output>
                  <button type="button" className="nx-btn nx-btn--icon" aria-disabled={fulfilled === requested} aria-label={t(`${client.name} 加一份`, `${client.name} を1点増やす`, `One more for ${client.name}`)} onClick={() => { if (fulfilled < requested) onSplit(clientId, fulfilled + 1); }}><Plus size={16} aria-hidden="true" /></button>
                </span>
              </div>
            ) : null;
          })}
        </div>
      </div>
    </li>
  );
}

export function LiveFieldStudio({ booths, focusedBooth, onBoothsChange, onOpenStudio, onToast }: LiveFieldStudioProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [boothId, setBoothId] = useState(() => (focusedBooth ? booths.find(item => item.boothCode === focusedBooth.code)?.id : undefined) ?? booths[0]?.id ?? '');
  const [detent, setDetent] = useState<Detent>('mid');
  const [showMates, setShowMates] = useState(true);
  /** Items that matched when the filter was tapped. A row just marked stays put, so the next tap cannot land on the wrong item. */
  const [filter, setFilter] = useState<{ id: string; ids: readonly string[] } | null>(null);
  const [openIds, setOpenIds] = useState<readonly string[]>([]);
  const [deferOpen, setDeferOpen] = useState(false);
  const [touched, setTouched] = useState<string | null>(null);
  const [undo, setUndo] = useState<NextgenFieldBooth | null>(null); // the booth before "buy the rest", until the next edit
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const boothsRef = useRef(booths);
  boothsRef.current = booths;
  useEffect(() => {
    const match = focusedBooth ? boothsRef.current.find(item => item.boothCode === focusedBooth.code) : undefined;
    if (match) { setBoothId(match.id); setFilter(null); setOpenIds([]); setDeferOpen(false); setUndo(null); setTouched(null); }
  }, [focusedBooth?.seq]);

  const route = [...booths].sort((a, b) => a.routeOrder - b.routeOrder);
  const booth = booths.find(item => item.id === boothId) ?? route[0];
  if (!booth) return <p className="nx-empty">{t('今天还没有要跑的摊位。', '本日の巡回ブースはまだありません。', 'No booths on today’s route yet.')}</p>;

  const { boothCode: code, items } = booth;
  const stats = computeBoothFieldStats(booth);
  const left = stats.totalItems - stats.resolvedItems;
  const countOf = (states: readonly BoothItemState[]) => items.filter(item => states.includes(item.state)).length;
  const shown = filter ? items.filter(item => filter.ids.includes(item.id)) : items;
  const priority = PRIORITY_STYLES.find(item => item.tier === booth.priority);
  const waiting = route.filter(item => item.id !== booth.id && markerState(item) !== 'done');
  const next = waiting.find(item => markerState(item) === 'open') ?? waiting[0];
  const ticks: ReadonlyArray<readonly [part: string, value: number]> = [['done', countOf(['bought'])], ['shortage', countOf(['partial', 'soldout'])], ['deferred', countOf(['deferred'])]];

  /** Writes one booth back. A reminder lasts only while something in the booth is still deferred. */
  const save = (edited: NextgenFieldBooth) => {
    const deferredUntil = edited.items.some(item => item.state === 'deferred') ? edited.deferredUntil : null;
    onBoothsChange(booths.map(item => (item.id === edited.id ? { ...edited, deferredUntil } : item)));
  };
  const editItem = (id: string, change: (item: NextgenFieldItem) => NextgenFieldItem) => {
    setTouched(id); setUndo(null);
    save({ ...booth, items: items.map(item => (item.id === id ? change(item) : item)) });
  };
  /** Partial always opens the explicit per-client split editor without inventing an automatic allocation. */
  const act = (item: NextgenFieldItem, action: QuickAct) => {
    if (action === 'partial') { setOpenIds(prev => (prev.includes(item.id) ? prev : [...prev, item.id])); onToast(t('请在展开的拆分行中手动选择每位客户的实买份数', '開いた内訳行で依頼主ごとの購入数を指定してください', 'Enter each client’s actual quantity in the split row below')); return; }
    editItem(item.id, current => applyFieldItemAction(current, item.state === action ? 'pending' : action));
  };
  const buyRest = () => {
    save({ ...booth, items: items.map(item => (isUnresolved(item) ? applyFieldItemAction(item, 'bought') : item)) });
    setUndo(booth); setDeferOpen(false);
    onToast(t(`${code} 剩下 ${left} 件已全部买齐`, `${code} の残り ${left} 種を購入済みにしました`, `${code}: remaining ${left} marked bought`));
  };
  const toggleDefer = () => {
    if (!deferOpen) { body.current?.scrollTo({ top: 0 }); if (sheetCoversMap()) setDetent('full'); }
    setDeferOpen(!deferOpen);
  };
  /** Confirms with a clock, or cancels with null and puts the deferred items back on the to-do list. */
  const defer = (clock: string | null) => {
    const [from, to] = clock ? (['pending', 'deferred'] as const) : (['deferred', 'pending'] as const);
    save({ ...booth, deferredUntil: clock, items: items.map(item => (item.state === from ? applyFieldItemAction(item, to) : item)) });
    setUndo(null); setDeferOpen(false);
    if (clock && sheetCoversMap()) setDetent('mid'); // back to the map, where the next leg is now lit
    onToast(clock ? t(`${code} 已挂起，${clock} 提醒返摊`, `${code} を後回しにしました。${clock} に通知します`, `${code} deferred. Reminder at ${clock}`) : t(`${code} 已取消滞后`, `${code} の後回しを解除しました`, `${code} is back on the list`));
  };
  const select = (id: string) => {
    setBoothId(id); setFilter(null); setOpenIds([]); setDeferOpen(false); setUndo(null); setTouched(null);
    setDetent(prev => (prev === 'peek' ? 'mid' : prev));
  };
  const pickFilter = ({ id, states }: ItemFilter) => {
    setFilter(id === 'all' ? null : { id, ids: items.filter(item => states.includes(item.state)).map(item => item.id) });
    body.current?.scrollTo({ top: 0 });
  };

  return (
    <div ref={root} className="nx-fld" data-detent={detent}>
      <div className="nx-fld-stage">
        <div className="nx-fld-booths" role="group" aria-label={t('快速切换路线摊位', 'ルート上のブース切替', 'Switch route booth')}>
          {route.map(item => {
            const state = markerState(item);
            return <button key={item.id} type="button" className="nx-tsk-pill" data-state={state} aria-pressed={item.id === booth.id} onClick={() => select(item.id)} lang="ja">{item.routeOrder}. {item.boothCode}</button>;
          })}
        </div>
        <div className="nx-fld-canvas" style={{ '--cx': booth.mapX, '--cy': booth.mapY } as CSSProperties}>
          <FloorPlan t={t} parts={legParts(route, booth.id, next?.id)} />
          {showMates ? <MateLayer /> : null}
          {route.map(item => {
            const state = markerState(item);
            return (
              <button key={item.id} type="button" className="nx-fld-marker" data-state={state} aria-pressed={item.id === booth.id} style={{ '--x': item.mapX, '--y': item.mapY } as CSSProperties} aria-label={`${item.boothCode} ${item.circleName}, ${t(...MARKER_TEXT[state])}`} onClick={() => select(item.id)}>
                <b aria-hidden="true">{state === 'done' ? <Check size={15} strokeWidth={3} /> : state === 'deferred' ? <AlarmClock size={15} strokeWidth={2.6} /> : item.routeOrder}</b><span lang="ja">{item.boothCode}{state === 'deferred' ? ` ${item.deferredUntil}` : ''}</span>
              </button>
            );
          })}
        </div>
        <div className="nx-fld-tools">
          <div className="nx-seg" role="group" aria-label={t('地图与清单的比例', '地図とリストの比率', 'Map and list balance')}>
            {DETENTS.map(([id, label]) => <button key={id} type="button" aria-pressed={detent === id} onClick={() => setDetent(id)}>{t(...label)}</button>)}
          </div>
          <button type="button" className="nx-tsk-pill" aria-pressed={showMates} onClick={() => setShowMates(!showMates)}><Users size={15} aria-hidden="true" />{t(`队友 ${RUNNERS.length}`, `仲間 ${RUNNERS.length}`, `Team ${RUNNERS.length}`)}</button>
        </div>
      </div>

      <section className="nx-fld-sheet" aria-labelledby="nx-fld-title">
        <SheetGrab t={t} detent={detent} root={root} onDetent={setDetent} />
        <div className="nx-fld-head">
          <h3 className="nx-fld-code" id="nx-fld-title">
            <span lang="ja">{code}</span><span className="nx-prio" data-variant={priority?.styleVariant ?? 'outline-tag'} title={priority ? t(priority.labelZh, priority.labelJa, priority.labelEn) : booth.priority}>{booth.priority}</span>
            <span className="nx-badge" data-tone={booth.queueMinutes >= 15 ? 'warn' : undefined}>{t('排队', '待機', 'Queue')} ~{booth.queueMinutes}m</span>
          </h3>
          <p className="nx-fld-circle nx-mono"><span lang="ja">{booth.circleName}</span> · {t(`${stats.fulfilledCopies}/${stats.requestedCopies} 份`, `${stats.fulfilledCopies}/${stats.requestedCopies} 点`, `${stats.fulfilledCopies}/${stats.requestedCopies} pcs`)} · {formatJpy(stats.subtotalJpy)}</p>
          <span className="nx-fld-progress" role="status" data-complete={left === 0}>{stats.resolvedItems}/{stats.totalItems} {t('项', '種', 'items')}</span>
          <span className="nx-ticks" role="img" aria-label={t(`${stats.totalItems} 件中已处理 ${stats.resolvedItems} 件`, `${stats.totalItems} 種中 ${stats.resolvedItems} 種を処理済み`, `${stats.resolvedItems} of ${stats.totalItems} items handled`)} style={{ '--n': Math.max(1, stats.totalItems) } as CSSProperties}>
            {ticks.map(([part, value]) => <i key={part} data-part={part} style={{ '--v': value } as CSSProperties} />)}
          </span>
          <div className="nx-fld-tasks">
            <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" aria-disabled={left === 0} onClick={left === 0 ? undefined : buyRest}>{left === 0 ? t('本摊已处理完', 'このブースは完了', 'Booth handled') : t('本摊未处理全买齐', '残りをすべて購入', 'Mark rest bought')}</button>
            {undo ? <button type="button" className="nx-btn nx-btn--sm" onClick={() => { save(undo); setUndo(null); }}><Undo2 size={15} aria-hidden="true" />{t('撤销', '元に戻す', 'Undo')}</button>
              : <button type="button" className="nx-btn nx-btn--sm" aria-expanded={deferOpen && left > 0} disabled={left === 0} onClick={toggleDefer}><AlarmClock size={15} aria-hidden="true" />{booth.deferredUntil ? t(`滞后 ${booth.deferredUntil}`, `後回し ${booth.deferredUntil}`, `Until ${booth.deferredUntil}`) : t('滞后提醒', '後回し通知', 'Defer')}</button>}
            <button type="button" className="nx-btn nx-btn--sm" onClick={() => onOpenStudio?.('settlement')}>{t('交接至对账结算', '精算へ引き継ぐ', 'To settlement')}<ArrowRight size={15} aria-hidden="true" /></button>
          </div>
        </div>
        <div key={booth.id} ref={body} className="nx-fld-body">
          {deferOpen && left > 0 ? <DeferPanel t={t} booth={booth} onConfirm={defer} onCancel={() => defer(null)} /> : null}
          {items.length >= DENSE_ITEMS ? (
            <div className="nx-fld-filter" role="group" aria-label={t('按状态筛选', '状態で絞り込み', 'Filter by status')}>
              {FILTERS.map(item => <button key={item.id} type="button" className="nx-tsk-pill" aria-pressed={item.id === (filter?.id ?? 'all')} onClick={() => pickFilter(item)}>{t(...item.label)} ({countOf(item.states)})</button>)}
            </div>
          ) : null}
          {shown.length > 0 ? (
            <ul>{shown.map(item => <ItemRow key={item.id} t={t} item={item} open={openIds.includes(item.id)} flash={touched === item.id} onAct={action => act(item, action)} onSplit={(clientId, qty) => editItem(item.id, current => allocate(current, clientId, qty))} onToggle={() => setOpenIds(prev => (prev.includes(item.id) ? prev.filter(id => id !== item.id) : [...prev, item.id]))} />)}</ul>
          ) : <p className="nx-empty">{t('这一类目前没有商品。', 'この状態の商品はありません。', 'Nothing in this group right now.')}</p>}
          {(left === 0 || Boolean(booth.deferredUntil)) && next ? <button type="button" className="nx-btn nx-btn--spark" onClick={() => select(next.id)}>{t(`去下一摊 ${next.boothCode}`, `次のブースへ ${next.boothCode}`, `Next booth ${next.boothCode}`)}<ArrowRight size={16} aria-hidden="true" /></button> : null}
        </div>
      </section>
    </div>
  );
}
