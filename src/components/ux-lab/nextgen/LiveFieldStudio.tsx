import './nextgen-lab.css';
import './nextgen-studios-b.css';
import './nextgen-studios-c.css';
import './nextgen-field.css';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { AlarmClock, ArrowRight, Camera, Check, ChevronUp, ExternalLink, Images, ListTodo, Map as MapIcon, MessageCircle, Minus, MoreHorizontal, Plus, ReceiptText, RotateCcw, Search, Undo2, Users, X, type LucideIcon } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { FieldBoothExtraSections, FieldDeferDisclosure, FieldTodoListView, FloorPlan, MateLayer, OUTCOMES, PicturePick, RUNNERS, boothState, clamp, hallCode, isUnresolved, referencePrice, usePictureUrls, type LegPart, type MarkerState, type Remark } from './LiveFieldSections.tsx';
import { PriorityMark, type Phrase, type Translate } from './TaskHubInspector.tsx';
import { formatJpy, tr } from './nextgen-i18n.ts';
import { NEXT_THREE_STATE, applyFieldItemAction, computeBoothFieldStats, deriveBoothThreeState, setFieldItemBoughtQty, setFieldItemUnitPrice } from './nextgen-model.ts';
import type { NextgenFieldBooth, NextgenFieldItem, NextgenStudioId, ThreeStateOutcome } from './nextgen-types.ts';

export interface LiveFieldStudioProps {
  booths: NextgenFieldBooth[];
  focusedBooth?: { code: string; seq: number } | null;
  onBoothsChange: (next: NextgenFieldBooth[]) => void;
  onOpenStudio?: (studio: NextgenStudioId, boothCode?: string) => void;
  onToast: (msg: string) => void;
}

type Detent = 'peek' | 'mid' | 'full';
type Items = readonly NextgenFieldItem[];
interface MenuAction { label: string; icon: LucideIcon; disabled?: boolean; run: () => void }
/** What this visit adds to a booth. Purchases themselves live in `booths`, which Studio 6 reads. */
interface BoothSession {
  origin?: NextgenFieldBooth; // the booth before the first edit
  preConfirm?: NextgenFieldBooth; // the booth just before it was confirmed
  draftItems?: Items; // local unconfirmed item edits; only published to `booths` on confirm/defer
  counts?: Items; // what the runner had counted before the 全 / 少 / 无 switch was used
  draft?: boolean; // edited and not confirmed yet
  paid?: string; // amount typed by hand ('' = reset to sum)
  photos?: readonly string[];
  remarks?: readonly Remark[];
}

const DETENTS: readonly Detent[] = ['peek', 'mid', 'full'];
const NEXT_DETENT: Record<Detent, Detent> = { mid: 'full', full: 'peek', peek: 'mid' };
const DETENT_TEXT: Record<Detent, Phrase> = { peek: ['低', '低', 'low'], mid: ['中', '中', 'middle'], full: ['高', '高', 'high'] };
const DENSE_ITEMS = 6; // from this many items on, the goods card gets its filter
const MARKER_TEXT: Record<MarkerState, Phrase> = { open: ['待处理', '未処理', 'to do'], done: ['已处理完', '処理完了', 'done'], deferred: ['已滞后', '後回し中', 'deferred'] };
const TABS: ReadonlyArray<readonly [id: 'map' | 'tasks' | 'settle' | 'chat', icon: LucideIcon, label: Phrase]> = [
  ['map', MapIcon, ['地图', '地図', 'Map']], ['tasks', ListTodo, ['待办', '未処理', 'To do']], ['settle', ReceiptText, ['对照', '精算', 'Settle']], ['chat', MessageCircle, ['聊天', 'チャット', 'Chat']],
];
const CHAT: readonly Phrase[] = [
  ['東1-3 聊天室 · カナ：東A-18b 队伍缩到 5 分钟，现在过去正好', '東1-3 ルーム · カナ：東A-18b の列は約5分。今が行きどきです', '東1-3 room · カナ: the 東A-18b line is down to 5 minutes, a good time to go'],
  ['東1-3 聊天室 · ミナ：我在外侧搬运点，袋子满了可以交给我', '東1-3 ルーム · ミナ：外の集荷場所にいます。袋がいっぱいなら預かります', '東1-3 room · ミナ: I am at the outdoor drop point and can take full bags'],
];

const digitsOf = (raw: string) => raw.normalize('NFKC').replace(/\D/g, '').slice(0, 6);
const paidOf = (session: BoothSession | undefined, booth: NextgenFieldBooth, sum: number) => (session?.paid !== undefined ? (session.paid ? Number(session.paid) : sum) : (!session?.draft && booth.manualPaidJpy != null ? booth.manualPaidJpy : sum));
/** An item nobody has touched counts as fully bought, as in production: 确认全买 settles an untouched booth in one tap. */
const asBought = (item: NextgenFieldItem) => (isUnresolved(item) ? applyFieldItemAction(item, 'bought') : item);

/** 全 → 无 → 少 → 全 for the whole booth. 少 brings back the counts the runner had stepped. With no shortage among them, every item
    of two or more starts one copy short, ready for the steppers. */
function cycleItems(items: Items, counts: Items): NextgenFieldItem[] {
  const next = NEXT_THREE_STATE[deriveBoothThreeState(items)];
  if (next !== 'partial') return items.map(item => applyFieldItemAction(item, next));
  return deriveBoothThreeState(counts) === 'partial' ? [...counts] : items.map(item => applyFieldItemAction(item, item.requestedQty > 1 ? 'partial' : 'bought'));
}

/** Tap to cycle, or drag. The sheet follows the finger through --nx-cover on the workspace, so a drag never re-renders the goods. */
function SheetGrab({ t, detent, work, onDetent }: { t: Translate; detent: Detent; work: RefObject<HTMLDivElement | null>; onDetent: (next: Detent) => void }) {
  const drag = useRef<{ id: number; y: number; stops: Record<Detent, number>; moved: boolean } | null>(null);
  const swallowClick = useRef(false);
  const start = (event: PointerEvent<HTMLButtonElement>) => {
    const height = work.current?.clientHeight ?? 0;
    if (event.button !== 0 || height === 0) return;
    // The same three heights as --nx-cover in nextgen-field.css.
    drag.current = { id: event.pointerId, y: event.clientY, stops: { peek: 328, mid: Math.max(height * 0.64, 392), full: height - 60 }, moved: false };
    swallowClick.current = false;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* The pointer is already up. */ }
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const [now, node] = [drag.current, work.current];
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
    work.current?.removeAttribute('data-dragging');
    work.current?.style.removeProperty('--nx-cover');
    if (!keep) return;
    // Settle on the nearest height. A clear pull that still ends nearest to where it began moves one step.
    const lift = now.y - event.clientY;
    const gap = (id: Detent) => Math.abs(now.stops[id] - now.stops[detent] - lift);
    const nearest = DETENTS.reduce((best, id) => (gap(id) < gap(best) ? id : best));
    onDetent(nearest !== detent || Math.abs(lift) < 44 ? nearest : DETENTS[clamp(DETENTS.indexOf(detent) + Math.sign(lift), 0, 2)]);
  };
  const now = t(...DETENT_TEXT[detent]);
  return <button type="button" className="nx-fld-grab" aria-label={t(`详情高度：${now}，点按或上下拖动调整`, `詳細の高さ：${now}。タップまたは上下にドラッグ`, `Sheet height: ${now}. Tap or drag to change`)}
    onPointerDown={start} onPointerMove={move} onPointerUp={event => end(event, true)} onPointerCancel={event => end(event, false)}
    onClick={event => { if (swallowClick.current && event.detail > 0) swallowClick.current = false; else onDetent(NEXT_DETENT[detent]); }} />;
}

function MoreMenu({ t, actions }: { t: Translate; actions: readonly MenuAction[] }) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = t('更多操作', 'その他の操作', 'More actions');
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => { if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); };
  }, [open]);
  return <div ref={menu} className="nx-fld-menu" onKeyDown={event => { if (event.key !== 'Escape' || !open) return; event.stopPropagation(); setOpen(false); trigger.current?.focus(); }}>
    <button ref={trigger} type="button" className="nx-fld-round" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}><MoreHorizontal size={18} aria-hidden="true" /></button>
    {open ? <div role="group" aria-label={label}>{actions.map(({ label: text, icon: Icon, disabled, run }) => <button key={text} type="button" disabled={disabled} onClick={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); run(); }}><Icon size={16} aria-hidden="true" />{text}</button>)}</div> : null}
  </div>;
}

/** 商品 | 参考价 or 实价 | × | 实买数. The floor records copies and prices, never who gets them. */
function GoodsRow({ t, item, onChange }: { t: Translate; item: NextgenFieldItem; onChange: (next: NextgenFieldItem) => void }) {
  const [pricing, setPricing] = useState(false);
  const priceButton = useRef<HTMLButtonElement>(null);
  const { name, variant, unitPriceJpy: price, limitPerPerson: limit, requestedQty: need } = item;
  const { boughtQty: got } = asBought(item);
  const printed = referencePrice(item);
  const step = (next: number) => { if (next >= 0 && next <= need) onChange(setFieldItemBoughtQty(item, next)); };
  const savePrice = (raw: string) => { const digits = digitsOf(raw); setPricing(false); if (digits && Number(digits) !== price) onChange(setFieldItemUnitPrice(item, Number(digits))); };
  return <tr data-out={got === 0}>
    <td><p><span lang="ja">{name}</span>{limit !== null && limit < need ? <> <i className="nx-fld-mini">{t(`限 ${limit}`, `限${limit}`, `Max ${limit}`)}</i></> : null}{item.state === 'deferred' ? <> <i className="nx-fld-mini" data-tone="warn">{t('滞后', '後回し', 'Deferred')}</i></> : null}</p><small lang="ja">{variant}</small></td>
    <td data-num="">{pricing ? <input className="nx-fld-price-input" inputMode="numeric" autoComplete="off" enterKeyHint="done" autoFocus defaultValue={price} aria-label={t(`${name} 实价`, `${name} の実売価格`, `Actual price, ${name}`)} onFocus={event => event.currentTarget.select()} onBlur={event => savePrice(event.currentTarget.value)}
      onKeyDown={event => { if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return; if (event.key === 'Escape') event.currentTarget.value = ''; event.currentTarget.blur(); requestAnimationFrame(() => priceButton.current?.focus()); }} />
      : <button ref={priceButton} type="button" className="nx-fld-price" aria-label={t(`${name} 单价 ${formatJpy(price)}，点按修改`, `${name} の単価 ${formatJpy(price)}。タップで変更`, `${name}, ${formatJpy(price)}. Tap to change`)} onClick={() => setPricing(true)}>{formatJpy(price)}</button>}
      {price !== printed ? <small>{t('原', '元', 'Was')} {formatJpy(printed)}</small> : null}</td>
    <td aria-hidden="true">×</td>
    <td><span className="nx-fld-pill" role="group" aria-label={t(`${name} 实买数`, `${name} の購入数`, `Copies bought, ${name}`)}>
      <button type="button" aria-disabled={got === 0} aria-label={t('减一份', '1点減らす', 'One less')} onClick={() => step(got - 1)}><Minus size={14} aria-hidden="true" /></button>
      <output>{got}</output>
      <button type="button" aria-disabled={got === need} aria-label={t('加一份', '1点増やす', 'One more')} onClick={() => step(got + 1)}><Plus size={14} aria-hidden="true" /></button>
    </span>{got !== need ? <small className="nx-fld-need">{t(`需 ${need}`, `希望 ${need}`, `Need ${need}`)}</small> : null}</td>
  </tr>;
}

function GoodsCard({ t, items, onChange }: { t: Translate; items: Items; onChange: (next: NextgenFieldItem) => void }) {
  /** Rows that differed when the filter was tapped. One brought back to full stays put, so the next tap cannot land on another item. */
  const [kept, setKept] = useState<readonly string[] | null>(null);
  const repriced = (item: NextgenFieldItem) => item.unitPriceJpy !== referencePrice(item);
  const differing = items.filter(item => asBought(item).boughtQty !== item.requestedQty || repriced(item));
  const shown = kept ? items.filter(item => kept.includes(item.id) || differing.includes(item)) : items;
  return <section className="nx-fld-goods" aria-label={t('商品', '頒布物', 'Items')}>
    {items.length >= DENSE_ITEMS ? <div className="nx-fld-goods-head">
      <span className="nx-mono">{t(`已记 ${items.filter(item => !isUnresolved(item)).length}/${items.length}`, `記録済み ${items.filter(item => !isUnresolved(item)).length}/${items.length}`, `${items.filter(item => !isUnresolved(item)).length}/${items.length} recorded`)}</span>
      <button type="button" aria-pressed={kept === null} onClick={() => setKept(null)}>{t('全部', 'すべて', 'All')} {items.length}</button>
      <button type="button" aria-pressed={kept !== null} onClick={() => setKept(differing.map(({ id }) => id))}>{t('仅看未满/变动', '不足・変更のみ', 'Short or changed')} {differing.length}</button>
    </div> : null}
    <table className="nx-fld-goods-table">
      <thead><tr><th scope="col">{t('商品', '頒布物', 'Item')} <small>{items.length}</small></th><th scope="col" data-num="">{items.some(repriced) ? t('实价', '実売価格', 'Price') : t('参考价', '参考価格', 'Ref. price')}</th><th aria-label={t('乘', '掛ける', 'times')} /><th scope="col">{t('实买数', '購入数', 'Bought')}</th></tr></thead>
      <tbody>{shown.length > 0 ? shown.map(item => <GoodsRow key={item.id} t={t} item={item} onChange={onChange} />) : <tr><td colSpan={4}><p className="nx-fld-allset">{t('都按需求买齐，价格也没有变动。', 'すべて希望数どおりで、価格の変更もありません。', 'Everything is at the requested count and price.')}</p></td></tr>}</tbody>
    </table>
  </section>;
}

/** Note, amount and confirm in one row under the goods: check above, confirm below. */
function PurchaseCard({ t, booth, session, outcome, sum, confirmed, nextCode, pictureUrl, onNote, onMemo, onSession, onConfirm, onUndo, onNext }: {
  t: Translate; booth: NextgenFieldBooth; session: BoothSession; outcome: ThreeStateOutcome; sum: number; confirmed: boolean; nextCode: string | undefined; pictureUrl: (file: File) => string;
  onNote: (note: string) => void; onMemo: () => void; onSession: (change: BoothSession) => void; onConfirm: () => void; onUndo: (() => void) | null; onNext: () => void;
}) {
  const [memoOpen, setMemoOpen] = useState(false);
  const noteButton = useRef<HTMLButtonElement>(null);
  const photos = session.photos ?? [];
  const word = t(...OUTCOMES[outcome].word);
  const [noteLabel, camera, album] = [t('购买备注', '購入メモ', 'Purchase note'), t('拍照', '撮影', 'Camera'), t('相册', 'アルバム', 'Album')];
  const addPhoto = (file: File) => onSession({ photos: [...photos, pictureUrl(file)] });
  const closeMemo = () => { setMemoOpen(false); noteButton.current?.focus(); };
  const resolvedPaid = paidOf(session, booth, sum);
  const savedPaid = !session.draft && booth.manualPaidJpy != null ? booth.manualPaidJpy : null;
  const inputPaid = session.paid ?? (savedPaid !== null ? String(savedPaid) : String(sum));
  const hasManualPaid = inputPaid !== '' && inputPaid !== String(sum);
  return <section className="nx-fld-summary" data-outcome={outcome} data-confirmed={confirmed} aria-label={t('购买操作', '購入の記録', 'Purchase')}>
    {confirmed ? <p className="nx-fld-done" role="status"><Check size={16} strokeWidth={3} aria-hidden="true" />{t(`已确认${word}`, `${word}で確定済み`, `Confirmed, ${word}`)}<b>{formatJpy(resolvedPaid)}</b></p>
      : <><small>{noteLabel}</small><small>{t('实付金额', '支払額', 'Paid')}</small><small className="nx-mono">{t('预计', '見込み', 'Est.')} {formatJpy(computeBoothFieldStats(booth).expectedJpy)}</small></>}
    <button ref={noteButton} type="button" className="nx-fld-memo-open" data-filled={booth.fieldNote.trim() !== ''} aria-expanded={memoOpen} aria-label={noteLabel} title={booth.fieldNote || undefined} onClick={() => { if (!memoOpen) onMemo(); setMemoOpen(!memoOpen); }}>
      <Camera size={16} aria-hidden="true" /><span>{booth.fieldNote.trim() || t('写备注 / 拍图', 'メモ・写真', 'Note or photo')}</span>{photos.length > 0 ? <b className="nx-mono">{photos.length}</b> : null}
    </button>
    {confirmed ? onUndo ? <button type="button" className="nx-btn" onClick={onUndo}><Undo2 size={16} aria-hidden="true" />{t('撤销', '元に戻す', 'Undo')}</button> : null
      : <div className="nx-fld-money"><span aria-hidden="true">¥</span><input inputMode="numeric" autoComplete="off" enterKeyHint="done" value={inputPaid} aria-label={t('整摊实付金额', 'ブース全体の支払額', 'Amount paid at this booth')} onChange={event => onSession({ paid: digitsOf(event.target.value) })} onBlur={() => { if (session.paid === '' || session.paid === String(sum)) onSession({ paid: booth.manualPaidJpy != null ? String(sum) : undefined }); }} />
        {hasManualPaid ? <button type="button" aria-label={t(`恢复为商品合计 ${formatJpy(sum)}`, `商品の合計 ${formatJpy(sum)} に戻す`, `Reset to the item total, ${formatJpy(sum)}`)} title={formatJpy(sum)} onClick={() => onSession({ paid: booth.manualPaidJpy != null ? String(sum) : undefined })}><RotateCcw size={13} aria-hidden="true" /></button> : null}</div>}
    {confirmed ? <button type="button" className="nx-btn nx-btn--spark" onClick={onNext}>{nextCode ? <>{t('下一摊', '次へ', 'Next')} <span lang="ja">{nextCode}</span></> : t('前往对照', '精算へ', 'Settle up')}<ArrowRight size={16} aria-hidden="true" /></button>
      : <button type="button" className="nx-fld-cta" onClick={onConfirm}>{t(...OUTCOMES[outcome].confirm)}</button>}
    {memoOpen ? <div className="nx-fld-memo">
      <textarea className="nx-input" autoFocus rows={2} maxLength={2000} value={booth.fieldNote} aria-label={noteLabel} placeholder={t('少买或无货的原因、取货安排…', '一部購入・完売の理由、受け取りの段取りなど', 'Why it was short or sold out, pickup plans…')} onChange={event => onNote(event.target.value)} onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) closeMemo(); }} />
      <div>{photos.map(url => <span key={url} className="nx-fld-shot"><img src={url} alt={t('购买照片', '購入写真', 'Purchase photo')} /><button type="button" aria-label={t('移除照片', '写真を外す', 'Remove photo')} onClick={() => onSession({ photos: photos.filter(item => item !== url) })}><X size={12} aria-hidden="true" /></button></span>)}
        <PicturePick camera className="nx-fld-shot-add" label={camera} onPick={addPhoto}><Camera size={17} aria-hidden="true" />{camera}</PicturePick><PicturePick className="nx-fld-shot-add" label={album} onPick={addPhoto}><Images size={17} aria-hidden="true" />{album}</PicturePick>
        <button type="button" className="nx-btn nx-btn--sm" onClick={closeMemo}>{t('完成', '完了', 'Done')}</button></div>
    </div> : null}
  </section>;
}

export function LiveFieldStudio({ booths, focusedBooth, onBoothsChange, onOpenStudio, onToast }: LiveFieldStudioProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [boothId, setBoothId] = useState(() => (focusedBooth ? booths.find(item => item.boothCode === focusedBooth.code)?.id : undefined) ?? booths[0]?.id ?? '');
  const [tab, setTab] = useState<'map' | 'tasks'>('map');
  const [detent, setDetent] = useState<Detent>('mid');
  const [query, setQuery] = useState<string | null>(null); // null while the search box is closed
  const [showMates, setShowMates] = useState(true);
  const [chatRead, setChatRead] = useState(0);
  const [ping, setPing] = useState(0);
  const [deferOpen, setDeferOpen] = useState(false);
  const [deferJump, setDeferJump] = useState(0);
  const [sessions, setSessions] = useState<Partial<Record<string, BoothSession>>>({});
  const work = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const pictureUrl = usePictureUrls();
  const select = (id: string) => { setBoothId(id); setDeferOpen(false); setTab('map'); };
  /** For moves that remove the button just pressed: the booth title takes the focus. */
  const visit = (id: string) => { select(id); requestAnimationFrame(() => document.getElementById('nx-fld-title')?.focus({ preventScroll: true })); };
  const raise = () => setDetent(prev => (prev === 'peek' ? 'mid' : prev));
  // Runs once per incoming focus (seq), so recording a purchase never pulls the sheet back to that booth.
  useEffect(() => {
    const match = focusedBooth ? booths.find(item => item.boothCode === focusedBooth.code) : undefined;
    if (match) select(match.id);
  }, [focusedBooth?.seq]);
  useEffect(() => {
    const section = deferJump > 0 ? body.current?.querySelector<HTMLElement>('[data-section="deferral"]') : null;
    if (section) body.current?.scrollTo({ top: section.offsetTop - 10 });
  }, [deferJump]);

  const route = [...booths].sort((a, b) => a.routeOrder - b.routeOrder);
  const booth = booths.find(item => item.id === boothId) ?? route[0];
  if (!booth) return <p className="nx-empty">{t('今天还没有要跑的摊位。', '本日の巡回ブースはまだありません。', 'No booths on today’s route yet.')}</p>;

  const { id, boothCode: code, circleName } = booth;
  const session: BoothSession = sessions[id] ?? {};
  const { origin, preConfirm } = session;
  const items = session.draftItems ?? booth.items;
  const stateOf = (item: NextgenFieldBooth) => boothState(item, sessions[item.id]?.draft);
  const waiting = route.filter(item => item.id !== id && stateOf(item) !== 'done');
  const next = waiting.find(item => stateOf(item) === 'open') ?? waiting[0];
  const at = route.indexOf(booth) + 1;
  /** The leg into the next unfinished booth is lit; everything up to the active booth is walked. */
  const parts = route.map((item, i): LegPart => (item === next ? 'next' : i < at ? 'walked' : 'ahead'));
  const outcome = deriveBoothThreeState(items);
  const cycled = cycleItems(items, session.counts ?? items);
  const sum = computeBoothFieldStats({ ...booth, items: items.map(asBought) }).subtotalJpy;
  const [hall, stop] = [hallCode(booth), t(`路线 ${at}/${route.length}`, `ルート ${at}/${route.length}`, `Stop ${at}/${route.length}`)];
  const [outcomeWord, cycledWord] = [t(...OUTCOMES[outcome].word), t(...OUTCOMES[deriveBoothThreeState(cycled)].word)];
  const needle = (query ?? '').normalize('NFKC').trim().toLowerCase();
  const found = needle ? route.filter(item => [item.boothCode, item.circleName, ...item.items.map(({ name }) => name)].join(' ').normalize('NFKC').toLowerCase().includes(needle)) : route;

  const patch = (change: BoothSession) => setSessions(prev => ({ ...prev, [id]: { ...prev[id], ...change } }));
  /** A reminder lasts only while something is still deferred. */
  const put = (edited: NextgenFieldBooth) => {
    const deferredUntil = edited.items.some(({ state }) => state === 'deferred') ? edited.deferredUntil : null;
    onBoothsChange(booths.map(item => (item.id === id ? { ...edited, deferredUntil } : item)));
  };
  /** Keep unconfirmed item/switch edits local so leaving without confirming never marks the booth done. */
  const stageDraft = (nextItems: Items, more: BoothSession = {}) => {
    patch({ origin: origin ?? booth, preConfirm: undefined, counts: undefined, draft: true, draftItems: nextItems, ...more });
  };
  const cycle = () => {
    stageDraft(cycled, { counts: session.counts ?? items, paid: undefined });
    if (deriveBoothThreeState(cycled) === 'partial') onToast(t(`${code} 改为少买，用 − / + 填实际买到的份数`, `${code} を一部購入にしました。− / + で実際の購入数を入れてください`, `${code} set to partly bought. Use − / + for what you actually got`));
  };
  const confirmBooth = () => {
    const confirmedPaid = paidOf(session, booth, sum);
    const manualPaidJpy = confirmedPaid !== sum ? confirmedPaid : null;
    put({ ...booth, items: items.map(asBought), manualPaidJpy });
    patch({ origin: origin ?? booth, preConfirm: booth, draftItems: undefined, counts: undefined, draft: false, paid: undefined });
    onToast(t(`${code} 已确认${outcomeWord}，实付 ${formatJpy(confirmedPaid)}`, `${code} を${outcomeWord}で確定しました。支払額 ${formatJpy(confirmedPaid)}`, `${code} confirmed: ${outcomeWord}, ${formatJpy(confirmedPaid)} paid`));
  };
  const reset = () => {
    if (!origin) return;
    put(origin);
    patch({ origin: undefined, preConfirm: undefined, draftItems: undefined, counts: undefined, draft: false, paid: undefined });
    onToast(t(`${code} 已恢复到改动之前`, `${code} の変更を元に戻しました`, `${code} is back to how it was`));
  };
  /** Confirms with a clock, or cancels with null and puts the deferred items back on the to-do list. */
  const defer = (clock: string | null) => {
    const [from, to] = clock ? (['pending', 'deferred'] as const) : (['deferred', 'pending'] as const);
    put({ ...booth, deferredUntil: clock, items: items.map(item => (item.state === from ? applyFieldItemAction(item, to) : item)) });
    patch({ origin: origin ?? booth, preConfirm: undefined, draftItems: undefined, counts: undefined, draft: false });
    setDeferOpen(false);
    if (clock) setDetent('peek'); // back to the map, where the next leg is lit
    onToast(clock ? t(`${code} 已滞后，${clock} 提醒返摊`, `${code} を後回しにしました。${clock} に通知します`, `${code} deferred. Reminder at ${clock}`) : t(`${code} 已取消滞后`, `${code} の後回しを解除しました`, `${code} is back on the list`));
  };
  const closeSearch = () => { setQuery(null); requestAnimationFrame(() => searchButton.current?.focus()); };
  const openTab = (target: (typeof TABS)[number][0]) => {
    if (target === 'settle') onOpenStudio?.('settlement');
    else if (target === 'chat') { onToast(t(...CHAT[chatRead % CHAT.length])); setChatRead(chatRead + 1); } else setTab(target);
  };
  const counts = { map: 0, tasks: route.filter(item => stateOf(item) !== 'done').length, settle: 0, chat: Math.max(0, CHAT.length - chatRead) };
  const actions: readonly MenuAction[] = [
    { label: t('展开滞后提醒', '後回し通知を開く', 'Set a reminder'), icon: AlarmClock, run: () => { setDeferOpen(true); raise(); setDeferJump(deferJump + 1); } },
    { label: t('撤销本摊改动', 'このブースの変更を戻す', 'Undo changes here'), icon: Undo2, disabled: !origin, run: reset },
    { label: t('前往对照长图', '精算・長画像へ', 'Go to receipts'), icon: ReceiptText, run: () => onOpenStudio?.('settlement') },
  ];

  return <div className="nx-fld">
    <div ref={work} className="nx-fld-work" data-tab={tab} data-detent={detent}>
      <div className="nx-fld-stage">
        <div className="nx-fld-topbar" data-search={query !== null}>
          <p className="nx-fld-where nx-mono"><b lang="ja">{hall}</b>{t(' 厅', '', '')} · {stop}</p>
          {query === null ? <button ref={searchButton} type="button" className="nx-fld-round" aria-label={t('搜索摊位', 'ブースを検索', 'Search booths')} onClick={() => setQuery('')}><Search size={17} aria-hidden="true" /></button>
            : <div className="nx-fld-find" role="search"><Search size={16} aria-hidden="true" /><input autoFocus type="text" enterKeyHint="search" autoComplete="off" value={query} aria-label={t('搜索摊位', 'ブースを検索', 'Search booths')} placeholder={t('摊位号、社团、商品', 'スペース・サークル・頒布物', 'Booth, circle or item')} onChange={event => setQuery(event.target.value)}
              onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Escape') closeSearch(); else if (event.key === 'Enter' && needle && found[0]) { visit(found[0].id); setQuery(null); } }} /><button type="button" className="nx-fld-round" aria-label={t('关闭搜索', '検索を閉じる', 'Close search')} onClick={closeSearch}><X size={16} aria-hidden="true" /></button></div>}
          {tab === 'map' ? <button type="button" className="nx-fld-mates" aria-pressed={showMates} aria-label={t(`显示 ${RUNNERS.length} 位队友`, `仲間 ${RUNNERS.length} 人を表示`, `Show ${RUNNERS.length} teammates`)} onClick={() => setShowMates(!showMates)}><Users size={16} aria-hidden="true" /><span>{t('队友', '仲間', 'Team')}</span> {RUNNERS.length}</button> : null}
        </div>
        {tab === 'tasks' ? <FieldTodoListView t={t} activeId={id} entries={found.map(item => ({ booth: item, state: stateOf(item), paid: paidOf(sessions[item.id], item, computeBoothFieldStats(item).subtotalJpy) }))}
          onOpen={target => { visit(target); raise(); }} /> : <>
          <div className="nx-fld-booths" role="group" aria-label={t('快速切换摊位', 'ブースの切替', 'Switch booth')}>
            {found.map(item => <button key={item.id} type="button" className="nx-tsk-pill" data-state={stateOf(item)} aria-pressed={item.id === id} onClick={() => select(item.id)} lang="ja">{item.routeOrder}. {item.boothCode}</button>)}
            {found.length === 0 ? <p className="nx-fld-nohit" role="status">{t('没有匹配的摊位', '該当するブースがありません', 'No booth matches')}</p> : null}
          </div>
          <div className="nx-fld-canvas" style={{ '--cx': booth.mapX, '--cy': booth.mapY } as CSSProperties}>
            <FloorPlan t={t} parts={parts} />
            {showMates ? <MateLayer /> : null}
            {route.map(item => {
              const state = stateOf(item);
              return <button key={item.id} type="button" className="nx-fld-marker" data-state={state} data-dim={!found.includes(item)} aria-pressed={item.id === id} style={{ '--x': item.mapX, '--y': item.mapY } as CSSProperties} aria-label={`${item.boothCode} ${item.circleName}, ${t(...MARKER_TEXT[state])}`} onClick={() => select(item.id)}>
                {item.id === id && ping > 0 ? <i key={ping} className="nx-fld-ping" aria-hidden="true" /> : null}
                <b aria-hidden="true">{state === 'done' ? <Check size={15} strokeWidth={3} /> : state === 'deferred' ? <AlarmClock size={15} strokeWidth={2.6} /> : item.routeOrder}</b><span lang="ja">{item.boothCode}{state === 'deferred' ? ` ${item.deferredUntil}` : ''}</span>
              </button>;
            })}
          </div>
        </>}
      </div>

      <section className="nx-fld-sheet" aria-labelledby="nx-fld-title">
        <SheetGrab t={t} detent={detent} work={work} onDetent={setDetent} />
        <header key={`head-${id}`} className="nx-fld-dhead" data-deferred={booth.deferredUntil !== null}>
          <button type="button" className="nx-fld-round" data-collapse="" aria-label={detent === 'peek' ? t('展开详情', '詳細を開く', 'Open details') : t('收起详情', '詳細をたたむ', 'Collapse details')} onClick={() => setDetent(detent === 'peek' ? 'mid' : 'peek')}>{detent === 'peek' ? <ChevronUp size={18} aria-hidden="true" /> : <X size={18} aria-hidden="true" />}</button>
          <p className="nx-fld-dhead-sub nx-mono"><span>{hall} · {stop}<i> · {t('预计', '見込み', 'Est.')} {formatJpy(computeBoothFieldStats(booth).expectedJpy)}</i></span><PriorityMark tier={booth.priority} />{booth.deferredUntil ? <span className="nx-badge" data-tone="warn"><AlarmClock size={11} aria-hidden="true" />{booth.deferredUntil}</span> : null}</p>
          <h3 id="nx-fld-title" className="nx-fld-dhead-title" tabIndex={-1} lang="ja">
            <button type="button" className="nx-fld-code-chip" title={t(`在地图上定位 ${code}`, `${code} を地図で表示`, `Show ${code} on the map`)} onClick={() => { setTab('map'); setDetent('peek'); setPing(ping + 1); }}>{code}</button>
            <span aria-hidden="true"> · </span>
            <button type="button" className="nx-fld-circle-chip" onClick={() => onToast(t(`演示数据没有社团链接，正式版会打开 ${circleName} 的主页`, `デモにはリンクがありません。正式版では ${circleName} のページを開きます`, `No link in the demo. The app opens the ${circleName} page here`))}><span>{circleName}</span><ExternalLink size={13} aria-hidden="true" /></button>
          </h3>
          <button type="button" className="nx-fld-seal" data-size="booth" data-outcome={outcome} onClick={cycle} aria-label={t(`整摊 ${code}，当前${outcomeWord}，点按改为${cycledWord}`, `${code} 全体、現在は${outcomeWord}。タップで${cycledWord}に変更`, `Whole booth ${code}: ${outcomeWord}. Tap for ${cycledWord}`)}><b key={outcome} aria-hidden="true">{t(...OUTCOMES[outcome].glyph)}</b></button>
          <MoreMenu t={t} actions={actions} />
        </header>
        <div key={id} ref={body} className="nx-fld-body">
          <GoodsCard t={t} items={items} onChange={changed => stageDraft(items.map(item => (item.id === changed.id ? changed : item)))} />
          <PurchaseCard t={t} booth={booth} session={session} outcome={outcome} sum={sum} confirmed={stateOf(booth) === 'done'} nextCode={next?.boothCode} pictureUrl={pictureUrl} onMemo={raise} onSession={patch}
            onNote={fieldNote => { put({ ...booth, fieldNote }); patch({ origin: origin ?? booth }); }} onConfirm={confirmBooth} onNext={() => { if (next) visit(next.id); else onOpenStudio?.('settlement'); }}
            onUndo={preConfirm ? () => { put({ ...preConfirm, fieldNote: booth.fieldNote }); patch({ preConfirm: undefined, draftItems: undefined, draft: false }); } : null} />
          <div className="nx-fld-extra">
            <FieldBoothExtraSections t={t} booth={booth} remarks={session.remarks ?? []} pictureUrl={pictureUrl} onPost={remark => patch({ remarks: [...(session.remarks ?? []), remark] })} />
            <FieldDeferDisclosure t={t} booth={booth} open={deferOpen} onToggle={() => setDeferOpen(!deferOpen)} onConfirm={defer} onCancel={() => defer(null)} />
          </div>
        </div>
      </section>
    </div>
    <nav className="nx-fld-tabbar" aria-label={t('现场导航', '現地ナビ', 'Field navigation')}>
      {TABS.map(([target, Icon, label]) => <button key={target} type="button" aria-current={target === tab ? 'page' : undefined} onClick={() => openTab(target)}>
        <span><Icon size={20} aria-hidden="true" />{counts[target] > 0 ? <small data-alert={target === 'chat'}>{counts[target]}</small> : null}</span>{t(...label)}
      </button>)}
    </nav>
  </div>;
}
