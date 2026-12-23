import './nextgen-lab.css';
import './nextgen-studios-b.css';
import './nextgen-studios-c.css';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowRight, Building2, CalendarDays, Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleDot, ClipboardCheck, FileSpreadsheet, FilterX, Flag, GalleryVertical, Image as ImageIcon, Link2, Plus, Rows3, Search, Tag, User, type LucideIcon } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { AiAutofillPanelNext, plural, type AiImportResult } from './AiAutofillPanelNext.tsx';
import { NEXTGEN_CLIENTS, createInitialTaskCards } from './nextgen-fixtures.ts';
import { formatJpy, tr } from './nextgen-i18n.ts';
import { filterTaskHubCards, shouldSimplifyDayHallSelectors } from './nextgen-model.ts';
import { FilterPopover, QuietAiQuickBar, type FilterOption } from './TaskHubControls.tsx';
import { BoothPoster, CHECKED, DAYS, Faces, HALLS, PriorityMark, StatusBadge, TIERS, TaskHubInspector, WIDE, clientsOf, countText, dayText, opensOn, seedLog, withTotals, type AddTarget, type LogEntry, type Phrase, type TaskPatch, type Translate } from './TaskHubInspector.tsx';
import type { NextgenHallHeat, NextgenStudioId, NextgenTaskCard, NextgenTaskProductLine, TaskViewMode } from './nextgen-types.ts';

export interface TaskHubStudioProps {
  onOpenStudio?: (studio: NextgenStudioId, boothCode?: string) => void;
  onToast: (msg: string) => void;
}

/** Event size the reviewer can switch between. `single` is what triggers the simplified filters. */
type Scope = 'multi' | 'dense' | 'single';
/** The multi-select filters. An empty list means no filter; otherwise a booth has to carry one of the picked values. */
type Facet = 'halls' | 'statuses' | 'priorities' | 'clients';
type Filters = Readonly<Record<Facet, readonly string[]>>;
interface HallGroup { id: string; day: number; hall: NextgenHallHeat; tasks: NextgenTaskCard[] }
interface BoothProps { t: Translate; task: NextgenTaskCard; active: boolean; landed: boolean; review: boolean; onOpen: () => void; onCheck: () => void }
interface FoldProps { open: boolean; onFold: () => void }

const ALL = 'ALL';
const NO_FILTERS: Filters = { halls: [], statuses: [], priorities: [], clients: [] };
const FACETS: readonly Facet[] = ['halls', 'statuses', 'priorities', 'clients'];
const VALUES_OF: Record<Facet, (task: NextgenTaskCard) => readonly string[]> = { halls: task => [task.hallId], statuses: task => [task.purchaseStatus], priorities: task => [task.priority], clients: task => task.clientIds };
const STATUS_PICKS: ReadonlyArray<readonly [id: NextgenTaskCard['purchaseStatus'], text: Phrase, tone: string]> = [
  ['pending', ['待买', '未購入', 'To buy'], 'var(--ui-border-strong)'], ['bought', ['已买', '購入済', 'Bought'], 'var(--ui-ok-fg)'], ['partial', ['少买', '一部', 'Short'], 'var(--nx-defer)'], ['soldout', ['无货', '完売', 'Sold out'], 'var(--ui-danger-fg)'],
];
const VIEWS: ReadonlyArray<readonly [TaskViewMode, LucideIcon, Phrase]> = [['tasks', Rows3, ['按摊位', 'ブース別', 'By booth']], ['products', Tag, ['按商品', '頒布物別', 'By product']], ['gallery', GalleryVertical, ['大图纵览', '大判ギャラリー', 'Gallery']]];
const ORDER = new Intl.Collator('ja', { numeric: true });

/** Filler for the 56-booth view. Every circle, booth and figure here is made up. */
const NAME_HEADS = ['朝霧', '灯火', '水鏡', '花筏', '夜半', '銀砂', '遠雷', '若葉', '木漏日', '雪待', '波間'];
const NAME_TAILS = ['工房', '書房', '製作所', '堂', '亭'];
const LANES = [['east-123', '東A'], ['west-12', '西い'], ['east-456', '東B'], ['south-12', '南ソ']] as const;
const PALETTES: ReadonlyArray<NextgenTaskCard['palette']> = ['sky', 'terracotta', 'pine', 'indigo'];
const MOTIFS: ReadonlyArray<NextgenTaskCard['motif']> = ['book', 'acrylic', 'poster', 'goods'];
const RUNNER_NAMES = ['アキラ', 'ミナ', null, 'レン', 'カナ'] as const;
const GOODS = [['新刊', 1000], ['既刊セット', 2000], ['アクリルスタンド', 1500], ['缶バッジ', 500], ['ポストカード帳', 800], ['クリアファイル', 600]] as const;
const LOAD_NOTES: readonly Phrase[] = [['顺路经过再买', '通りがけに購入', 'Buy when passing by'], ['先看品书再定数量', 'お品書きを見て部数を決める', 'Check the menu, then set copies'], ['下午人少再去', '午後に空いてから', 'Go after lunch when it is quieter']];
const FILLER = Array.from({ length: 51 }, (_, i): NextgenTaskCard => {
  const [hallId, lane] = LANES[i % LANES.length];
  const [noteZh, noteJa, noteEn] = LOAD_NOTES[i % LOAD_NOTES.length];
  const clientIds = NEXTGEN_CLIENTS.filter((_client, bit) => ((1 + ((i * 4) % 15)) >> bit) & 1).map(({ id }) => id);
  const dayNumber = hallId === 'south-12' || i % 5 === 4 ? 2 : 1; // the south hall only opens on day 2
  const products = GOODS.slice(0, 1 + (i % 6)).map(([name, unitPriceJpy], k): NextgenTaskProductLine => {
    const wanted = clientIds.filter((_id, n) => k === 0 || (n + k) % 2 === 0);
    const lineClients = wanted.length > 0 ? wanted : clientIds.slice(0, 1);
    return { id: `load-${i}-${k}`, name, unitPriceJpy, requestedQty: lineClients.length + ((i + k) % 2), clientIds: lineClients };
  });
  return withTotals({
    id: `load-${i}`, boothCode: `${lane}-${21 + Math.floor(i / 4)}${i % 3 === 0 ? 'b' : 'a'}`, circleName: NAME_HEADS[i % 11] + NAME_TAILS[i % 5], hallId, dayNumber, priority: i % 6 === 0 ? 'S' : i % 2 === 0 ? 'A' : 'B',
    purchaseStatus: dayNumber === 2 ? 'pending' : i % 3 === 0 ? 'bought' : i % 7 === 2 ? 'partial' : 'pending', assigneeName: RUNNER_NAMES[i % 5], reviewed: i % 3 !== 1,
    itemCount: 0, totalQty: 0, totalJpy: 0, clientIds, palette: PALETTES[Math.floor(i / 3) % 4], motif: MOTIFS[Math.floor(i / 2) % 4], noteZh, noteJa, noteEn, hasOshinagaki: i % 5 !== 3, tags: [], products,
  });
});
const ALL_TASKS: readonly NextgenTaskCard[] = [...createInitialTaskCards().map(task => withTotals(task)), ...FILLER];

const inScope = ({ id, hallId, dayNumber }: NextgenTaskCard, scope: Scope) => scope === 'dense' || (!id.startsWith('load-') && (scope === 'multi' || (hallId === HALLS[0].id && dayNumber === DAYS[0].dayNumber)));
const toggled = (ids: ReadonlySet<string>, id: string): ReadonlySet<string> => { const next = new Set(ids); if (!next.delete(id)) next.add(id); return next; };
/** Day, then hall, then booth order: the same grouping the live task page uses. */
const groupByHall = (tasks: readonly NextgenTaskCard[]): HallGroup[] => DAYS.flatMap(({ dayNumber: day }) => HALLS.map(hall => ({
  id: `${day}:${hall.id}`, day, hall, tasks: tasks.filter(task => task.dayNumber === day && task.hallId === hall.id).sort((a, b) => ORDER.compare(a.boothCode, b.boothCode)),
}))).filter(group => group.tasks.length > 0);
const blocksOf = (tasks: readonly NextgenTaskCard[]) => [...new Set(tasks.map(({ boothCode }) => boothCode.replace(/^[東西南北]/, '').split('-')[0]))].sort(ORDER.compare).join(' ');
/** Extra items reopen a booth: it needs another check, and it is no longer bought in full. */
const withLines = (task: NextgenTaskCard, lines: readonly NextgenTaskProductLine[], replaceScan = false) => withTotals({
  ...task, reviewed: false, purchaseStatus: task.purchaseStatus === 'bought' ? 'partial' : task.purchaseStatus,
  products: [...task.products.filter(({ id }) => (replaceScan ? !id.startsWith('scan-') : !lines.some(line => line.id === id))), ...lines],
});

function CheckOff({ t, task: { boothCode, reviewed }, onCheck }: Pick<BoothProps, 't' | 'task' | 'onCheck'>) {
  return <button type="button" className="nx-tm-tick" aria-pressed={reviewed} aria-label={t(`核对 ${boothCode}`, `${boothCode} を確認済みにする`, `Mark ${boothCode} as checked`)} onClick={onCheck}><Check size={17} strokeWidth={2.8} aria-hidden="true" /></button>;
}
function Caret({ t, code, open, onFold }: FoldProps & { t: Translate; code: string }) {
  return <button type="button" className="nx-tm-caret" aria-expanded={open} aria-label={open ? t(`收起 ${code}`, `${code} を折りたたむ`, `Collapse ${code}`) : t(`展开 ${code}`, `${code} を展開`, `Expand ${code}`)} onClick={onFold}><ChevronRight size={16} aria-hidden="true" /></button>;
}

function HallSection({ t, group: { hall, day, tasks }, showDay, onAdd, children }: { t: Translate; group: HallGroup; showDay: boolean; onAdd: () => void; children: ReactNode }) {
  return (
    <section className="nx-tm-hall" aria-label={`${hall.code} ${dayText(t, day)}`}>
      <div className="nx-tm-hall-head">
        <h4 lang="ja">{hall.code}</h4>{showDay ? <span className="nx-badge">{dayText(t, day)}</span> : null}
        <span className="nx-tm-range">{t('摊位号段', 'ブロック', 'Block')} <b lang="ja">{blocksOf(tasks)}</b></span><span className="nx-mono">{t(`${tasks.length} 摊`, `${tasks.length} ブース`, plural(tasks.length, 'booth'))}</span>
        <button type="button" className="nx-btn nx-btn--sm nx-btn--ghost" aria-label={t(`在 ${hall.code} 添加任务`, `${hall.code} にタスクを追加`, `Add a task in ${hall.code}`)} onClick={onAdd}><Plus size={14} aria-hidden="true" />{t('添任务', 'タスク追加', 'Add task')}</button>
      </div>
      <ul>{children}</ul>
    </section>
  );
}

/** One line per booth. The caret opens the client rows, and any of them leads to the inspector. */
function TaskRow({ t, task, active, landed, review, picked, open, onOpen, onCheck, onFold, onPick }: BoothProps & FoldProps & { picked: boolean; onPick: () => void }) {
  const { boothCode: code, assigneeName, hasOshinagaki, products } = task;
  return (
    <li className="nx-tm-row" data-active={active} data-landed={landed} data-picked={picked}>
      <label className="nx-tm-check"><input type="checkbox" checked={picked} onChange={onPick} aria-label={t(`选中 ${code}`, `${code} を選択`, `Select ${code}`)} /></label>
      <Caret t={t} code={code} open={open} onFold={onFold} />
      <button type="button" className="nx-tm-open" data-main="" aria-pressed={active} onClick={onOpen}>
        <PriorityMark tier={task.priority} /><b className="nx-mono" lang="ja">{code}</b><span className="nx-tm-circle" lang="ja">{task.circleName}</span>
        <span className="nx-tm-meta">
          <span className="nx-tm-menu">{hasOshinagaki ? <ImageIcon size={15} role="img" aria-label={t('有品书图', 'お品書きあり', 'Has a menu')} /> : null}</span>
          <StatusBadge t={t} status={task.purchaseStatus} /><span className="nx-tm-mate" data-empty={assigneeName === null}>{assigneeName ?? t('未指派', '未割当', 'Unassigned')}</span>
          <Faces clientIds={task.clientIds} /><span className="nx-tm-count nx-mono">{countText(t, task)}</span>
        </span>
        <b className="nx-tm-sum nx-mono">{formatJpy(task.totalJpy)}</b>
      </button>
      {review ? <CheckOff t={t} task={task} onCheck={onCheck} /> : null}
      {open ? <ul className="nx-tm-who">{clientsOf(task).map(({ id, name, tone }) => {
        const wanted = products.filter(line => line.clientIds.includes(id));
        return <li key={id} data-runner-tone={tone}><button type="button" onClick={onOpen}><i className="nx-tsk-face" lang="ja" aria-hidden="true">{name.charAt(0)}</i><b lang="ja">{name}</b><span lang="ja">{wanted.map(line => line.name).join('、')}</span><small className="nx-mono">{t(`${wanted.length} 品`, `${wanted.length} 種`, plural(wanted.length, 'item'))}</small></button></li>;
      })}</ul> : null}
    </li>
  );
}

/** The same booth seen as a shopping list: one line per product, with the copies wanted across all clients. */
function ProductGroup({ t, task, active, landed, review, open, onOpen, onCheck, onFold }: BoothProps & FoldProps) {
  return (
    <li className="nx-tm-row nx-tm-row--goods" data-active={active} data-landed={landed}>
      <Caret t={t} code={task.boothCode} open={open} onFold={onFold} />
      <button type="button" className="nx-tm-open nx-tm-open--goods" data-main="" aria-pressed={active} onClick={onOpen}>
        <PriorityMark tier={task.priority} /><b className="nx-mono" lang="ja">{task.boothCode}</b><span className="nx-tm-circle" lang="ja">{task.circleName}</span><StatusBadge t={t} status={task.purchaseStatus} /><span className="nx-tm-count nx-mono">{countText(t, task)}</span>
      </button>
      {review ? <CheckOff t={t} task={task} onCheck={onCheck} /> : null}
      {open ? <ul className="nx-tm-lines">{task.products.map(line => (
        <li key={line.id}><button type="button" onClick={onOpen}><span className="nx-tm-name" lang="ja">{line.name}</span><span className="nx-tm-price nx-mono">{formatJpy(line.unitPriceJpy)}</span><b className="nx-tm-qty nx-mono">×{line.requestedQty}</b><span className="nx-tm-tags" lang="ja">{clientsOf(line).map(({ id, name, tone }) => <i key={id} data-runner-tone={tone}>{name}</i>)}</span></button></li>
      ))}</ul> : null}
    </li>
  );
}

function GalleryCard({ t, task, active, landed, review, showDay, onOpen, onCheck, onField }: BoothProps & { showDay: boolean; onField: () => void }) {
  const { boothCode: code, circleName, priority } = task;
  const note = t(task.noteZh, task.noteJa, task.noteEn);
  return (
    <li className="nx-tsk-card nx-tm-card" data-tier={priority} data-active={active} data-landed={landed}>
      <button type="button" className="nx-tm-hit" data-main="" aria-pressed={active} aria-label={t(`查看 ${code} ${circleName} 的详情`, `${code} ${circleName} の詳細を見る`, `Show details for ${code} ${circleName}`)} onClick={onOpen} />
      <BoothPoster t={t} task={task} />
      <div className="nx-tsk-card-body">
        <p className="nx-tsk-card-top"><PriorityMark tier={priority} /><b className="nx-mono" lang="ja">{code}</b>{showDay ? <span>{dayText(t, task.dayNumber)}</span> : null}<StatusBadge t={t} status={task.purchaseStatus} /></p>
        <h4 lang="ja">{circleName}</h4>
        {note ? <p className="nx-tsk-card-note">{note}</p> : null}
        <p className="nx-tsk-card-sum nx-mono"><b>{formatJpy(task.totalJpy)}</b><span>{countText(t, task)}</span></p>
        <ul className="nx-tsk-clients" aria-label={t('委托客户', '依頼主', 'Clients')}>{clientsOf(task).map(({ id, name, tone }) => <li key={id} data-runner-tone={tone} lang="ja"><i className="nx-tsk-face" aria-hidden="true">{name.charAt(0)}</i>{name}</li>)}</ul>
        <div className="nx-tsk-acts"><button type="button" className="nx-btn nx-btn--sm" aria-label={t(`在跑摊现场查看 ${code}`, `${code} を現地で見る`, `Open ${code} in field`)} onClick={onField}>{t('在跑摊现场查看', '現地で見る', 'Open in field')}<ArrowRight size={15} aria-hidden="true" /></button>{review ? <CheckOff t={t} task={task} onCheck={onCheck} /> : null}</div>
      </div>
    </li>
  );
}

export function TaskHubStudio({ onOpenStudio, onToast }: TaskHubStudioProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [tasks, setTasks] = useState(ALL_TASKS);
  const [history, setHistory] = useState<Readonly<Record<string, readonly LogEntry[]>>>(() => Object.fromEntries(ALL_TASKS.map(task => [task.id, seedLog(task)])));
  const [scope, setScope] = useState<Scope>('multi');
  const [view, setView] = useState<TaskViewMode>('tasks');
  const [query, setQuery] = useState('');
  const [day, setDay] = useState(0); // 0 shows every day
  const [filters, setFilters] = useState(NO_FILTERS);
  /** Booths whose fold differs from the view's default: closed by booth, open by product. */
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [review, setReview] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [target, setTarget] = useState<AddTarget>({ day: DAYS[0].dayNumber, hallId: HALLS[0].id });
  const [sheet, setSheet] = useState(false);
  const [session, setSession] = useState<{ id: number; url: string } | null>(null);
  const [imports, setImports] = useState(0); // finished imports; each one starts the AI bar afresh
  /** The booth the page itself moved to. `fresh` also lights it up, for new or imported items. */
  const [arrived, setArrived] = useState<{ id: string; fresh: boolean } | null>(null);
  const [list, opener, scans] = [useRef<HTMLElement>(null), useRef<Element | null>(null), useRef(0)];

  const halls = scope === 'single' ? HALLS.slice(0, 1) : HALLS;
  const days = (scope === 'single' ? DAYS.slice(0, 1) : DAYS).map(({ dayNumber }) => dayNumber);
  const simplified = shouldSimplifyDayHallSelectors(days.length, halls.length);
  const scoped = tasks.filter(task => inScope(task, scope));
  const needle = query.trim().toLowerCase();
  const byText = new Set(filterTaskHubCards(scoped, { query, hallId: ALL, priority: ALL }));
  const shown = scoped.filter(task => (byText.has(task) || task.products.some(({ name }) => name.toLowerCase().includes(needle))) && (day === 0 || task.dayNumber === day)
    && FACETS.every(facet => filters[facet].length === 0 || VALUES_OF[facet](task).some(value => filters[facet].includes(value))));
  const groups = groupByHall(shown);
  const ordered = groups.flatMap(group => group.tasks);
  const total = ordered.reduce((sum, task) => ({ items: sum.items + task.itemCount, qty: sum.qty + task.totalQty, jpy: sum.jpy + task.totalJpy }), { items: 0, qty: 0, jpy: 0 });
  const selected = ordered.find(task => task.id === selectedId) ?? ordered[0] ?? null;
  const chosen = ordered.filter(task => picked.has(task.id)); // booths hidden by a filter are never changed in bulk
  const checked = scoped.filter(task => task.reviewed).length;
  const filtering = query !== '' || day !== 0 || FACETS.some(facet => filters[facet].length > 0);
  const openByDefault = view === 'products';
  const isOpen = (id: string) => flipped.has(id) !== openByDefault;
  const anyOpen = ordered.some(({ id }) => isOpen(id));

  // Bring the booth the page moved to into view. If the panel that held the focus is gone, that booth takes it over.
  useEffect(() => {
    const row = arrived ? list.current?.querySelector<HTMLElement>('[data-active="true"]') : null;
    row?.scrollIntoView({ block: 'nearest' });
    if (document.activeElement === document.body) row?.querySelector<HTMLElement>('[data-main]')?.focus({ preventScroll: true });
  }, [arrived]);

  const record = (ids: readonly string[], text: Phrase) => setHistory(prev => ({ ...prev, ...Object.fromEntries(ids.map(id => [id, [{ at: '', who: '', text }, ...(prev[id] ?? [])]])) }));
  const edit = (ids: readonly string[], change: TaskPatch, entry?: Phrase) => { setTasks(prev => prev.map(task => (ids.includes(task.id) ? { ...task, ...change } : task))); if (entry) record(ids, entry); };
  const setChecked = (ids: readonly string[], reviewed: boolean) => edit(ids, { reviewed }, reviewed ? CHECKED : ['撤回核对', '確認を取り消し', 'Check removed']);
  const clearFilters = () => { setQuery(''); setDay(0); setFilters(NO_FILTERS); };
  const resetList = () => { setFlipped(new Set()); setPicked(new Set()); };
  const closeInspector = () => { setSheet(false); setAdding(false); };
  /** Below 1040px the inspector is a sheet and has to be raised. Wider screens already show it. */
  const raise = () => { if (!window.matchMedia(WIDE).matches) setSheet(true); };
  const openTask = (id: string) => { setSelectedId(id); setAdding(false); setArrived(null); raise(); };
  const aim = (next: AddTarget) => setTarget(opensOn(next.hallId, next.day) ? next : { ...next, hallId: halls.find(hall => opensOn(hall.id, next.day))?.id ?? next.hallId });
  const openAdd = (next: AddTarget) => { aim(next); setAdding(true); raise(); };
  const addFromHeader = () => { const hall = filters.halls[0] ?? halls[0].id; openAdd({ hallId: hall, day: day || (days.find(item => opensOn(hall, item)) ?? days[0]) }); };
  /** Shows a booth that just gained items. Filters are cleared first, because one of them could be hiding it. */
  const land = (id: string) => { clearFilters(); closeInspector(); setSession(null); setSelectedId(id); setArrived({ id, fresh: true }); };
  const switchScope = (next: Scope) => { setScope(next); clearFilters(); resetList(); closeInspector(); setSession(null); setSelectedId(null); setArrived(null); };
  const openScan = (url: string) => { opener.current = document.activeElement; scans.current += 1; setSession({ id: scans.current, url }); };
  const closeScan = () => { setSession(null); if (opener.current instanceof HTMLElement) opener.current.focus(); };

  const receive = ({ boothCode, items, summary: { selectedCount: count, totalCopies, totalJpy } }: AiImportResult) => {
    const dayPool = day === 0 ? scoped : scoped.filter(task => task.dayNumber === day);
    const booth = dayPool.find(task => task.boothCode === boothCode);
    if (!booth) {
      setSession(null);
      onToast(t(`当前${day === 0 ? '演示范围' : dayText(t, day)}内未找到 ${boothCode}，未写入隐藏日程`, `現在の${day === 0 ? '表示範囲' : dayText(t, day)}に ${boothCode} が見つからないため取り込みを中止しました`, `${boothCode} is not in the current ${day === 0 ? 'scope' : dayText(t, day)}; nothing imported`));
      return;
    }
    const lines = items.map(({ id, title, priceJpy, allocations }): NextgenTaskProductLine => {
      const wanted = Object.entries(allocations).filter(([, qty]) => qty > 0);
      return { id: `scan-${id}`, name: title, unitPriceJpy: priceJpy, requestedQty: wanted.reduce((sum, [, qty]) => sum + qty, 0), clientIds: wanted.map(([client]) => client) };
    });
    setTasks(prev => prev.map(task => (task.id === booth.id ? { ...withLines(task, lines, true), hasOshinagaki: true } : task)));
    record([booth.id], [`AI 识别导入 ${count} 品`, `AI 解析で ${count} 種を取込`, `Imported ${plural(count, 'item')} with AI`]);
    land(booth.id);
    setImports(prev => prev + 1);
    onToast(t(`${boothCode} 已并入 ${count} 品 ${totalCopies} 份，${formatJpy(totalJpy)}`, `${boothCode} に ${count} 種 ${totalCopies} 点を追加、${formatJpy(totalJpy)}`, `${boothCode}: added ${plural(count, 'item')}, ${totalCopies} pcs, ${formatJpy(totalJpy)}`));
  };
  /** A booth that is already listed for that day gains the item. Anything else becomes a new booth. */
  const addTask = (card: NextgenTaskCard) => {
    const known = scoped.find(task => task.boothCode === card.boothCode && task.dayNumber === card.dayNumber);
    const [{ name }, id] = [card.products[0], known?.id ?? card.id];
    setTasks(prev => (known ? prev.map(task => (task.id === id ? withLines(task, card.products) : task)) : [...prev, card]));
    record([id], [`新增 ${name}`, `${name} を追加`, `Added ${name}`]);
    land(id);
    onToast(t(`${card.boothCode} 已加入 ${name}`, `${card.boothCode} に ${name} を追加しました`, `${name} added to ${card.boothCode}`));
  };
  const checkNext = (task: NextgenTaskCard) => {
    if (!task.reviewed) setChecked([task.id], true);
    const rest = ordered.filter(item => !item.reviewed && item.id !== task.id);
    const next = rest.find(item => ordered.indexOf(item) > ordered.indexOf(task)) ?? rest[0];
    if (next) { setSelectedId(next.id); setArrived({ id: next.id, fresh: false }); } else { setSheet(false); onToast(t('当前清单已全部核对', 'このリストはすべて確認済みです', 'Everything in this list is checked')); }
  };
  const moveChosen = (to: number) => {
    const ids = chosen.filter(task => task.dayNumber !== to && opensOn(task.hallId, to)).map(({ id }) => id);
    const closed = chosen.filter(task => !opensOn(task.hallId, to)).length;
    const [zh, ja, en] = closed > 0 ? [`，${closed} 摊的展厅当天不开放，保持原日程`, `。${closed} ブースは当日ホールがないため変更なし`, `. ${closed} kept: hall closed that day`] : ['', '', ''];
    if (ids.length > 0) { edit(ids, { dayNumber: to }, [`改到第 ${to} 日`, `${to}日目へ変更`, `Moved to day ${to}`]); setPicked(new Set()); }
    onToast(t(`${ids.length} 摊改到第 ${to} 日${zh}`, `${ids.length} ブースを${to}日目へ変更${ja}`, `${plural(ids.length, 'booth')} moved to day ${to}${en}`));
  };
  const checkChosen = () => {
    setChecked(chosen.filter(task => !task.reviewed).map(({ id }) => id), true); setPicked(new Set());
    onToast(t(`${chosen.length} 摊已标记核对`, `${chosen.length} ブースを確認済みにしました`, `${plural(chosen.length, 'booth')} marked as checked`));
  };

  /** Counts cover the whole scope, as on the live task page, so they do not shift while filters are being combined. */
  const facetProps = (facet: Facet, options: ReadonlyArray<Omit<FilterOption, 'count'>>) => ({
    t, values: filters[facet], onChange: (values: readonly string[]) => setFilters(prev => ({ ...prev, [facet]: values })),
    options: options.map((option): FilterOption => ({ ...option, count: scoped.filter(task => VALUES_OF[facet](task).includes(option.id)).length })),
  });
  const scopes: ReadonlyArray<readonly [Scope, string]> = [['multi', t('多日多馆', '複数日・複数館', 'Multi-day')], ['dense', t(`${ALL_TASKS.length} 摊`, `${ALL_TASKS.length} ブース`, `${ALL_TASKS.length} booths`)], ['single', t('单日单馆', '1日・1館', 'One day, one hall')]];
  const boothProps = (task: NextgenTaskCard): BoothProps => ({ t, task, review, active: task.id === selected?.id, landed: arrived?.fresh === true && arrived.id === task.id, onOpen: () => openTask(task.id), onCheck: () => setChecked([task.id], !task.reviewed) });
  const foldProps = (id: string): FoldProps => ({ open: isOpen(id), onFold: () => setFlipped(prev => toggled(prev, id)) });
  return (
    <div className="nx-tm">
      <header className="nx-tm-head">
        <div className="nx-seg" role="group" aria-label={t('任务页面', 'タスクのページ', 'Task pages')}><button type="button" aria-pressed="true">{t('任务清单', 'タスク一覧', 'Tasks')}</button><button type="button" onClick={() => onOpenStudio?.('settlement')}>{t('对照结算', '照合・精算', 'Reconcile')}<ArrowRight size={14} aria-hidden="true" /></button></div>
        <button type="button" className="nx-btn nx-tm-review" aria-pressed={review} onClick={() => setReview(!review)}><ClipboardCheck size={16} aria-hidden="true" />{t('核对模式', '確認モード', 'Check mode')}</button>
        <QuietAiQuickBar key={imports} t={t} active={session !== null} onScan={openScan} />
        <div className="nx-tm-tools">
          <button type="button" className="nx-btn" data-quiet="" aria-label={t('客户分享', '依頼者ポータル', 'Client portal')} title={t('客户分享', '依頼者ポータル', 'Client portal')} onClick={() => onToast(t('原型不生成真实链接，正式版在这里管理客户入口', '試作版はリンクを発行しません。製品版ではここで依頼者ポータルを管理します', 'No real links in this prototype. The live page manages client portals here'))}><Link2 size={16} aria-hidden="true" /><span>{t('客户分享', '依頼者ポータル', 'Client portal')}</span></button>
          <button type="button" className="nx-btn" data-quiet="" aria-label={t('Excel 汇出入', 'Excel 入出力', 'Excel import and export')} title={t('Excel 汇出入', 'Excel 入出力', 'Excel import and export')} onClick={() => onToast(t('原型不读写文件，正式版在这里导入导出 Excel', '試作版はファイルを扱いません。製品版ではここで Excel を入出力します', 'No files in this prototype. The live page imports and exports Excel here'))}><FileSpreadsheet size={16} aria-hidden="true" /><span>{t('Excel 汇出入', 'Excel 入出力', 'Excel')}</span></button>
          <button type="button" className="nx-btn nx-btn--primary" disabled={adding} onClick={addFromHeader}><Plus size={16} aria-hidden="true" />{t('添加任务', 'タスク追加', 'Add task')}</button>
        </div>
      </header>
      {review ? (
        <section className="nx-tm-progress nx-enter" aria-label={t('核对进度', '確認の進み具合', 'Check progress')}>
          <p role="status"><b className="nx-mono">{t(`已核对 ${checked} / ${scoped.length} 摊`, `${checked} / ${scoped.length} ブース確認済み`, `${checked} of ${scoped.length} booths checked`)}</b><span>{checked === scoped.length ? t('全部核对完了', 'すべて確認しました', 'All done') : t('点每摊右侧的勾，或在详情里逐摊往下核对', '各ブース右のチェックか、詳細から順に確認できます', 'Tick each booth, or step through them in the details')}</span></p>
          <button type="button" className="nx-btn nx-btn--sm" disabled={ordered.every(task => task.reviewed)} onClick={() => { const next = ordered.find(task => !task.reviewed); if (next) { openTask(next.id); setArrived({ id: next.id, fresh: false }); } }}>{t('从未核对的开始', '未確認から始める', 'Start with unchecked')}</button>
          <span className="nx-ticks" aria-hidden="true" style={{ '--n': Math.max(1, scoped.length) } as CSSProperties}><i data-part="done" style={{ '--v': checked } as CSSProperties} /></span>
        </section>
      ) : null}
      <AiAutofillPanelNext key={session?.id ?? 'idle'} open={session !== null} initialUrl={session?.url} onClose={closeScan} onImport={receive} onToast={onToast} />

      <section className="nx-tsk-bar" aria-label={t('筛选与视图', '絞り込みと表示', 'Filters and view')}>
        <div className="nx-tm-fbar">
          <label className="nx-tsk-search"><Search size={16} aria-hidden="true" /><span className="ux-visually-hidden">{t('搜索任务', 'タスクを検索', 'Search tasks')}</span><input className="nx-input" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t('搜索摊位、社团、商品、备注', 'スペース・サークル・頒布物・メモ', 'Search booth, circle, item or note')} /></label>
          <label className="nx-tm-cell nx-tm-day" data-collapsed={simplified} data-active={day !== 0}>
            <span className="ux-visually-hidden">{t('日程', '日程', 'Day')}</span>
            <select value={day} onChange={event => setDay(Number(event.target.value))}><option value={0}>{t('全部日程', '全日程', 'All days')}</option>{days.map(item => <option key={item} value={item}>{dayText(t, item)}</option>)}</select>
            <CalendarDays size={15} aria-hidden="true" /><ChevronDown size={14} aria-hidden="true" />
          </label>
          <FilterPopover {...facetProps('halls', halls.map(({ id, code }) => ({ id, label: code, lang: 'ja' })))} icon={Building2} label={t('展厅', 'ホール', 'Halls')} allText={t('全部展厅', '全ホール', 'All halls')} searchable collapsed={simplified} />
          <FilterPopover {...facetProps('statuses', STATUS_PICKS.map(([id, text, tone]) => ({ id, label: t(...text), mark: <i className="nx-dot" style={{ '--nx-tone': tone } as CSSProperties} aria-hidden="true" /> })))} icon={CircleDot} label={t('购买状态', '購入状況', 'Status')} allText={t('全部状态', '全状況', 'All statuses')} />
          <FilterPopover {...facetProps('priorities', TIERS.map(tier => ({ id: tier, label: t(`${tier} 级`, `${tier} ランク`, `Tier ${tier}`) })))} icon={Flag} label={t('优先级', '優先度', 'Priority')} allText={t('全部优先级', '全優先度', 'All priorities')} />
          <FilterPopover {...facetProps('clients', NEXTGEN_CLIENTS.map(({ id, name, tone }) => ({ id, label: name, lang: 'ja', mark: <i className="nx-tsk-face" data-runner-tone={tone} lang="ja" aria-hidden="true">{name.charAt(0)}</i> })))} icon={User} label={t('客户', '依頼主', 'Clients')} allText={t('全部客户', '全依頼主', 'All clients')} searchable />
          <button type="button" className="nx-btn nx-btn--icon nx-btn--ghost nx-tm-reset" disabled={!filtering} aria-label={t('清除筛选', '絞り込みを解除', 'Clear filters')} title={filtering ? t('清除筛选', '絞り込みを解除', 'Clear filters') : t('当前没有筛选', '絞り込みなし', 'No active filters')} onClick={clearFilters}><FilterX size={16} aria-hidden="true" /></button>
        </div>
        <div className="nx-tm-head">
          <div className="nx-seg nx-tm-views" role="group" aria-label={t('视图', '表示', 'View')}>{VIEWS.map(([id, Icon, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => { setView(id); resetList(); }}><Icon size={16} aria-hidden="true" />{t(...label)}{id === 'gallery' ? <small className="nx-tsk-ver">v0.7.0</small> : null}</button>)}</div>
          {simplified ? <p className="nx-tsk-fold-note nx-enter">{t(`只有${dayText(t, 1)}和 ${halls[0].code}，日程与展厅筛选已自动收起`, `${dayText(t, 1)}・${halls[0].code} のみのため、日程とホールの絞り込みを省略しています`, `Only ${dayText(t, 1)} and ${halls[0].code}, so the day and hall filters are hidden`)}</p> : null}
          <div className="nx-tsk-pills nx-tm-demo" role="group" aria-label={t('演示规模', 'デモ規模', 'Demo size')}><span aria-hidden="true">{t('演示规模', 'デモ規模', 'Demo size')}</span>{scopes.map(([id, text]) => <button key={id} type="button" className="nx-tsk-pill" aria-pressed={scope === id} onClick={() => switchScope(id)}>{text}</button>)}</div>
        </div>
      </section>

      <div className="nx-tm-split">
        <section ref={list} className="nx-tm-main" aria-labelledby="nx-tm-title" inert={sheet}>
          <div className="nx-tm-list-head">
            <h3 className="nx-panel-title" id="nx-tm-title">{view === 'products' ? t('按商品汇总', '頒布物別の集計', 'Summary by product') : t('任务清单', 'タスク一覧', 'Tasks')}</h3>
            <span className="nx-panel-note nx-mono">{t(`${ordered.length} 摊，${total.items} 品 ${total.qty} 份，${formatJpy(total.jpy)}`, `${ordered.length} ブース・${total.items} 種 ${total.qty} 点・${formatJpy(total.jpy)}`, `${plural(ordered.length, 'booth')}, ${plural(total.items, 'item')}, ${total.qty} pcs, ${formatJpy(total.jpy)}`)}</span>
            {view === 'gallery' || ordered.length === 0 ? null : <button type="button" className="nx-btn nx-btn--sm nx-btn--ghost" onClick={() => setFlipped(new Set(anyOpen === openByDefault ? ordered.map(({ id }) => id) : []))}>{anyOpen ? <ChevronsDownUp size={15} aria-hidden="true" /> : <ChevronsUpDown size={15} aria-hidden="true" />}{anyOpen ? t('全部收起', 'すべて折りたたむ', 'Collapse all') : t('全部展开', 'すべて展開', 'Expand all')}</button>}
          </div>
          {ordered.length === 0 ? <div className="nx-empty"><p>{t('没有符合条件的摊位。', '条件に合うブースはありません。', 'No booths match these filters.')}</p><button type="button" className="nx-btn nx-btn--sm" onClick={clearFilters}>{t('清除筛选', '絞り込みを解除', 'Clear filters')}</button></div> : null}
          {view === 'gallery' ? (
            <ul className="nx-tsk-gallery">{[...ordered].sort((a, b) => TIERS.indexOf(a.priority) - TIERS.indexOf(b.priority)).map(task => <GalleryCard key={task.id} {...boothProps(task)} showDay={!simplified} onField={() => onOpenStudio?.('field', task.boothCode)} />)}</ul>
          ) : groups.map(group => (
            <HallSection key={group.id} t={t} group={group} showDay={!simplified} onAdd={() => openAdd({ day: group.day, hallId: group.hall.id })}>
              {group.tasks.map(task => (view === 'products' ? <ProductGroup key={task.id} {...boothProps(task)} {...foldProps(task.id)} /> : <TaskRow key={task.id} {...boothProps(task)} {...foldProps(task.id)} picked={picked.has(task.id)} onPick={() => setPicked(prev => toggled(prev, task.id))} />))}
            </HallSection>
          ))}
          {view === 'tasks' && chosen.length > 0 ? (
            <div className="nx-tm-batch nx-enter" role="group" aria-label={t('批量操作', '一括操作', 'Bulk actions')}>
              <b role="status">{t(`已选 ${chosen.length} 摊`, `${chosen.length} ブースを選択中`, `${plural(chosen.length, 'booth')} selected`)}</b>
              {chosen.length < ordered.length ? <button type="button" className="nx-btn nx-btn--sm" onClick={() => setPicked(new Set(ordered.map(({ id }) => id)))}>{t(`全选 ${ordered.length} 摊`, `${ordered.length} ブースすべて`, `Select all ${ordered.length}`)}</button> : null}
              {days.length > 1 ? days.map(to => <button key={to} type="button" className="nx-btn nx-btn--sm" disabled={chosen.every(task => task.dayNumber === to)} onClick={() => moveChosen(to)}>{t(`改到第 ${to} 日`, `${to}日目へ`, `Move to day ${to}`)}</button>) : null}
              <button type="button" className="nx-btn nx-btn--sm" onClick={checkChosen}><Check size={15} aria-hidden="true" />{t('标记已核对', '確認済みにする', 'Mark as checked')}</button>
              <button type="button" className="nx-btn nx-btn--sm" onClick={() => setPicked(new Set())}>{t('取消选择', '選択を解除', 'Clear')}</button>
            </div>
          ) : null}
        </section>
        <TaskHubInspector mode={adding ? 'add' : 'detail'} open={sheet} task={selected} tasks={scoped} days={days} halls={halls} target={target} review={review} log={selected ? history[selected.id] ?? [] : []}
          onPatch={(id, change, entry) => edit([id], change, entry)} onTarget={aim} onAdd={addTask} onCheckNext={checkNext} onClose={closeInspector} onOpenField={code => onOpenStudio?.('field', code)} onOpenSettlement={() => onOpenStudio?.('settlement')} onToast={onToast} />
      </div>
    </div>
  );
}
