import './nextgen-lab.css';
import './nextgen-studios-b.css';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent } from 'react';
import { ArrowRight, GalleryVertical, ImagePlus, Link2, Rows3, Search, Sparkles, X } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { AiAutofillPanelNext, ArtMotif, SAMPLE_BOOTH, plural, type AiBoothRef, type AiImportResult } from './AiAutofillPanelNext.tsx';
import { NEXTGEN_CLIENTS, createInitialEventWizard, createInitialHallHeats, createInitialTaskCards } from './nextgen-fixtures.ts';
import { formatJpy, tr } from './nextgen-i18n.ts';
import { filterTaskHubCards, shouldSimplifyDayHallSelectors } from './nextgen-model.ts';
import type { NextgenStudioId, NextgenTaskCard, PriorityTier, TaskViewMode } from './nextgen-types.ts';

export interface TaskHubStudioProps {
  onOpenStudio?: (studio: NextgenStudioId, boothCode?: string) => void;
  onToast: (msg: string) => void;
}

/** zh / ja / en copy, and `tr` bound to the current locale. */
type Phrase = readonly [zh: string, ja: string, en: string];
type Translate = (...phrase: Phrase) => string;
/** Event size the reviewer can switch between; `single` is what triggers the simplified filters. */
type Scope = 'multi' | 'dense' | 'single';
interface ScanSession { id: number; url: string; booth: AiBoothRef }
interface TaskViewProps { t: Translate; tasks: readonly NextgenTaskCard[]; showDay: boolean; landed: string | null; onAi: (task: NextgenTaskCard) => void; onField: (task: NextgenTaskCard) => void }

const ALL = 'ALL';
const TIERS: readonly PriorityTier[] = ['S', 'A', 'B'];
const SAMPLE_URL = 'https://x.com/aotsuki_c109_demo/status/1090012';
const HALLS = createInitialHallHeats();
const { days: DAYS, priorityStyles: PRIORITY_STYLES } = createInitialEventWizard();
const SEED_TASKS = createInitialTaskCards();

/** Filler for the high-load view. Every circle name, booth and figure here is made up. */
const NAME_HEADS = ['朝霧', '灯火', '水鏡', '花筏', '夜半', '銀砂', '遠雷', '若葉', '木漏日', '雪待', '波間'];
const NAME_TAILS = ['工房', '書房', '製作所', '堂', '亭'];
const LANES = [['east-123', '東A'], ['west-12', '西い'], ['east-456', '東B'], ['south-12', '南ソ']] as const;
const PALETTES: ReadonlyArray<NextgenTaskCard['palette']> = ['sky', 'terracotta', 'pine', 'indigo'];
const MOTIFS: ReadonlyArray<NextgenTaskCard['motif']> = ['book', 'acrylic', 'poster', 'goods'];
const LOAD_NOTES: readonly Phrase[] = [
  ['顺路经过再买', '通りがけに購入', 'Buy when passing by'], ['先看品书再定数量', 'お品書きを見て部数を決める', 'Check the menu, then set copies'], ['下午人少再去', '午後に空いてから', 'Go after lunch when it is quieter'],
];
const DENSE_TASKS: readonly NextgenTaskCard[] = [...SEED_TASKS, ...Array.from({ length: 51 }, (_, i): NextgenTaskCard => {
  const [hallId, lane] = LANES[i % LANES.length];
  const [noteZh, noteJa, noteEn] = LOAD_NOTES[i % LOAD_NOTES.length];
  const [itemCount, clientMask] = [1 + ((i * 7) % 6), 1 + ((i * 5) % 15)];
  const totalQty = itemCount + ((i * 5) % 7);
  return {
    id: `load-${i}`, boothCode: `${lane}-${21 + Math.floor(i / 4)}${i % 3 === 0 ? 'b' : 'a'}`, circleName: NAME_HEADS[i % 11] + NAME_TAILS[i % 5], hallId, dayNumber: i % 5 === 4 ? 2 : 1,
    priority: i % 6 === 0 ? 'S' : i % 2 === 0 ? 'A' : 'B', itemCount, totalQty, totalJpy: totalQty * (600 + ((i * 3) % 9) * 200),
    clientIds: NEXTGEN_CLIENTS.filter((_client, bit) => (clientMask >> bit) & 1).map(client => client.id),
    palette: PALETTES[i % 4], motif: MOTIFS[Math.floor(i / 2) % 4], noteZh, noteJa, noteEn, hasOshinagaki: i % 4 !== 3, tags: [],
  };
})];

/** Adds recognised items on top of the booth they belong to. One import per booth, so a repeat scan replaces the earlier one. */
function mergeImports(base: readonly NextgenTaskCard[], imports: readonly AiImportResult[]): NextgenTaskCard[] {
  return base.map(task => {
    const found = imports.find(item => item.boothCode === task.boothCode);
    if (!found) return task;
    const { selectedCount, totalCopies, totalJpy, perClient } = found.summary;
    return {
      ...task, hasOshinagaki: true, itemCount: task.itemCount + selectedCount, totalQty: task.totalQty + totalCopies, totalJpy: task.totalJpy + totalJpy,
      clientIds: NEXTGEN_CLIENTS.filter(({ id }) => task.clientIds.includes(id) || perClient[id]).map(({ id }) => id),
    };
  });
}

function QuickBar({ t, scanId, onScan }: { t: Translate; scanId: number | null; onScan: (source: string) => void }) {
  const [url, setUrl] = useState('');
  const [image, setImage] = useState('');
  const [over, setOver] = useState(false);
  const [missing, setMissing] = useState(false);
  const urlInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const takeFile = (file: File) => {
    const usable = file.type.startsWith('image/');
    setMissing(!usable);
    if (usable) setImage(file.name || t('截图', 'スクリーンショット', 'Screenshot'));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const source = image || url.trim();
    setMissing(!source);
    if (source) onScan(source); else urlInput.current?.focus();
  };
  const onDragOver = (event: DragEvent<HTMLDivElement>) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setOver(true); } };
  const onDrop = (event: DragEvent<HTMLDivElement>) => { setOver(false); const file = event.dataTransfer.files[0]; if (file) { event.preventDefault(); takeFile(file); } };
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => { const file = event.clipboardData.files[0]; if (file) { event.preventDefault(); takeFile(file); } };

  return (
    <form className="nx-tsk-quick" onSubmit={submit}>
      <div className="nx-tsk-capsule" data-over={over} onDragOver={onDragOver} onDragLeave={() => setOver(false)} onDrop={onDrop} onPaste={onPaste}>
        {scanId === null ? null : <i key={scanId} className="nx-tsk-shimmer" aria-hidden="true" />}
        <Link2 size={18} aria-hidden="true" />
        <input ref={urlInput} className="nx-tsk-url" type="text" inputMode="url" autoComplete="off" spellCheck={false} value={url} onChange={event => { setUrl(event.target.value); setMissing(false); }}
          aria-label={t('品书链接', 'お品書きのリンク', 'Menu link')} placeholder={t('贴入 X / Pixiv / 摊主品书链接或拖拽品书图…', 'X / Pixiv / お品書きのリンクを貼るか画像をドロップ…', 'Paste an X, Pixiv or menu link, or drop an image…')} />
        {image ? (
          <button type="button" className="nx-tsk-file" aria-label={t(`移除图片 ${image}`, `画像 ${image} を外す`, `Remove image ${image}`)} onClick={() => setImage('')}><span>{image}</span><X size={14} aria-hidden="true" /></button>
        ) : (
          <button type="button" className="nx-tsk-upload" aria-label={t('上传品书图', 'お品書き画像を選択', 'Upload a menu image')} title={t('上传品书图', 'お品書き画像を選択', 'Upload a menu image')} onClick={() => fileInput.current?.click()}><ImagePlus size={19} aria-hidden="true" /></button>
        )}
        <input ref={fileInput} type="file" accept="image/*" hidden onChange={event => { const file = event.target.files?.[0]; if (file) takeFile(file); event.target.value = ''; }} />
      </div>
      <button type="submit" className="nx-btn nx-btn--spark nx-tsk-scan"><Sparkles size={17} aria-hidden="true" />{t('AI 识别品书', 'AI で解析', 'Scan with AI')}</button>
      <div className="nx-tsk-quick-foot" data-warn={missing}>
        <span role="status">{missing ? t('先贴一个链接，或选一张品书图片', '先にリンクを貼るか、画像を選んでください', 'Paste a link or choose an image first') : t('没有现成的品书？', 'お試しはこちら', 'Nothing at hand?')}</span>
        <button type="button" className="nx-tsk-sample" onClick={() => { setUrl(SAMPLE_URL); setImage(''); setMissing(false); onScan(SAMPLE_URL); }}>{t('用样例链接试一次', 'サンプルのリンクで解析', 'Try the sample link')}<ArrowRight size={14} aria-hidden="true" /></button>
      </div>
    </form>
  );
}

function Pills<T extends string | number>({ label, options, value, onPick }: { label: string; options: ReadonlyArray<readonly [id: T, text: string]>; value: T; onPick: (id: T) => void }) {
  return (
    <div className="nx-tsk-pills" role="group" aria-label={label}>
      <span aria-hidden="true">{label}</span>
      {options.map(([id, text]) => <button key={id} type="button" className="nx-tsk-pill" aria-pressed={id === value} onClick={() => onPick(id)}>{text}</button>)}
    </div>
  );
}

function PriorityMark({ t, tier }: { t: Translate; tier: PriorityTier }) {
  const style = PRIORITY_STYLES.find(item => item.tier === tier);
  return <span className="nx-prio" data-variant={style?.styleVariant ?? 'outline-tag'} title={style ? t(style.labelZh, style.labelJa, style.labelEn) : tier}>{tier}</span>;
}

function TaskActions({ t, task, onAi, onField }: Pick<TaskViewProps, 't' | 'onAi' | 'onField'> & { task: NextgenTaskCard }) {
  const [ai, field] = [t('AI 补录', 'AI 追加', 'AI add'), t('进入现场', '現地へ', 'Open field')];
  return (
    <div className="nx-tsk-acts">
      <button type="button" className="nx-btn nx-btn--sm" aria-label={`${ai} ${task.boothCode}`} onClick={() => onAi(task)}><Sparkles size={15} aria-hidden="true" /><span>{ai}</span></button>
      <button type="button" className="nx-btn nx-btn--sm nx-btn--ghost" aria-label={`${field} ${task.boothCode}`} onClick={() => onField(task)}><span>{field}</span><ArrowRight size={15} aria-hidden="true" /></button>
    </div>
  );
}

const dayText = (t: Translate, day: number) => t(`第 ${day} 日`, `${day}日目`, `Day ${day}`);
const clientsOf = (task: NextgenTaskCard) => NEXTGEN_CLIENTS.filter(client => task.clientIds.includes(client.id));

function Workbench({ t, tasks, showDay, landed, onAi, onField }: TaskViewProps) {
  return (
    <table className="nx-tsk-table">
      <thead>
        <tr>
          <th scope="col"><span className="ux-visually-hidden">{t('优先级', '優先度', 'Priority')}</span></th><th scope="col">{t('摊位', 'スペース', 'Booth')}</th><th scope="col">{t('社团', 'サークル', 'Circle')}</th>
          <th scope="col">{t('客户与品书', '依頼主・お品書き', 'Clients and menu')}</th><th scope="col" data-num="">{t('件 / 份', '種 / 点', 'Items / pcs')}</th><th scope="col" data-num="">{t('小计', '小計', 'Subtotal')}</th>
          <th scope="col"><span className="ux-visually-hidden">{t('操作', '操作', 'Actions')}</span></th>
        </tr>
      </thead>
      <tbody>
        {tasks.map(task => {
          const isNew = task.boothCode === landed;
          const clients = clientsOf(task);
          return (
            <tr key={task.id} className="nx-tsk-row" data-landed={isNew} tabIndex={-1}>
              <td data-cell="prio"><PriorityMark t={t} tier={task.priority} /></td>
              <th scope="row" data-cell="booth" className="nx-mono" lang="ja">{task.boothCode}</th>
              <td data-cell="circle"><strong lang="ja">{task.circleName}</strong>{showDay ? <small>{dayText(t, task.dayNumber)}</small> : null}</td>
              <td data-cell="who">
                <span className="nx-tsk-faces" role="img" lang="ja" aria-label={clients.map(client => client.name).join('、')}>{clients.map(({ id, name, tone }) => <i key={id} className="nx-tsk-face" data-runner-tone={tone} title={name}>{name.charAt(0)}</i>)}</span>
                {task.hasOshinagaki ? <span className="nx-badge" data-tone="ok">{t('品书', 'お品書き', 'Menu')}</span> : null}
              </td>
              <td data-cell="count" data-num="" className="nx-mono"><b>{task.itemCount}</b> / {task.totalQty}</td>
              <td data-cell="sum" data-num="" className="nx-mono"><b key={task.totalJpy} data-flash={isNew ? '' : undefined}>{formatJpy(task.totalJpy)}</b></td>
              <td data-cell="acts"><TaskActions t={t} task={task} onAi={onAi} onField={onField} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Printed-menu cover for the gallery. Booths without a menu get an empty frame that a scan fills in. */
function BoothPoster({ t, task }: { t: Translate; task: NextgenTaskCard }) {
  const { palette, motif, circleName, boothCode, hasOshinagaki } = task;
  if (!hasOshinagaki) {
    return (
      <div className="nx-tsk-blank">
        <svg className="nx-art" data-palette={palette} viewBox="-80 -80 160 160" aria-hidden="true"><ArtMotif kind={motif} /></svg>
        <span>{t('还没有品书图', 'お品書き未登録', 'No menu yet')}</span>
      </div>
    );
  }
  return (
    <svg className="nx-art nx-tsk-poster" data-palette={palette} viewBox="0 0 320 400" lang="ja" role="img" aria-label={t(`${circleName} 品书示意图`, `${circleName} お品書きイメージ`, `${circleName} menu illustration`)}>
      <rect className="nx-art-ground" width={320} height={400} />
      <rect className="nx-art-tile" width={320} height={274} />
      <circle className="nx-art-soft" cx={240} cy={92} r={132} opacity={0.6} />
      <path className="nx-art-soft" d="M0 214C52 190 96 232 160 214S268 190 320 206V274H0Z" />
      <path className="nx-art-mid" d="M0 244C64 218 116 262 184 242S284 226 320 238V274H0Z" opacity={0.55} />
      <g transform="translate(160 142) scale(1.86)"><ArtMotif kind={motif} /></g>
      <text className="nx-art-type" x={22} y={317} fontSize={30}>{circleName}</text>
      <text className="nx-art-type" x={22} y={342} fontSize={14}>C109 お品書き</text>
      <path className="nx-art-line" d="M22 364H138M22 380H96" opacity={0.4} />
      <rect className="nx-art-deep" x={204} y={350} width={96} height={32} rx={7} />
      <text className="nx-art-type nx-art-on" x={252} y={371} fontSize={15} textAnchor="middle">{boothCode}</text>
    </svg>
  );
}

function Gallery({ t, tasks, showDay, landed, onAi, onField }: TaskViewProps) {
  return (
    <ul className="nx-tsk-gallery">
      {tasks.map(task => (
        <li key={task.id} className="nx-tsk-card" data-tier={task.priority} data-landed={task.boothCode === landed} tabIndex={-1}>
          <BoothPoster t={t} task={task} />
          <div className="nx-tsk-card-body">
            <p className="nx-tsk-card-top"><PriorityMark t={t} tier={task.priority} /><b className="nx-mono" lang="ja">{task.boothCode}</b>{showDay ? <span>{dayText(t, task.dayNumber)}</span> : null}</p>
            <h4 lang="ja">{task.circleName}</h4>
            <p className="nx-tsk-card-note">{t(task.noteZh, task.noteJa, task.noteEn)}</p>
            <p className="nx-tsk-card-sum nx-mono"><b key={task.totalJpy} data-flash={task.boothCode === landed ? '' : undefined}>{formatJpy(task.totalJpy)}</b><span>{t(`${task.itemCount} 件，共 ${task.totalQty} 份`, `${task.itemCount} 種・計 ${task.totalQty} 点`, `${plural(task.itemCount, 'item')}, ${task.totalQty} pcs`)}</span></p>
            <ul className="nx-tsk-clients" aria-label={t('委托客户', '依頼主', 'Clients')}>{clientsOf(task).map(({ id, name, tone }) => <li key={id} data-runner-tone={tone} lang="ja"><i className="nx-tsk-face" aria-hidden="true">{name.charAt(0)}</i>{name}</li>)}</ul>
            <TaskActions t={t} task={task} onAi={onAi} onField={onField} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function TaskHubStudio({ onOpenStudio, onToast }: TaskHubStudioProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [scope, setScope] = useState<Scope>('multi');
  const [view, setView] = useState<TaskViewMode>('workbench');
  const [query, setQuery] = useState('');
  const [hallId, setHallId] = useState<string>(ALL);
  const [day, setDay] = useState(0); // 0 shows every day
  const [priority, setPriority] = useState<PriorityTier | typeof ALL>(ALL);
  const [imports, setImports] = useState<readonly AiImportResult[]>([]);
  const [session, setSession] = useState<ScanSession | null>(null);
  const [landed, setLanded] = useState<{ boothCode: string } | null>(null);
  const list = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const scans = useRef(0);

  const halls = scope === 'single' ? HALLS.slice(0, 1) : HALLS;
  const days = scope === 'single' ? DAYS.slice(0, 1) : DAYS;
  const simplified = shouldSimplifyDayHallSelectors(days.length, halls.length);
  const tasks = useMemo(() => mergeImports(scope === 'dense' ? DENSE_TASKS : SEED_TASKS, imports)
    .filter(task => scope !== 'single' || (task.hallId === HALLS[0].id && task.dayNumber === DAYS[0].dayNumber))
    .sort((a, b) => TIERS.indexOf(a.priority) - TIERS.indexOf(b.priority)), [scope, imports]);
  const shown = filterTaskHubCards(tasks, { query, hallId, priority }).filter(task => day === 0 || task.dayNumber === day);
  const total = shown.reduce((sum, task) => ({ qty: sum.qty + task.totalQty, jpy: sum.jpy + task.totalJpy }), { qty: 0, jpy: 0 });

  // Bring the booth that just received an import into view and hand it the keyboard focus the closed panel held.
  useEffect(() => {
    const target = landed ? list.current?.querySelector<HTMLElement>('[data-landed="true"]') : null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'center' });
  }, [landed]);

  const clearFilters = () => { setQuery(''); setHallId(ALL); setDay(0); setPriority(ALL); };
  /** Also ends an open scan: its booth may not exist in the next demo size. */
  const switchScope = (next: Scope) => { setScope(next); setLanded(null); setSession(null); clearFilters(); };
  const openScan = (url: string, booth: AiBoothRef = SAMPLE_BOOTH) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    scans.current += 1;
    setSession({ id: scans.current, url, booth });
  };
  const closeScan = () => { setSession(null); opener.current?.focus(); };
  const receive = (result: AiImportResult) => {
    const { boothCode, summary: { selectedCount: count, totalCopies, totalJpy } } = result;
    setImports(prev => [...prev.filter(item => item.boothCode !== boothCode), result]);
    clearFilters(); // a leftover filter could hide the booth that was just updated
    setSession(null);
    setLanded({ boothCode });
    onToast(t(`${boothCode} 已并入 ${count} 件 ${totalCopies} 份，${formatJpy(totalJpy)}`, `${boothCode} に ${count} 種 ${totalCopies} 点を追加、${formatJpy(totalJpy)}`, `${boothCode}: added ${plural(count, 'item')}, ${totalCopies} pcs, ${formatJpy(totalJpy)}`));
  };

  const viewProps: TaskViewProps = {
    t, tasks: shown, showDay: !simplified, landed: landed?.boothCode ?? null,
    onAi: ({ boothCode, circleName }) => openScan('', { boothCode, circleName }),
    onField: task => onOpenStudio?.('field', task.boothCode),
  };
  return (
    <div className="nx-tsk">
      <QuickBar t={t} scanId={session?.id ?? null} onScan={openScan} />
      <AiAutofillPanelNext key={session?.id ?? 'idle'} open={session !== null} initialUrl={session?.url} booth={session?.booth} onClose={closeScan} onImport={receive} onToast={onToast} />

      <section className="nx-tsk-bar" aria-label={t('筛选与视图', '絞り込みと表示', 'Filters and view')}>
        <div className="nx-tsk-bar-top">
          <label className="nx-tsk-search">
            <Search size={16} aria-hidden="true" /><span className="ux-visually-hidden">{t('搜索任务', 'タスクを検索', 'Search tasks')}</span>
            <input className="nx-input" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t('搜索摊位、社团、备注', 'スペース・サークル・メモを検索', 'Search booth, circle or note')} />
          </label>
          <div className="nx-seg" role="group" aria-label={t('视图', '表示', 'View')}>
            <button type="button" aria-pressed={view === 'workbench'} onClick={() => setView('workbench')}><Rows3 size={16} aria-hidden="true" />{t('紧凑工作台', '一覧ワークベンチ', 'Workbench')}</button>
            <button type="button" aria-pressed={view === 'gallery'} onClick={() => setView('gallery')}><GalleryVertical size={16} aria-hidden="true" />{t('大图纵览', '大判ギャラリー', 'Gallery View')}<small className="nx-tsk-ver">v0.7.0</small></button>
          </div>
        </div>
        <div className="nx-tsk-fold" data-collapsed={simplified}>
          <div>
            <Pills label={t('日程', '日程', 'Day')} value={day} onPick={setDay} options={[[0, t('全部', 'すべて', 'All')], ...days.map(item => [item.dayNumber, dayText(t, item.dayNumber)] as const)]} />
            <Pills label={t('展厅', 'ホール', 'Hall')} value={hallId} onPick={setHallId} options={[[ALL, t('全部', 'すべて', 'All')], ...halls.map(item => [item.id, item.code] as const)]} />
          </div>
        </div>
        <div className="nx-tsk-bar-low">
          <Pills label={t('优先级', '優先度', 'Priority')} value={priority} onPick={setPriority} options={[[ALL, t('全部', 'すべて', 'All')], ...TIERS.map(tier => [tier, tier] as const)]} />
          <Pills label={t('演示规模', 'デモ規模', 'Demo size')} value={scope} onPick={switchScope} options={[['multi', t('多日多馆', '複数日・複数館', 'Multi-day')], ['dense', t(`${DENSE_TASKS.length} 摊`, `${DENSE_TASKS.length} ブース`, `${DENSE_TASKS.length} booths`)], ['single', t('单日单馆', '1日・1館', 'One day, one hall')]]} />
        </div>
        {simplified ? <p className="nx-tsk-fold-note nx-enter">{t(`只有${dayText(t, 1)}和 ${halls[0].code}，日程与展厅筛选已自动收起`, `${dayText(t, 1)}・${halls[0].code} のみのため、日程とホールの絞り込みを省略しています`, `Only ${dayText(t, 1)} and ${halls[0].code}, so the day and hall filters are hidden`)}</p> : null}
      </section>

      <section ref={list} className="nx-tsk-list" aria-labelledby="nx-tsk-list-title">
        <div className="nx-panel-head">
          <h3 className="nx-panel-title" id="nx-tsk-list-title">{t('任务清单', 'タスク一覧', 'Tasks')}</h3>
          <span className="nx-panel-note nx-mono">{t(`${shown.length} 摊，${total.qty} 份，${formatJpy(total.jpy)}`, `${shown.length} ブース・${total.qty} 点・${formatJpy(total.jpy)}`, `${plural(shown.length, 'booth')}, ${total.qty} pcs, ${formatJpy(total.jpy)}`)}</span>
        </div>
        {shown.length === 0 ? (
          <div className="nx-empty"><p>{t('没有符合条件的摊位。', '条件に合うブースはありません。', 'No booths match these filters.')}</p><button type="button" className="nx-btn nx-btn--sm" onClick={clearFilters}>{t('清除筛选', '絞り込みを解除', 'Clear filters')}</button></div>
        ) : view === 'workbench' ? <Workbench {...viewProps} /> : <Gallery {...viewProps} />}
      </section>
    </div>
  );
}
