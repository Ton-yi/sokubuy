import './nextgen-lab.css';
import './nextgen-studios-b.css';
import './nextgen-studios-c.css';
import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, Check, ImagePlus, Minus, Plus, SendHorizontal, X } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { ArtMotif, plural } from './AiAutofillPanelNext.tsx';
import { NEXTGEN_CLIENTS, createInitialEventWizard, createInitialHallHeats, createInitialRunners } from './nextgen-fixtures.ts';
import { formatJpy, tr } from './nextgen-i18n.ts';
import type { NextgenHallHeat, NextgenTaskCard, PriorityTier } from './nextgen-types.ts';

/* ---------- Vocabulary shared with TaskHubStudio ---------- */
/** zh / ja / en copy, and `tr` bound to the current locale. */
export type Phrase = readonly [zh: string, ja: string, en: string];
export type Translate = (...phrase: Phrase) => string;
export type TaskPatch = Partial<NextgenTaskCard>;
/** An empty `who` is the person using the page, an empty `at` is a moment ago. */
export interface LogEntry { at: string; who: string; text: Phrase }
export interface AddTarget { day: number; hallId: string }
type Status = NextgenTaskCard['purchaseStatus'];

export const HALLS = createInitialHallHeats();
export const { days: DAYS } = createInitialEventWizard();
export const TIERS: readonly PriorityTier[] = ['S', 'A', 'B'];
/** From here up the inspector sits beside the list. Below it, it is a sheet over the list. Same value in nextgen-studios-c.css. */
export const WIDE = '(min-width: 1040px)';
export const CHECKED: Phrase = ['标记为已核对', '確認済みにしました', 'Marked as checked'];
const RUNNERS = createInitialRunners();
const STATUSES: readonly Status[] = ['pending', 'bought', 'partial', 'soldout'];
const STATUS_TEXT: Record<Status, Phrase> = { pending: ['待买', '未購入', 'To buy'], bought: ['已买', '購入済', 'Bought'], partial: ['少买', '一部', 'Short'], soldout: ['无货', '完売', 'Sold out'] };
const STATUS_TONE: Record<Status, string | undefined> = { pending: undefined, bought: 'ok', partial: 'warn', soldout: 'danger' };

export const priorityVariant = (tier: PriorityTier) => (tier === 'S' ? 'solid-ink' : tier === 'A' ? 'soft-pill' : 'outline-tag');
export const dayText = (t: Translate, day: number) => t(`第 ${day} 日`, `${day}日目`, `Day ${day}`);
export const countText = (t: Translate, { itemCount, totalQty }: NextgenTaskCard) => t(`${itemCount} 品 ${totalQty} 份`, `${itemCount} 種 ${totalQty} 点`, `${plural(itemCount, 'item')}, ${totalQty} pcs`);
export const clientsOf = ({ clientIds }: { clientIds: readonly string[] }) => NEXTGEN_CLIENTS.filter(({ id }) => clientIds.includes(id));
/** A hall without a map on a given day cannot take tasks for it. */
export const opensOn = (hallId: string, day: number) => DAYS.some(({ dayNumber, halls }) => dayNumber === day && halls.includes(HALLS.find(({ id }) => id === hallId)?.code ?? ''));

/** Booth figures always come from the product lines, so the list, the product view and the inspector cannot disagree. */
export function withTotals(task: NextgenTaskCard): NextgenTaskCard {
  const { products } = task;
  const clientIds = NEXTGEN_CLIENTS.filter(({ id }) => products.some(line => line.clientIds.includes(id))).map(({ id }) => id);
  return { ...task, clientIds, itemCount: products.length, totalQty: products.reduce((sum, line) => sum + line.requestedQty, 0), totalJpy: products.reduce((sum, line) => sum + line.requestedQty * line.unitPriceJpy, 0) };
}

const statusEntry = (status: Status): Phrase => { const [zh, ja, en] = STATUS_TEXT[status]; return [`购买状态改为「${zh}」`, `購入状態を「${ja}」に変更`, `Status set to ${en}`]; };
const runnerEntry = (name: string | null): Phrase => (name ? [`指派给 ${name}`, `担当を ${name} に設定`, `Assigned to ${name}`] : ['取消指派', '担当を解除', 'Unassigned']);

/** What happened to a booth before this page was opened, newest first. */
export function seedLog({ products: { length }, assigneeName, reviewed, purchaseStatus }: NextgenTaskCard): LogEntry[] {
  return [
    ...(purchaseStatus === 'pending' ? [] : [{ at: '12/30 10:31', who: assigneeName ?? 'ミナ', text: statusEntry(purchaseStatus) }]),
    ...(reviewed ? [{ at: '12/22 22:18', who: 'カナ', text: CHECKED }] : []),
    ...(assigneeName ? [{ at: '12/21 09:40', who: 'ミナ', text: runnerEntry(assigneeName) }] : []),
    { at: '12/20 21:04', who: 'ミナ', text: [`新建任务，共 ${length} 品`, `タスクを作成、${length} 種`, `Created with ${plural(length, 'item')}`] },
  ];
}

export function PriorityMark({ tier }: { tier: PriorityTier }) { return <span className="nx-prio" data-variant={priorityVariant(tier)}>{tier}</span>; }
export function StatusBadge({ t, status }: { t: Translate; status: Status }) { return <span className="nx-badge" data-tone={STATUS_TONE[status]}>{t(...STATUS_TEXT[status])}</span>; }
export function Faces({ clientIds }: { clientIds: readonly string[] }) {
  const clients = clientsOf({ clientIds });
  return <span className="nx-tsk-faces" role="img" lang="ja" aria-label={clients.map(({ name }) => name).join('、')}>{clients.map(({ id, name, tone }) => <i key={id} className="nx-tsk-face" data-runner-tone={tone} title={name}>{name.charAt(0)}</i>)}</span>;
}

/** Printed-menu cover. Booths without a menu get an empty frame. */
export function BoothPoster({ t, task }: { t: Translate; task: NextgenTaskCard }) {
  const { palette, motif, circleName, boothCode } = task;
  if (!task.hasOshinagaki) return <div className="nx-tsk-blank"><svg className="nx-art" data-palette={palette} viewBox="-80 -80 160 160" aria-hidden="true"><ArtMotif kind={motif} /></svg><span>{t('还没有品书图', 'お品書き未登録', 'No menu yet')}</span></div>;
  return (
    <svg className="nx-art nx-tsk-poster" data-palette={palette} viewBox="0 0 320 400" lang="ja" role="img" aria-label={t(`${circleName} 品书示意图`, `${circleName} お品書きイメージ`, `${circleName} menu illustration`)}>
      <rect className="nx-art-ground" width={320} height={400} /><rect className="nx-art-tile" width={320} height={274} />
      <circle className="nx-art-soft" cx={240} cy={92} r={132} opacity={0.6} />
      <path className="nx-art-soft" d="M0 214C52 190 96 232 160 214S268 190 320 206V274H0Z" /><path className="nx-art-mid" d="M0 244C64 218 116 262 184 242S284 226 320 238V274H0Z" opacity={0.55} />
      <g transform="translate(160 142) scale(1.86)"><ArtMotif kind={motif} /></g><text className="nx-art-type" x={22} y={317} fontSize={30}>{circleName}</text><text className="nx-art-type" x={22} y={342} fontSize={14}>C109 お品書き</text>
      <path className="nx-art-line" d="M22 364H138M22 380H96" opacity={0.4} /><rect className="nx-art-deep" x={204} y={350} width={96} height={32} rx={7} />
      <text className="nx-art-type nx-art-on" x={252} y={371} fontSize={15} textAnchor="middle">{boothCode}</text>
    </svg>
  );
}

/* ---------- Form pieces ---------- */
function Field({ label, group = false, children }: { label: string; group?: boolean; children: ReactNode }) {
  return group ? <div className="nx-tm-field" role="group" aria-label={label}><span aria-hidden="true">{label}</span>{children}</div> : <label className="nx-tm-field"><span>{label}</span>{children}</label>;
}
function Choice<T extends string | number>({ value, options, onPick }: { value: T; options: ReadonlyArray<readonly [id: T, text: string, disabled?: boolean]>; onPick: (id: T) => void }) {
  return <div className="nx-seg nx-tm-choice">{options.map(([id, text, disabled = false]) => <button key={id} type="button" aria-pressed={id === value} disabled={disabled} onClick={() => { if (id !== value) onPick(id); }}>{text}</button>)}</div>;
}

interface NewTask { code: string; circle: string; product: string; price: string; qty: number; clientIds: readonly string[]; priority: PriorityTier }
const EMPTY_TASK: NewTask = { code: '', circle: '', product: '', price: '', qty: 1, clientIds: [], priority: 'A' };
const BOOTH_CODE = /^[^\s-]{2,}-\d{1,3}(?:ab|[ab])?$/;
const hallMark = (hallId: string) => HALLS.find(({ id }) => id === hallId)?.code.charAt(0) ?? '';
/** Takes 東A-12a, A-12A or full-width input alike and returns the code with its hall in front. */
const fullCode = (hallId: string, raw: string) => hallMark(hallId) + raw.normalize('NFKC').trim().replace(/^[東西南北]/, '').replace(/(\d)([AB]+)$/, (_all, num: string, half: string) => num + half.toLowerCase());

function AddForm({ t, draft, target, days, halls, tasks, onDraft, onTarget, onAdd }: { t: Translate; draft: NewTask; onDraft: (next: NewTask) => void } & Pick<TaskHubInspectorProps, 'target' | 'days' | 'halls' | 'tasks' | 'onTarget' | 'onAdd'>) {
  const [tried, setTried] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const { product, price, qty, clientIds, priority } = draft;
  const boothCode = fullCode(target.hallId, draft.code);
  const known = tasks.find(task => task.boothCode === boothCode && task.dayNumber === target.day);
  const circle = known?.circleName ?? draft.circle;
  const problem: { field: string; text: Phrase } | null = !BOOTH_CODE.test(boothCode) ? { field: 'code', text: ['摊位号写成 A-12a 这样', 'スペースは A-12a の形で入力してください', 'Write the booth as A-12a'] }
    : !circle.trim() ? { field: 'circle', text: ['填一下社团名', 'サークル名を入力してください', 'Enter the circle name'] }
      : !product.trim() ? { field: 'product', text: ['填一下要买的商品', '頒布物名を入力してください', 'Enter the item to buy'] }
        : price === '' ? { field: 'price', text: ['填一下单价，免费品填 0', '単価を入力してください。無配は 0', 'Enter the unit price, or 0 if it is free'] }
          : clientIds.length === 0 ? { field: 'clients', text: ['至少选一位客户', '依頼主を1名以上選んでください', 'Pick at least one client'] } : null;
  const set = (change: Partial<NewTask>) => onDraft({ ...draft, ...change });
  const invalid = (field: string) => (tried && problem?.field === field ? true : undefined);

  // The button that opens this form can be far above or below it. On phones the sheet takes the focus, so no keyboard pops up.
  useEffect(() => {
    if (!window.matchMedia(WIDE).matches) return;
    codeInput.current?.focus({ preventScroll: true });
    codeInput.current?.closest('.nx-tm-pane')?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, []);
  /** Everyone picked gets at least one copy. */
  const toggleClient = (id: string) => { const next = clientIds.includes(id) ? clientIds.filter(item => item !== id) : [...clientIds, id]; set({ clientIds: next, qty: Math.max(qty, next.length) }); };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTried(true);
    if (problem) { const field = event.currentTarget.elements.namedItem(problem.field); if (field instanceof HTMLElement) field.focus(); return; }
    const stamp = Date.now();
    onAdd(withTotals({
      id: `add-${stamp}`, boothCode, circleName: circle.trim(), hallId: target.hallId, dayNumber: target.day, priority, purchaseStatus: 'pending', assigneeName: null, reviewed: false, itemCount: 0, totalQty: 0, totalJpy: 0, clientIds: [],
      palette: 'sky', motif: 'book', noteZh: '', noteJa: '', noteEn: '', hasOshinagaki: false, tags: [], products: [{ id: `line-${stamp}`, name: product.trim(), unitPriceJpy: Number(price), requestedQty: qty, clientIds: [...clientIds] }],
    }));
  };

  return (
    <form className="nx-tm-panel" noValidate onSubmit={submit}>
      {days.length > 1 ? <Field group label={t('日程', '日程', 'Day')}><Choice value={target.day} options={days.map(day => [day, dayText(t, day)] as const)} onPick={day => onTarget({ ...target, day })} /></Field> : null}
      <Field label={t('展厅', 'ホール', 'Hall')}><select className="nx-input" value={target.hallId} onChange={event => onTarget({ ...target, hallId: event.target.value })}>{halls.filter(hall => opensOn(hall.id, target.day)).map(({ id, code }) => <option key={id} value={id}>{code}</option>)}</select></Field>
      <Field label={t('摊位', 'スペース', 'Booth')}><span className="nx-tm-prefix"><i lang="ja" aria-hidden="true">{hallMark(target.hallId)}</i><input ref={codeInput} name="code" className="nx-input" autoComplete="off" spellCheck={false} placeholder="A-12a" value={draft.code} aria-invalid={invalid('code')} onChange={event => set({ code: event.target.value })} /></span></Field>
      {known ? <p className="nx-panel-note">{t(`${boothCode} 已在清单里，商品会并到这一摊`, `${boothCode} は登録済みのため、このブースに追加します`, `${boothCode} is already listed. The item joins that booth`)}</p> : null}
      <Field label={t('社团', 'サークル', 'Circle')}><input name="circle" className="nx-input" autoComplete="off" value={circle} readOnly={Boolean(known)} aria-invalid={invalid('circle')} onChange={event => set({ circle: event.target.value })} /></Field>
      <Field label={t('商品', '頒布物', 'Item')}><input name="product" className="nx-input" autoComplete="off" placeholder={t('新刊套组', '新刊セット', 'New book set')} value={product} aria-invalid={invalid('product')} onChange={event => set({ product: event.target.value })} /></Field>
      <Field label={t('单价', '単価', 'Unit price')}><input name="price" className="nx-input nx-mono" inputMode="numeric" autoComplete="off" placeholder="1000" value={price} aria-invalid={invalid('price')} onChange={event => set({ price: event.target.value.normalize('NFKC').replace(/\D/g, '').slice(0, 6) })} /></Field>
      <Field group label={t('客户', '依頼主', 'Clients')}><div className="nx-tm-pick">{NEXTGEN_CLIENTS.map(({ id, name, tone }, index) => <button key={id} type="button" name={index === 0 ? 'clients' : undefined} lang="ja" data-runner-tone={tone} aria-pressed={clientIds.includes(id)} onClick={() => toggleClient(id)}>{name}</button>)}</div></Field>
      <Field group label={t('份数', '点数', 'Copies')}><div className="nx-fld-step">
        <button type="button" className="nx-btn nx-btn--icon" disabled={qty <= Math.max(1, clientIds.length)} aria-label={t('减一份', '1点減らす', 'One less')} onClick={() => set({ qty: qty - 1 })}><Minus size={16} aria-hidden="true" /></button>
        <output>{qty}</output>
        <button type="button" className="nx-btn nx-btn--icon" disabled={qty >= 99} aria-label={t('加一份', '1点増やす', 'One more')} onClick={() => set({ qty: qty + 1 })}><Plus size={16} aria-hidden="true" /></button>
      </div></Field>
      {known ? null : <Field group label={t('优先级', '優先度', 'Priority')}><Choice value={priority} options={TIERS.map(tier => [tier, tier] as const)} onPick={tier => set({ priority: tier })} /></Field>}
      {tried && problem ? <p className="nx-tm-alert" role="alert">{t(...problem.text)}</p> : null}
      <button type="submit" className="nx-btn nx-btn--primary"><Plus size={16} aria-hidden="true" />{t('加入清单', 'リストに追加', 'Add to list')}<span className="nx-mono">{formatJpy(qty * Number(price))}</span></button>
    </form>
  );
}

/* ---------- Booth detail: edit, comments, log ---------- */
type DetailTab = 'edit' | 'comments' | 'log';
/** A picture without a url is the booth's own drawn menu. */
interface Picture { name: string; url: string | null }
interface Remark extends LogEntry { picture?: Picture | null }
interface Draft { text: string; picture: Picture | null }
const EMPTY_DRAFT: Draft = { text: '', picture: null };
const TABS: ReadonlyArray<readonly [DetailTab, Phrase]> = [['edit', ['编辑', '編集', 'Edit']], ['comments', ['讨论', 'コメント', 'Comments']], ['log', ['日志', '履歴', 'Log']]];
const THREADS: Partial<Record<string, readonly Remark[]>> = {
  't-1': [
    { at: '12/21 20:14', who: 'ミナ', text: ['套组每单限 2 份，5 套要排 3 次，我可以过去排一次。', 'セットは1会計2限なので、5セットだと3会計。1回は私が並びます。', 'Sets are limited to 2 per order, so 5 sets means 3 orders. I can take one.'] },
    { at: '12/21 20:31', who: 'アキラ', text: ['好。最新品书贴在这里，挂画放最后买。', '了解。最新のお品書きです。タペストリーは最後に回します。', 'Got it. Latest menu attached. I will leave the tapestry for last.'], picture: { name: 'お品書き', url: null } },
  ],
  't-2': [{ at: '12/30 10:21', who: 'カナ', text: ['画集和文件夹都买到了，纸袋完好。', '画集とクリアファイルを確保。紙袋もきれいです。', 'Got the artbook and the clear files. The bag is in good shape.'] }],
  't-3': [{ at: '12/30 10:33', who: 'レン', text: ['色纸 10:45 补货，我先跑旁边的摊位再回来。', '色紙は10:45補充とのこと。先に近くを回ってから戻ります。', 'Shikishi restock at 10:45. I will cover nearby booths and come back.'] }],
  't-4': [{ at: '12/22 19:05', who: 'ミナ', text: ['预约本报「田中」的名字取。', '取り置きは「田中」の名前で受け取れます。', 'The reserved copy is under the name Tanaka.'] }],
};
const nameOf = (t: Translate, who: string) => who || t('你', '自分', 'You');
const timeOf = (t: Translate, at: string) => at || t('刚刚', 'たった今', 'Just now');

function EditPanel({ t, task, days, onPatch }: { t: Translate; task: NextgenTaskCard; days: readonly number[]; onPatch: (change: TaskPatch, entry?: Phrase) => void }) {
  const note = t(task.noteZh, task.noteJa, task.noteEn);
  const noteBefore = useRef(note);
  return (
    <>
      <Field group label={t('优先级', '優先度', 'Priority')}><Choice value={task.priority} options={TIERS.map(tier => [tier, tier] as const)} onPick={priority => onPatch({ priority }, [`优先级改为 ${priority}`, `優先度を ${priority} に変更`, `Priority set to ${priority}`])} /></Field>
      <Field label={t('指派', '担当', 'Runner')}><select className="nx-input" value={task.assigneeName ?? ''} onChange={event => { const assigneeName = event.target.value || null; onPatch({ assigneeName }, runnerEntry(assigneeName)); }}><option value="">{t('未指派', '未割当', 'Unassigned')}</option>{RUNNERS.map(({ id, name }) => <option key={id} value={name}>{name}</option>)}</select></Field>
      {days.length > 1 ? <Field group label={t('日程', '日程', 'Day')}><Choice value={task.dayNumber} options={days.map(day => [day, dayText(t, day), !opensOn(task.hallId, day)] as const)} onPick={day => onPatch({ dayNumber: day }, [`改到第 ${day} 日`, `${day}日目へ変更`, `Moved to day ${day}`])} /></Field> : null}
      <Field group label={t('购买', '購入', 'Status')}><Choice value={task.purchaseStatus} options={STATUSES.map(id => [id, t(...STATUS_TEXT[id])] as const)} onPick={purchaseStatus => onPatch({ purchaseStatus }, statusEntry(purchaseStatus))} /></Field>
      <Field label={t('备注', 'メモ', 'Note')}><textarea className="nx-input" rows={3} value={note} placeholder={t('限购、排队位置、取货名字…', '購入制限、列の場所、受取名など', 'Limits, queue spot, pickup name…')} onFocus={() => { noteBefore.current = note; }}
        onChange={event => { const { value } = event.target; onPatch({ noteZh: value, noteJa: value, noteEn: value }); }} onBlur={() => { if (noteBefore.current !== note) onPatch({}, ['修改了备注', 'メモを更新', 'Note updated']); }} /></Field>
      <section className="nx-tm-goods" aria-label={t('本摊商品', 'このブースの頒布物', 'Items at this booth')}>
        <div className="nx-tm-thumb"><BoothPoster t={t} task={task} /></div>
        <ul>{task.products.map(line => <li key={line.id}><span lang="ja">{line.name}</span><b className="nx-mono">×{line.requestedQty}</b><small className="nx-mono">{formatJpy(line.unitPriceJpy)}</small><Faces clientIds={line.clientIds} /></li>)}</ul>
      </section>
    </>
  );
}

function CommentPanel({ t, task, remarks, draft, onDraft, onFile, onSend }: { t: Translate; task: NextgenTaskCard; remarks: readonly Remark[]; draft: Draft; onDraft: (next: Draft) => void; onFile: (file: File) => void; onSend: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const ready = draft.text.trim() !== '' || draft.picture !== null;
  const attach = t('添加图片', '画像を添付', 'Attach an image');
  const shot = ({ name, url }: Picture) => <div className="nx-tm-shot">{url ? <img src={url} alt={name} /> : <BoothPoster t={t} task={task} />}</div>;
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => { const image = event.clipboardData.files[0]; if (image) { event.preventDefault(); onFile(image); } };
  /** Enter sends and Shift+Enter breaks the line. An Enter that only confirms Chinese or Japanese input does neither. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault(); if (ready) onSend();
  };
  return (
    <>
      {remarks.length === 0 ? <p className="nx-panel-note">{t('这一摊还没有讨论。限购、排队、取货的事可以写在这里。', 'まだコメントはありません。制限や列、受取の連絡に使えます。', 'No comments yet. Use this for limits, queues and pickups.')}</p> : (
        <ol className="nx-tm-thread">{remarks.map(({ at, who, text, picture }, index) => (
          <li key={index}><i className="nx-tsk-face" data-runner-tone={RUNNERS.find(({ name }) => name === who)?.tone} aria-hidden="true">{nameOf(t, who).charAt(0)}</i><div><p><b>{nameOf(t, who)}</b><small className="nx-mono">{timeOf(t, at)}</small></p>{text[0] ? <p>{t(...text)}</p> : null}{picture ? shot(picture) : null}</div></li>
        ))}</ol>
      )}
      <form className="nx-tm-compose" onSubmit={event => { event.preventDefault(); if (ready) onSend(); }}>
        <div className="nx-tm-box">
          {draft.picture ? <div className="nx-tm-attached">{shot(draft.picture)}<button type="button" className="nx-btn nx-btn--sm nx-btn--ghost" onClick={() => onDraft({ ...draft, picture: null })}><X size={14} aria-hidden="true" />{t('移除图片', '画像を外す', 'Remove image')}</button></div> : null}
          <textarea rows={2} enterKeyHint="send" value={draft.text} aria-label={t('写评论', 'コメントを書く', 'Write a comment')} placeholder={t('写评论，可直接粘贴图片', 'コメントを入力。画像の貼り付けも可', 'Write a comment or paste an image')} onChange={event => onDraft({ ...draft, text: event.target.value })} onPaste={onPaste} onKeyDown={onKeyDown} />
          <button type="button" className="nx-tm-image" aria-label={attach} title={attach} onClick={() => file.current?.click()}><ImagePlus size={18} aria-hidden="true" /></button>
          <input ref={file} type="file" accept="image/*" hidden onChange={event => { const picked = event.target.files?.[0]; if (picked) onFile(picked); event.target.value = ''; }} />
        </div>
        <button type="submit" className="nx-btn nx-btn--icon nx-btn--spark" disabled={!ready} aria-label={t('发送', '送信', 'Send')}><SendHorizontal size={17} aria-hidden="true" /></button>
      </form>
    </>
  );
}

export interface TaskHubInspectorProps {
  mode: 'detail' | 'add';
  /** Slides the sheet in below 1040px. Wider screens always show the inspector. */
  open: boolean;
  task: NextgenTaskCard | null;
  /** Booths of the current demo size, so a new item can join a booth that is already listed. */
  tasks: readonly NextgenTaskCard[];
  days: readonly number[];
  halls: readonly NextgenHallHeat[];
  target: AddTarget;
  review: boolean;
  log: readonly LogEntry[];
  onPatch: (id: string, change: TaskPatch, entry?: Phrase) => void;
  onTarget: (next: AddTarget) => void;
  onAdd: (card: NextgenTaskCard) => void;
  /** Checks this booth off and moves on to the next unchecked one. */
  onCheckNext: (task: NextgenTaskCard) => void;
  onClose: () => void;
  onOpenField: (boothCode: string) => void;
  onOpenSettlement: () => void;
  onToast: (msg: string) => void;
}

/** Right-hand inspector. It stays mounted, so a half-written task or comment survives a look at another booth. */
export function TaskHubInspector({ mode, open, task, review, log, onPatch, onCheckNext, onClose, onOpenField, onOpenSettlement, onToast, ...form }: TaskHubInspectorProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [tab, setTab] = useState<DetailTab>('edit');
  const [newTask, setNewTask] = useState(EMPTY_TASK);
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [sent, setSent] = useState<Readonly<Record<string, readonly Remark[]>>>({});
  const pane = useRef<HTMLDivElement>(null);
  const urls = useRef<string[]>([]);
  useEffect(() => () => { for (const url of urls.current) URL.revokeObjectURL(url); }, []);
  useEffect(() => { pane.current?.scrollTo({ top: 0 }); }, [task?.id, mode]); // every booth starts at its header
  // The sheet takes the focus while it is open and gives it back afterwards. It closes itself if the window grows.
  useEffect(() => {
    if (!open) return;
    const returnTo = document.activeElement;
    const wide = window.matchMedia(WIDE);
    pane.current?.focus({ preventScroll: true });
    wide.addEventListener('change', onClose);
    return () => { wide.removeEventListener('change', onClose); if (returnTo instanceof HTMLElement) returnTo.focus({ preventScroll: true }); };
  }, [open]);

  const adding = mode === 'add';
  const title = adding ? t('添加任务', 'タスク追加', 'Add task') : t('摊位详情', 'ブース詳細', 'Booth details');
  const draft = (task && drafts[task.id]) || EMPTY_DRAFT;
  const remarks = task ? [...(THREADS[task.id] ?? []), ...(sent[task.id] ?? [])] : [];
  const setDraft = (id: string, next: Draft) => setDrafts(prev => ({ ...prev, [id]: next }));
  const takeFile = (id: string, file: File) => {
    if (!file.type.startsWith('image/')) { onToast(t('只能添加图片', '画像のみ添付できます', 'Only images can be attached')); return; }
    const url = URL.createObjectURL(file);
    urls.current.push(url);
    setDraft(id, { ...draft, picture: { name: file.name || t('截图', 'スクリーンショット', 'Screenshot'), url } });
  };
  const send = (id: string) => {
    const text = draft.text.trim();
    setSent(prev => ({ ...prev, [id]: [...(prev[id] ?? []), { at: '', who: '', text: [text, text, text], picture: draft.picture }] }));
    setDraft(id, EMPTY_DRAFT); onPatch(id, {}, ['发表了评论', 'コメントを投稿', 'Commented']);
  };
  const walkTabs = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const at = (TABS.findIndex(([id]) => id === tab) + (event.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length;
    setTab(TABS[at][0]); event.currentTarget.querySelectorAll('button')[at]?.focus();
  };
  const close = <button type="button" className={adding ? 'nx-btn nx-btn--icon nx-btn--ghost' : 'nx-btn nx-btn--icon nx-btn--ghost nx-tm-close'} aria-label={t('关闭', '閉じる', 'Close')} onClick={onClose}><X size={18} aria-hidden="true" /></button>;

  return (
    <>
      <div className="nx-tm-scrim" data-open={open} aria-hidden="true" onClick={onClose} />
      <div ref={pane} className="nx-tm-pane" data-open={open} role={open ? 'dialog' : 'region'} aria-modal={open || undefined} aria-label={title} tabIndex={-1} onKeyDown={event => { if (event.key === 'Escape' && open && !event.nativeEvent.isComposing) onClose(); }}>
        {adding ? <><div className="nx-tm-pane-head"><h3>{title}</h3>{close}</div><AddForm {...form} t={t} draft={newTask} onDraft={setNewTask} onAdd={card => { setNewTask(EMPTY_TASK); form.onAdd(card); }} /></> : null}
        {!adding && !task ? <><div className="nx-tm-pane-head"><h3>{title}</h3>{close}</div><p className="nx-panel-note">{t('在清单里点一摊，这里会显示它的详情。', 'リストのブースを選ぶと、ここに詳細が表示されます。', 'Pick a booth in the list to see its details here.')}</p></> : null}
        {!adding && task ? (
          <>
            <div className="nx-tm-pane-head"><h3 lang="ja"><b className="nx-mono">{task.boothCode}</b>{task.circleName}</h3><PriorityMark tier={task.priority} />{close}</div>
            <p className="nx-tm-pane-meta nx-mono"><StatusBadge t={t} status={task.purchaseStatus} /><span>{dayText(t, task.dayNumber)}</span><span>{countText(t, task)}</span><b key={task.totalJpy}>{formatJpy(task.totalJpy)}</b></p>
            <div className="nx-tm-jump">
              <button type="button" className="nx-btn nx-btn--sm" onClick={() => onOpenField(task.boothCode)}>{t('在跑摊现场查看', '現地で見る', 'Open in field')}<ArrowRight size={14} aria-hidden="true" /></button>
              <button type="button" className="nx-btn nx-btn--sm" onClick={onOpenSettlement}>{t('在对照中查看', '照合で見る', 'Reconcile')}<ArrowRight size={14} aria-hidden="true" /></button>
            </div>
            {review ? <button type="button" className="nx-btn nx-btn--primary" onClick={() => onCheckNext(task)}><Check size={16} aria-hidden="true" />{task.reviewed ? t('已核对，看下一摊', '確認済み、次のブースへ', 'Checked, go to the next') : t('核对无误，下一摊', '問題なし、次のブースへ', 'Looks right, next booth')}</button> : null}
            <div className="nx-tm-tabs" role="tablist" aria-label={title} onKeyDown={walkTabs}>
              {TABS.map(([id, label]) => <button key={id} type="button" role="tab" id={`nx-tm-tab-${id}`} aria-selected={tab === id} aria-controls="nx-tm-panel" tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{t(...label)}{id === 'comments' && remarks.length > 0 ? <small className="nx-mono">{remarks.length}</small> : null}</button>)}
            </div>
            <div key={`${task.id}:${tab}`} className="nx-tm-panel" id="nx-tm-panel" role="tabpanel" aria-labelledby={`nx-tm-tab-${tab}`}>
              {tab === 'edit' ? <EditPanel t={t} task={task} days={form.days} onPatch={(change, entry) => onPatch(task.id, change, entry)} /> : null}
              {tab === 'comments' ? <CommentPanel t={t} task={task} remarks={remarks} draft={draft} onDraft={next => setDraft(task.id, next)} onFile={file => takeFile(task.id, file)} onSend={() => send(task.id)} /> : null}
              {tab === 'log' ? <ol className="nx-tm-log">{log.map(({ at, who, text }, index) => <li key={log.length - index}><time className="nx-mono">{timeOf(t, at)}</time><span>{t(...text)}<small>{nameOf(t, who)}</small></span></li>)}</ol> : null}
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}
