import './nextgen-lab.css';
import './nextgen-studios-b.css';
import './nextgen-studios-c.css';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { AlarmClock, ArrowRight, Check, Minus, Plus, StickyNote, Undo2, Users } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { PriorityMark, type Phrase, type Translate } from './TaskHubInspector.tsx';
import { createInitialRunners } from './nextgen-fixtures.ts';
import { formatJpy, tr } from './nextgen-i18n.ts';
import { NEXTGEN_RELATIVE_PRESETS, applyFieldItemAction, computeBoothFieldStats, computeNextgenRelativeClock, cycleFieldItemOutcome, setFieldItemBoughtQty } from './nextgen-model.ts';
import type { BoothItemState, DeferralInputMode, NextgenFieldBooth, NextgenFieldItem, NextgenStudioId, ThreeStateOutcome } from './nextgen-types.ts';

export interface LiveFieldStudioProps {
  booths: NextgenFieldBooth[];
  focusedBooth?: { code: string; seq: number } | null;
  onBoothsChange: (next: NextgenFieldBooth[]) => void;
  onOpenStudio?: (studio: NextgenStudioId, boothCode?: string) => void;
  onToast: (msg: string) => void;
}

type Detent = 'peek' | 'mid' | 'full';
type MarkerState = 'open' | 'done' | 'deferred';
type LegPart = 'walked' | 'next' | 'ahead';
type Items = readonly NextgenFieldItem[];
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

const DETENTS: ReadonlyArray<readonly [Detent, Phrase]> = [['peek', ['地图', '地図', 'Map']], ['mid', ['平衡', '半々', 'Both']], ['full', ['全单', '全件', 'List']]];
const NEXT_DETENT: Record<Detent, Detent> = { mid: 'full', full: 'peek', peek: 'mid' };
/** `glyph` is stamped on the seal, `word` is how it is read out and written in messages. */
const STATES: Record<BoothItemState, { glyph: Phrase; word: Phrase }> = {
  bought: { glyph: ['全', '全', 'All'], word: ['买全', '購入済み', 'bought'] },
  partial: { glyph: ['少', '少', 'Part'], word: ['少货', '一部購入', 'partly bought'] },
  soldout: { glyph: ['无', '無', 'Out'], word: ['无货', '完売', 'sold out'] },
  pending: { glyph: ['待', '待', '—'], word: ['待处理', '未処理', 'to do'] },
  deferred: { glyph: ['延', '後', 'Def'], word: ['滞后', '後回し', 'deferred'] },
};
const CONFIRM: Record<ThreeStateOutcome, Phrase> = { bought: ['确认全买', '購入で確定', 'Confirm all'], partial: ['确认少买', '一部で確定', 'Confirm part'], soldout: ['确认无货', '完売で確定', 'Confirm out'] };
const FILTERS: readonly ItemFilter[] = [
  { id: 'all', label: ['全部', 'すべて', 'All'], states: ['pending', 'bought', 'partial', 'soldout', 'deferred'] },
  { id: 'todo', label: ['待处理', '未処理', 'To do'], states: ['pending'] },
  { id: 'short', label: ['少·无货', '一部・完売', 'Short'], states: ['partial', 'soldout'] },
  { id: 'deferred', label: ['滞后', '後回し', 'Deferred'], states: ['deferred'] },
];
const MARKER_TEXT: Record<MarkerState, Phrase> = { open: ['进行中', '巡回中', 'open'], done: ['已处理完', '処理完了', 'done'], deferred: ['已滞后', '後回し中', 'deferred'] };

/** Venue plan, 400 x 300. Table rows are [x, y, width, height, step, count]; leg n leads to the booth with routeOrder n + 1. */
const HALLS = [['東1-3', 'M16 14H384V104H206V184H16Z', 214, 97], ['東4-6', 'M214 112H384V184H214Z', 336, 125], ['西1-2', 'M16 206H384V290H16Z', 336, 223]] as const;
const TABLES = [[24, 19, 18, 8, 22, 16], [36, 36, 12, 30, 28, 12], [40, 87, 24, 9, 30, 5], [36, 128, 12, 46, 28, 6], [226, 134, 12, 40, 26, 5], [36, 230, 12, 38, 28, 12], [24, 277, 18, 8, 22, 16]]
  .map(([x, y, w, h, step, count]) => Array.from({ length: count }, (_, i) => `M${x + i * step} ${y}h${w}v${h}h${-w}z`).join(''));
const LEGS = ['M24 196V108H112', 'M112 108H198V78H296', 'M296 78H372V196H192V216'];

/** Someone standing at a booth is drawn in the aisle beside it, so halo and marker never cover each other. Mina is walking. */
const MATE_STOPS: Partial<Record<string, Stops>> = { 'r-akira': [[0, 15]], 'r-kana': [[0, -14]], 'r-ren': [[0, 14]], 'r-mina': [[0, 0], [11, -0.5], [-8, 0]] };
const [PING_SEC, BEAT_SEC] = [24, 3];

const isUnresolved = ({ state }: NextgenFieldItem) => state === 'pending' || state === 'deferred';
const buyOpen = (items: Items) => items.map(item => (isUnresolved(item) ? applyFieldItemAction(item, 'bought') : item));
const markerState = (booth: NextgenFieldBooth): MarkerState => (!booth.items.some(isUnresolved) ? 'done' : booth.deferredUntil ? 'deferred' : 'open');
/** Below 980px the sheet covers the map; above it they sit side by side. */
const sheetCoversMap = () => !window.matchMedia('(min-width: 980px)').matches;

/** What the whole booth amounts to. It stays open until every item has an answer. */
function boothOutcome(items: Items): BoothItemState {
  const open = items.filter(isUnresolved);
  if (open.length > 0) return open.every(({ state }) => state === 'deferred') ? 'deferred' : 'pending';
  const first = items[0]?.state ?? 'pending';
  return items.every(({ state }) => state === first) ? first : 'partial';
}

/** The item cycle (全, 无, 少) for a whole booth. 少 brings back what the runner had recorded item by item and takes the untouched
    rest as bought. With no shortage on record, items of two or more start one copy short, ready for the steppers. */
function cycleBoothItems(items: Items, record: Items): NextgenFieldItem[] {
  const outcome = boothOutcome(items);
  if (outcome !== 'soldout') return items.map(item => applyFieldItemAction(item, outcome === 'bought' ? 'soldout' : 'bought'));
  const kept = buyOpen(record);
  return boothOutcome(kept) === 'partial' ? kept : items.map(item => applyFieldItemAction(item, item.requestedQty > 1 ? 'partial' : 'bought'));
}

function FloorPlan({ t, parts }: { t: Translate; parts: readonly LegPart[] }) {
  return <svg className="nx-fld-map" viewBox="0 0 400 300" lang="ja" role="img" aria-label={t('会场示意图与今日路线', '会場イメージと本日のルート', 'Venue sketch with today’s route')}>
    {HALLS.map(([code, outline]) => <path key={code} className="nx-fld-hall" d={outline} strokeLinejoin="round" />)}
    {TABLES.map(row => <path key={row} className="nx-fld-block" d={row} />)}
    {HALLS.map(([code, , x, y]) => <text key={code} className="nx-fld-label" x={x} y={y}>{code}</text>)}
    <text className="nx-fld-label" x={32} y={199}>入口</text>
    {LEGS.slice(0, parts.length).map((leg, i) => <path key={leg} className="nx-fld-leg" data-part={parts[i] === 'next' ? 'route' : parts[i]} d={leg} />)}
    {parts.includes('next') ? <path className="nx-fld-leg" data-part="next" d={LEGS[parts.indexOf('next')]} /> : null}
  </svg>;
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
    const stops = MATE_STOPS[id] ?? [[0, 0]];
    const [dx, dy] = stops[Math.floor(elapsed / PING_SEC) % stops.length];
    return <div key={id} className="nx-fld-mate" data-runner-tone={tone} style={{ '--x': mapX + dx, '--y': mapY + dy } as CSSProperties}>
      <span className="nx-halo" aria-hidden="true" style={{ '--nx-fresh': Math.max(0.06, 1 - (elapsed % PING_SEC) / PING_SEC) } as CSSProperties}>{initial}</span><small lang="ja">{name}</small>
    </div>;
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
  return <button type="button" className="nx-fld-grab" aria-label={t('切换清单高度，可点按或上下拖动', 'リストの高さを切替（タップまたは上下にドラッグ）', 'Change the list height. Tap or drag')}
    onPointerDown={start} onPointerMove={move} onPointerUp={event => end(event, true)} onPointerCancel={event => end(event, false)}
    onClick={event => { if (swallowClick.current && event.detail > 0) swallowClick.current = false; else onDetent(NEXT_DETENT[detent]); }} />;
}

function ChipRow({ label, value, options, onPick }: { label: string; value: number; options: ReadonlyArray<readonly [value: number, text: string, disabled?: boolean]>; onPick: (value: number) => void }) {
  const row = useRef<HTMLDivElement>(null);
  // Bring the chosen chip into view once. Later taps leave the row where the thumb is.
  useEffect(() => {
    const chip = row.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row.current && chip) row.current.scrollLeft = chip.offsetLeft - row.current.offsetLeft - (row.current.clientWidth - chip.offsetWidth) / 2;
  }, []);
  return <div ref={row} className="nx-fld-chips" role="group" aria-label={label}>
    {options.map(([id, text, disabled = false]) => <button key={id} type="button" className="nx-fld-chip" aria-pressed={id === value} disabled={disabled} onClick={() => onPick(id)}>{text}</button>)}
  </div>;
}

function DeferPanel({ t, booth, onConfirm, onCancel }: { t: Translate; booth: NextgenFieldBooth; onConfirm: (clock: string) => void; onCancel: () => void }) {
  const [mode, setMode] = useState<DeferralInputMode>('relative');
  /** Minutes from now. Both modes edit this one value, so switching keeps the chosen time. */
  const [offset, setOffset] = useState(() => (booth.deferredUntil ? clamp(minutesOf(booth.deferredUntil) - NOW_MIN, 5, MAX_OFFSET) : 20));
  const due = computeNextgenRelativeClock({ nowClock: NOW_CLOCK, offsetMinutes: offset });
  const [hour, minute] = [Math.floor((NOW_MIN + offset) / 60), (NOW_MIN + offset) % 60];
  const set = (next: number) => setOffset(clamp(next, 5, MAX_OFFSET));
  const count = booth.items.filter(isUnresolved).length;
  return <section className="nx-fld-defer nx-enter" aria-label={t('滞后提醒', '後回し通知', 'Defer this booth')}>
    <div className="nx-seg" role="group" aria-label={t('时间输入方式', '時刻の入力方法', 'How to set the time')}>
      <button type="button" aria-pressed={mode === 'relative'} onClick={() => setMode('relative')}>{t('相对时间（默认）', '相対時間（標準）', 'From now (default)')}</button>
      <button type="button" aria-pressed={mode === 'absolute'} onClick={() => setMode('absolute')}>{t('绝对时间', '時刻指定', 'Clock time')}</button>
    </div>
    {mode === 'relative' ? <>
      <ChipRow key="offset" label={t('多久以后', '何分後', 'How long from now')} value={offset} onPick={set} options={NEXTGEN_RELATIVE_PRESETS.map(m => [m, m < 60 ? `+${m}m` : `+${m / 60}h`] as const)} />
      <div className="nx-fld-step" role="group" aria-label={t('微调', '微調整', 'Fine-tune')}>
        <button type="button" className="nx-btn nx-btn--icon" aria-disabled={offset <= 5} aria-label={t('提前 5 分钟', '5分早める', '5 minutes earlier')} onClick={() => set(offset - 5)}>−5m</button>
        <output>{t(`${offset} 分钟`, `${offset}分`, `${offset} min`)}</output>
        <button type="button" className="nx-btn nx-btn--icon" aria-disabled={offset >= MAX_OFFSET} aria-label={t('推后 5 分钟', '5分遅らせる', '5 minutes later')} onClick={() => set(offset + 5)}>+5m</button>
      </div>
    </> : <>
      <ChipRow key="hour" label={t('小时', '時', 'Hour')} value={hour} onPick={next => set(next * 60 + minute - NOW_MIN)} options={HOURS.map(h => [h, t(`${h} 时`, `${h}時`, `${h}h`)] as const)} />
      <ChipRow key="minute" label={t('分钟', '分', 'Minute')} value={minute} onPick={next => set(hour * 60 + next - NOW_MIN)} options={MINUTES.map(m => [m, `:${String(m).padStart(2, '0')}`, hour * 60 + m <= NOW_MIN] as const)} />
    </>}
    <output className="nx-fld-due">
      <b key={due.targetClock} data-flash="">→ {due.targetClock} JST</b>
      <small>{due.clamped ? t('超过 16:30 离场时间，按 16:30 提醒', '16:30 の撤収を過ぎるため 16:30 に通知', 'Past the 16:30 close, so it is set to 16:30') : t(`${due.effectiveOffset} 分钟后提醒`, `${due.effectiveOffset}分後に通知`, `Reminds you in ${due.effectiveOffset} min`)}</small>
    </output>
    <div className="nx-tsk-acts">
      <button type="button" className="nx-btn nx-btn--primary" onClick={() => onConfirm(due.targetClock)}><AlarmClock size={16} aria-hidden="true" />{t('确认挂起并提醒', '後回しにして通知', 'Defer and remind me')}<span className="nx-mono">{t(`${count} 件`, `${count} 種`, `(${count})`)}</span></button>
      {booth.deferredUntil ? <button type="button" className="nx-btn nx-btn--ghost" onClick={onCancel}>{t('取消滞后', '後回しを解除', 'Cancel deferral')}</button> : null}
    </div>
  </section>;
}

/** One tap stamps the next outcome. The glyph is keyed, so the ink lands again on every change. */
function Seal({ t, name, outcome, next, size, onTap }: { t: Translate; name: string; outcome: BoothItemState; next: BoothItemState; size?: 'booth'; onTap: () => void }) {
  const [now, then] = [t(...STATES[outcome].word), t(...STATES[next].word)];
  return <button type="button" className="nx-fld-seal" data-outcome={outcome} data-size={size} onClick={onTap}
    aria-label={t(`${name}，当前${now}，点按改为${then}`, `${name}、現在は${now}。タップで${then}に変更`, `${name}: ${now}. Tap to change to ${then}`)}><b key={outcome} aria-hidden="true">{t(...STATES[outcome].glyph)}</b></button>;
}

/** The floor records what was bought and nothing else. Who gets which copy is settled later, in Studio 6. */
function ItemRow({ t, item, flash, onChange }: { t: Translate; item: NextgenFieldItem; flash: boolean; onChange: (next: NextgenFieldItem) => void }) {
  const { name, variant, unitPriceJpy, limitPerPerson: limit, requestedQty: want, boughtQty: got, splits } = item;
  const cycled = cycleFieldItemOutcome(item);
  return <li className="nx-fld-item" data-state={item.state}>
    <p className="nx-fld-name">
      <span><span lang="ja">{name}</span>{limit !== null && want > limit ? <> <span className="nx-badge" data-tone="warn">{t(`每人限 ${limit}`, `1人 ${limit} 点まで`, `Limit ${limit} each`)}</span></> : null}{splits.length > 1 ? <> <span className="nx-badge">{t(`${splits.length} 客合购`, `${splits.length}名分`, `${splits.length} clients`)}</span></> : null}</span>
      <small><span lang="ja">{variant}</span> · {formatJpy(unitPriceJpy)}</small>
    </p>
    <div className="nx-fld-item-qty" role="group" aria-label={t(`${name} 实买份数`, `${name} の購入数`, `Copies bought, ${name}`)}>
      <button type="button" aria-disabled={got === 0} aria-label={t('减一份', '1点減らす', 'One less')} onClick={() => { if (got > 0) onChange(setFieldItemBoughtQty(item, got - 1)); }}><Minus size={16} aria-hidden="true" /></button>
      <output><b key={got} data-flash={flash ? '' : undefined}>{got}</b><small>/ {want}</small></output>
      <button type="button" aria-disabled={got === want} aria-label={t('加一份', '1点増やす', 'One more')} onClick={() => { if (got < want) onChange(setFieldItemBoughtQty(item, got + 1)); }}><Plus size={16} aria-hidden="true" /></button>
    </div>
    <Seal t={t} name={name} outcome={item.state} next={cycled.state} onTap={() => onChange(cycled)} />
  </li>;
}

/** Seal, amount paid, note and confirm, always under the thumb. Once confirmed, the same button leads on to the next booth. */
function BoothDock({ t, booth, left, cycled, confirmed, leaveLabel, onCycle, onNote, onUndo, onConfirm, onLeave }: {
  t: Translate; booth: NextgenFieldBooth; left: number; cycled: BoothItemState; confirmed: boolean; leaveLabel: string;
  onCycle: () => void; onNote: (note: string) => void; onUndo: (() => void) | null; onConfirm: () => void; onLeave: () => void;
}) {
  const [memoOpen, setMemoOpen] = useState(false);
  const noteButton = useRef<HTMLButtonElement>(null);
  const outcome = boothOutcome(booth.items);
  const target: ThreeStateOutcome = outcome === 'partial' || outcome === 'soldout' ? outcome : 'bought';
  const [undoLabel, noteLabel] = [t('撤销', '元に戻す', 'Undo'), t('摊位备注', 'ブースのメモ', 'Booth note')];
  return <div className="nx-fld-dock" role="group" aria-label={t('整摊确认', 'ブース全体の確定', 'Confirm the booth')}>
    {memoOpen ? <input className="nx-input nx-fld-dock-memo" autoFocus enterKeyHint="done" maxLength={120} value={booth.fieldNote} aria-label={noteLabel} placeholder={t('少货或无货的原因', '一部購入・完売の理由', 'Why it was short or sold out')} onChange={event => onNote(event.target.value)}
      onKeyDown={event => { if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return; setMemoOpen(false); noteButton.current?.focus(); }} /> : null}
    <Seal t={t} name={booth.boothCode} outcome={outcome} next={cycled} size="booth" onTap={onCycle} />
    <p className="nx-fld-dock-sum"><small>{t('整摊实付', '支払額', 'Paid')}</small><b>{formatJpy(computeBoothFieldStats(booth).subtotalJpy)}</b></p>
    {onUndo ? <button type="button" className="nx-btn nx-btn--icon nx-btn--ghost" data-undo="" aria-label={undoLabel} title={undoLabel} onClick={onUndo}><Undo2 size={18} aria-hidden="true" /></button> : null}
    <button ref={noteButton} type="button" className="nx-fld-dock-note" data-filled={booth.fieldNote.trim() !== ''} aria-expanded={memoOpen} aria-label={noteLabel} title={booth.fieldNote || noteLabel} onClick={() => setMemoOpen(!memoOpen)}><StickyNote size={18} aria-hidden="true" /></button>
    {confirmed ? <button type="button" className="nx-btn nx-btn--spark" onClick={onLeave}>{leaveLabel}<ArrowRight size={16} aria-hidden="true" /></button>
      : <button type="button" className="nx-fld-dock-cta" data-outcome={target} onClick={onConfirm}>{t(...CONFIRM[target])}{left > 0 ? <small>{t(`剩 ${left} 项`, `残り ${left} 種`, `${left} left`)}</small> : null}</button>}
  </div>;
}

export function LiveFieldStudio({ booths, focusedBooth, onBoothsChange, onOpenStudio, onToast }: LiveFieldStudioProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [boothId, setBoothId] = useState(() => (focusedBooth ? booths.find(item => item.boothCode === focusedBooth.code)?.id : undefined) ?? booths[0]?.id ?? '');
  const [detent, setDetent] = useState<Detent>('mid');
  const [showMates, setShowMates] = useState(true);
  /** Items that matched when the filter was tapped. A row just marked stays put, so the next tap cannot land on the wrong item. */
  const [filter, setFilter] = useState<{ id: string; ids: readonly string[] } | null>(null);
  const [deferOpen, setDeferOpen] = useState(false);
  const [touched, setTouched] = useState<string | null>(null);
  const [undo, setUndo] = useState<NextgenFieldBooth | null>(null); // the booth before a whole-booth action, until the next item edit
  const [confirmedIds, setConfirmedIds] = useState<readonly string[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const land = (id: string) => { setBoothId(id); setFilter(null); setDeferOpen(false); setUndo(null); setTouched(null); };
  // Runs once per incoming focus (seq), so recording a purchase never pulls the sheet back to that booth.
  useEffect(() => {
    const match = focusedBooth ? booths.find(item => item.boothCode === focusedBooth.code) : undefined;
    if (match) land(match.id);
  }, [focusedBooth?.seq]);

  const route = [...booths].sort((a, b) => a.routeOrder - b.routeOrder);
  const booth = booths.find(item => item.id === boothId) ?? route[0];
  if (!booth) return <p className="nx-empty">{t('今天还没有要跑的摊位。', '本日の巡回ブースはまだありません。', 'No booths on today’s route yet.')}</p>;

  const { boothCode: code, items } = booth;
  const stats = computeBoothFieldStats(booth);
  const left = stats.totalItems - stats.resolvedItems;
  const countOf = (states: readonly BoothItemState[]) => items.filter(item => states.includes(item.state)).length;
  const shown = filter ? items.filter(item => filter.ids.includes(item.id)) : items;
  const waiting = route.filter(item => item.id !== booth.id && markerState(item) !== 'done');
  const next = waiting.find(item => markerState(item) === 'open') ?? waiting[0];
  /** The leg into the next unfinished booth is lit; everything up to the active booth is walked. */
  const parts = route.map((item, i): LegPart => (item === next ? 'next' : i <= route.indexOf(booth) ? 'walked' : 'ahead'));
  const cycledItems = cycleBoothItems(items, (undo ?? booth).items);
  const ticks: ReadonlyArray<readonly [part: string, value: number]> = [['done', countOf(['bought'])], ['shortage', countOf(['partial', 'soldout'])], ['deferred', countOf(['deferred'])]];

  const write = (edited: NextgenFieldBooth) => onBoothsChange(booths.map(item => (item.id === edited.id ? edited : item)));
  /** Records purchases. A reminder lasts only while something is still deferred, and any later edit asks for a new confirmation. */
  const save = (edited: NextgenFieldBooth, confirmed = false) => {
    write({ ...edited, deferredUntil: edited.items.some(item => item.state === 'deferred') ? edited.deferredUntil : null });
    const others = confirmedIds.filter(id => id !== edited.id);
    setConfirmedIds(confirmed ? [...others, edited.id] : others);
  };
  const editItem = (changed: NextgenFieldItem) => {
    setTouched(changed.id); setUndo(null);
    save({ ...booth, items: items.map(item => (item.id === changed.id ? changed : item)) });
  };
  const cycleBooth = () => {
    setUndo(undo ?? booth); setTouched(null); setDeferOpen(false);
    save({ ...booth, items: cycledItems });
    if (boothOutcome(cycledItems) === 'partial') onToast(t(`${code} 记为少货，用 − / + 改成实际买到的份数`, `${code} を一部購入にしました。− / + で実際の購入数に直してください`, `${code} set to partly bought. Use − / + to enter what you actually got`));
  };
  /** Confirms what the seal shows. Items nobody has touched yet are recorded as bought first. */
  const confirmBooth = () => {
    const settled = { ...booth, items: buyOpen(items) };
    if (left > 0) setUndo(booth);
    setTouched(null); setDeferOpen(false); save(settled, true);
    const [word, paid] = [t(...STATES[boothOutcome(settled.items)].word), formatJpy(computeBoothFieldStats(settled).subtotalJpy)];
    onToast(t(`${code} 已确认${word}，实付 ${paid}`, `${code} を「${word}」で確定しました。支払額 ${paid}`, `${code} confirmed: ${word}, ${paid} paid`));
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
  const select = (id: string) => { land(id); setDetent(prev => (prev === 'peek' ? 'mid' : prev)); };
  const pickFilter = ({ id, states }: ItemFilter) => {
    setFilter(id === 'all' ? null : { id, ids: items.filter(item => states.includes(item.state)).map(item => item.id) });
    body.current?.scrollTo({ top: 0 });
  };

  return <div ref={root} className="nx-fld" data-detent={detent}>
    <div className="nx-fld-stage">
      <div className="nx-fld-booths" role="group" aria-label={t('快速切换路线摊位', 'ルート上のブース切替', 'Switch route booth')}>
        {route.map(item => <button key={item.id} type="button" className="nx-tsk-pill" data-state={markerState(item)} aria-pressed={item.id === booth.id} onClick={() => select(item.id)} lang="ja">{item.routeOrder}. {item.boothCode}</button>)}
      </div>
      <div className="nx-fld-canvas" style={{ '--cx': booth.mapX, '--cy': booth.mapY } as CSSProperties}>
        <FloorPlan t={t} parts={parts} />
        {showMates ? <MateLayer /> : null}
        {route.map(item => {
          const state = markerState(item);
          return <button key={item.id} type="button" className="nx-fld-marker" data-state={state} aria-pressed={item.id === booth.id} style={{ '--x': item.mapX, '--y': item.mapY } as CSSProperties} aria-label={`${item.boothCode} ${item.circleName}, ${t(...MARKER_TEXT[state])}`} onClick={() => select(item.id)}>
            <b aria-hidden="true">{state === 'done' ? <Check size={15} strokeWidth={3} /> : state === 'deferred' ? <AlarmClock size={15} strokeWidth={2.6} /> : item.routeOrder}</b><span lang="ja">{item.boothCode}{state === 'deferred' ? ` ${item.deferredUntil}` : ''}</span>
          </button>;
        })}
      </div>
      <div className="nx-fld-tools">
        <div className="nx-seg" role="group" aria-label={t('地图与清单的比例', '地図とリストの比率', 'Map and list balance')}>{DETENTS.map(([id, label]) => <button key={id} type="button" aria-pressed={detent === id} onClick={() => setDetent(id)}>{t(...label)}</button>)}</div>
        <button type="button" className="nx-tsk-pill" aria-pressed={showMates} onClick={() => setShowMates(!showMates)}><Users size={15} aria-hidden="true" />{t(`队友 ${RUNNERS.length}`, `仲間 ${RUNNERS.length}`, `Team ${RUNNERS.length}`)}</button>
      </div>
    </div>

    <section className="nx-fld-sheet" aria-labelledby="nx-fld-title">
      <SheetGrab t={t} detent={detent} root={root} onDetent={setDetent} />
      <div className="nx-fld-head">
        <h3 className="nx-fld-code" id="nx-fld-title">
          <span lang="ja">{code}</span><PriorityMark tier={booth.priority} />
          <span className="nx-badge" data-tone={booth.queueMinutes >= 15 ? 'warn' : undefined}>{t('排队', '待機', 'Queue')} ~{booth.queueMinutes}m</span>
        </h3>
        <p className="nx-fld-circle nx-mono"><span lang="ja">{booth.circleName}</span> · {t(`实买 ${stats.fulfilledCopies}/${stats.requestedCopies} 份`, `購入 ${stats.fulfilledCopies}/${stats.requestedCopies} 点`, `${stats.fulfilledCopies}/${stats.requestedCopies} pcs bought`)}</p>
        <span className="nx-fld-progress" role="status" data-complete={left === 0}>{stats.resolvedItems}/{stats.totalItems} {t('项', '種', 'items')}</span>
        <span className="nx-ticks" role="img" aria-label={t(`${stats.totalItems} 件中已处理 ${stats.resolvedItems} 件`, `${stats.totalItems} 種中 ${stats.resolvedItems} 種を処理済み`, `${stats.resolvedItems} of ${stats.totalItems} items handled`)} style={{ '--n': Math.max(1, stats.totalItems) } as CSSProperties}>{ticks.map(([part, value]) => <i key={part} data-part={part} style={{ '--v': value } as CSSProperties} />)}</span>
        <div className="nx-fld-tasks">
          <button type="button" className="nx-btn nx-btn--sm" aria-expanded={deferOpen && left > 0} disabled={left === 0} onClick={toggleDefer}><AlarmClock size={15} aria-hidden="true" />{booth.deferredUntil ? t(`滞后 ${booth.deferredUntil}`, `後回し ${booth.deferredUntil}`, `Until ${booth.deferredUntil}`) : t('滞后提醒', '後回し通知', 'Defer')}</button>
          <button type="button" className="nx-btn nx-btn--sm" onClick={() => onOpenStudio?.('settlement')}>{t('交接至对照长图', '精算・長画像へ引き継ぐ', 'Hand off to receipts')}<ArrowRight size={15} aria-hidden="true" /></button>
        </div>
      </div>
      <div key={booth.id} ref={body} className="nx-fld-body">
        {deferOpen && left > 0 ? <DeferPanel t={t} booth={booth} onConfirm={defer} onCancel={() => defer(null)} /> : null}
        {items.length >= DENSE_ITEMS ? <div className="nx-fld-filter" role="group" aria-label={t('按状态筛选', '状態で絞り込み', 'Filter by status')}>
          {FILTERS.map(item => <button key={item.id} type="button" className="nx-tsk-pill" aria-pressed={item.id === (filter?.id ?? 'all')} onClick={() => pickFilter(item)}>{t(...item.label)} ({countOf(item.states)})</button>)}
        </div> : null}
        {shown.length > 0 ? <ul>{shown.map(item => <ItemRow key={item.id} t={t} item={item} flash={touched === item.id} onChange={editItem} />)}</ul>
          : <p className="nx-empty">{t('这一类目前没有商品。', 'この状態の商品はありません。', 'Nothing in this group right now.')}</p>}
        {booth.deferredUntil && next ? <button type="button" className="nx-btn nx-btn--spark" onClick={() => select(next.id)}>{t(`去下一摊 ${next.boothCode}`, `次のブースへ ${next.boothCode}`, `Next booth ${next.boothCode}`)}<ArrowRight size={16} aria-hidden="true" /></button> : null}
      </div>
      <BoothDock key={`dock-${booth.id}`} t={t} booth={booth} left={left} cycled={boothOutcome(cycledItems)} confirmed={left === 0 && confirmedIds.includes(booth.id)}
        leaveLabel={next ? t('下一摊', '次へ', 'Next') : t('去对照', '精算へ', 'Settle')} onCycle={cycleBooth} onNote={fieldNote => write({ ...booth, fieldNote })}
        onUndo={undo ? () => { save({ ...undo, fieldNote: booth.fieldNote }); setUndo(null); } : null} onConfirm={confirmBooth} onLeave={() => { if (next) select(next.id); else onOpenStudio?.('settlement'); }} />
    </section>
  </div>;
}
