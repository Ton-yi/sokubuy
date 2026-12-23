/** Studio 5 (Live Field): the map drawing, the to-do view and the lower half of the booth sheet.
    The class contract is in nextgen-field.css, which LiveFieldStudio.tsx loads. */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type UIEvent } from 'react';
import { AlarmClock, ChevronDown, ImagePlus, SendHorizontal, X } from 'lucide-react';
import { ArtMotif, type ArtMotifKind } from './AiAutofillPanelNext.tsx';
import { HALLS, PriorityMark, type Phrase, type Translate } from './TaskHubInspector.tsx';
import { NEXTGEN_CLIENTS, createInitialFieldBooths, createInitialRunners } from './nextgen-fixtures.ts';
import { formatJpy } from './nextgen-i18n.ts';
import { NEXTGEN_RELATIVE_PRESETS, computeBoothFieldStats, computeNextgenRelativeClock, deriveBoothThreeState } from './nextgen-model.ts';
import type { DeferralInputMode, NextgenFieldBooth, NextgenFieldItem, ThreeStateOutcome } from './nextgen-types.ts';

/* ---------- Shared with LiveFieldStudio ---------- */
export type MarkerState = 'open' | 'done' | 'deferred';
export type LegPart = 'walked' | 'next' | 'ahead';
/** An empty `who` is the person using the page, an empty `at` is a moment ago. `picture` is a local object URL. */
export interface Remark { who: string; at: string; text: Phrase; picture?: string }
export interface TodoEntry { booth: NextgenFieldBooth; state: MarkerState; paid: number }

export const RUNNERS = createInitialRunners();
export const OUTCOMES: Record<ThreeStateOutcome, { glyph: Phrase; word: Phrase; confirm: Phrase }> = {
  bought: { glyph: ['全', '全', 'All'], word: ['全买', '全部購入', 'all bought'], confirm: ['确认全买', '購入で確定', 'Confirm all'] },
  partial: { glyph: ['少', '少', 'Part'], word: ['少买', '一部購入', 'partly bought'], confirm: ['确认少买', '一部で確定', 'Confirm part'] },
  soldout: { glyph: ['无', '無', 'Out'], word: ['无货', '完売', 'sold out'], confirm: ['确认无货', '完売で確定', 'Confirm out'] },
};
/** Prices as ordered. The booth data only keeps the latest price, so the original is looked up here. */
const REFERENCE_PRICES = new Map(createInitialFieldBooths().flatMap(({ items }) => items.map(({ id, unitPriceJpy }) => [id, unitPriceJpy] as const)));
export const referencePrice = ({ id, unitPriceJpy, referencePriceJpy }: NextgenFieldItem) => referencePriceJpy ?? REFERENCE_PRICES.get(id) ?? unitPriceJpy;
export const isUnresolved = ({ state }: NextgenFieldItem) => state === 'pending' || state === 'deferred';
export const hallCode = ({ hallId }: NextgenFieldBooth) => HALLS.find(({ id }) => id === hallId)?.code ?? '';
/** `draft` marks a booth whose counts were edited but not confirmed yet, so it is not done even when every item has an answer. */
export const boothState = ({ items, deferredUntil }: NextgenFieldBooth, draft = false): MarkerState => (items.some(isUnresolved) ? (deferredUntil ? 'deferred' : 'open') : draft ? 'open' : 'done');
export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Pictures stay in this browser. Their object URLs are released together with the studio. */
export function usePictureUrls() {
  const made = useRef<string[]>([]);
  useEffect(() => () => { made.current.forEach(url => URL.revokeObjectURL(url)); made.current = []; }, []);
  return (file: File) => { const url = URL.createObjectURL(file); made.current.push(url); return url; };
}
export function PicturePick({ label, className, camera = false, onPick, children }: { label: string; className: string; camera?: boolean; onPick: (file: File) => void; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className={className} aria-label={label} title={label} onClick={() => input.current?.click()}>{children}</button>
    <input ref={input} type="file" accept="image/*" capture={camera ? 'environment' : undefined} hidden onChange={event => { const file = event.target.files?.[0]; if (file) onPick(file); event.target.value = ''; }} />
  </>;
}

/* ---------- Map ---------- */
/** Venue plan, 400 x 300. Table rows are [x, y, width, height, step, count]; leg n leads to the booth with routeOrder n + 1. */
const PLAN = [['東1-3', 'M16 14H384V104H206V184H16Z', 214, 97], ['東4-6', 'M214 112H384V184H214Z', 336, 125], ['西1-2', 'M16 206H384V290H16Z', 336, 223]] as const;
const TABLES = [[24, 19, 18, 8, 22, 16], [36, 36, 12, 30, 28, 12], [40, 87, 24, 9, 30, 5], [36, 128, 12, 46, 28, 6], [226, 134, 12, 40, 26, 5], [36, 230, 12, 38, 28, 12], [24, 277, 18, 8, 22, 16]]
  .map(([x, y, w, h, step, count]) => Array.from({ length: count }, (_, i) => `M${x + i * step} ${y}h${w}v${h}h${-w}z`).join(''));
const LEGS = ['M24 196V108H112', 'M112 108H198V78H296', 'M296 78H372V196H192V216'];

/** The leg to walk next glows under the plain route line and carries a moving dash on top. */
export function FloorPlan({ t, parts }: { t: Translate; parts: readonly LegPart[] }) {
  const next = LEGS[parts.indexOf('next')];
  return <svg className="nx-fld-map" viewBox="0 0 400 300" lang="ja" role="img" aria-label={t('会场示意图与今日路线', '会場イメージと本日のルート', 'Venue sketch with today’s route')}>
    {PLAN.map(([code, outline]) => <path key={code} className="nx-fld-hall" d={outline} strokeLinejoin="round" />)}
    {TABLES.map(row => <path key={row} className="nx-fld-block" d={row} />)}
    {PLAN.map(([code, , x, y]) => <text key={code} className="nx-fld-label" x={x} y={y}>{code}</text>)}
    <text className="nx-fld-label" x={32} y={199}>入口</text>
    {next ? <path className="nx-fld-leg" data-part="glow" d={next} /> : null}
    {LEGS.slice(0, parts.length).map((leg, i) => <path key={leg} className="nx-fld-leg" data-part={parts[i] === 'next' ? 'route' : parts[i]} d={leg} />)}
    {next ? <path className="nx-fld-leg" data-part="next" d={next} /> : null}
  </svg>;
}

/** Someone standing at a booth is drawn in the aisle beside it, so halo and marker never cover each other. Mina is walking. */
const MATE_STOPS: Partial<Record<string, ReadonlyArray<readonly [dx: number, dy: number]>>> = { 'r-akira': [[0, 15]], 'r-kana': [[0, -14]], 'r-ren': [[0, 14]], 'r-mina': [[0, 0], [11, -0.5], [-8, 0]] };
const [PING_SEC, BEAT_SEC] = [24, 3];
/** Scheme C: each halo ring empties as the last ping ages and refills when the next one arrives, which is also when a walking teammate moves. */
export function MateLayer() {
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

/* ---------- 待办 tab ---------- */
/** Finished booths sink to the end. The 全 / 少 / 无 pill stays hollow until the booth is confirmed. */
export function FieldTodoListView({ t, entries, activeId, onOpen }: { t: Translate; entries: readonly TodoEntry[]; activeId: string; onOpen: (boothId: string) => void }) {
  const waiting = entries.filter(({ state }) => state !== 'done');
  const expected = waiting.reduce((sum, { booth }) => sum + computeBoothFieldStats(booth).expectedJpy, 0);
  return <section className="nx-fld-todo" aria-label={t('待办摊位', '未処理のブース', 'Booths to do')}>
    <p className="nx-fld-todo-head"><b>{t(`待办 ${waiting.length} 摊`, `未処理 ${waiting.length} ブース`, `${waiting.length} to do`)}</b><span className="nx-mono">{t('预计合计', '見込み合計', 'Estimated')} {formatJpy(expected)}</span></p>
    {entries.length === 0 ? <p className="nx-empty">{t('没有匹配的摊位，换个摊位号、社团或商品试试。', '該当するブースがありません。スペース番号、サークル、頒布物で探せます。', 'No booth matches. Try a booth code, circle or item.')}</p> : null}
    <ul>{[...waiting, ...entries.filter(({ state }) => state === 'done')].map(({ booth, state, paid }) => {
      const { totalItems, resolvedItems, expectedJpy } = computeBoothFieldStats(booth);
      const outcome = deriveBoothThreeState(booth.items);
      const word = t(...OUTCOMES[outcome].word);
      const done = state === 'done';
      return <li key={booth.id}><button type="button" className="nx-fld-todo-card" data-state={state} aria-current={booth.id === activeId ? 'true' : undefined} onClick={() => onOpen(booth.id)}>
        <span className="nx-fld-todo-top"><b lang="ja">{booth.boothCode}</b><PriorityMark tier={booth.priority} />{booth.deferredUntil ? <span className="nx-badge" data-tone="warn"><AlarmClock size={12} aria-hidden="true" />{t(`${booth.deferredUntil} 返摊`, `${booth.deferredUntil} 再訪`, `Back at ${booth.deferredUntil}`)}</span> : null}</span>
        <strong lang="ja">{booth.circleName}</strong>
        <span className="nx-fld-verdict" data-outcome={outcome} data-settled={done} role="img" aria-label={done ? word : t(`${word}，未确认`, `${word}、未確定`, `${word}, not confirmed`)}>{t(...OUTCOMES[outcome].glyph)}</span>
        <span className="nx-ticks" aria-hidden="true" style={{ '--n': Math.max(1, totalItems) } as CSSProperties}><i data-part="done" style={{ '--v': resolvedItems } as CSSProperties} /></span>
        <span className="nx-fld-todo-sum nx-mono"><span>{resolvedItems}/{totalItems} {t('项', '種', 'items')}</span>
          {done ? <span>{t('实付', '支払額', 'Paid')} <b>{formatJpy(paid)}</b></span> : <>{paid > 0 ? <span>{t('已记', '記録済み', 'Recorded')} {formatJpy(paid)}</span> : null}<span>{t('预计', '見込み', 'Est.')} <b>{formatJpy(expectedJpy)}</b></span></>}
        </span>
      </button></li>;
    })}</ul>
  </section>;
}

/* ---------- Sheet sections: 下单备注, 品书与摊位图, 摊位讨论, 滞后提醒 ---------- */
function Fold({ name, title, hint, open, onToggle, children }: { name: string; title: string; hint?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode }) {
  return <section className="nx-fld-fold" data-section={name} aria-label={title}>
    <h4><button type="button" aria-expanded={open} onClick={onToggle}>{title}{hint}<ChevronDown size={17} aria-hidden="true" /></button></h4>
    {open ? <div>{children}</div> : null}
  </section>;
}

interface OrderNote { text: Phrase; thumb?: ArtMotifKind }
const ORDER_NOTES: Partial<Record<string, Partial<Record<string, OrderNote>>>> = {
  'fb-east-a12a': {
    'c-tanaka': { thumb: 'set', text: ['新刊要会场限定纸袋，袋子别折。挂画买不到就算了，不用换别的款。套组可以拆开装，但小册子一定要留着。', '新刊は会場限定の紙袋付きで、袋は折らないでください。タペストリーが無ければ代わりは不要です。セットは分けて入れても大丈夫ですが、小冊子は必ず残してください。', 'Please get the venue-only paper bag with the new book, and do not fold it. If the tapestry is gone, skip it. The set can be packed separately, but keep the booklet.'] },
    'c-sato': { thumb: 'goods', text: ['色纸角别压到，最好夹在硬板里。', '色紙の角がつぶれないよう、硬い板に挟んでください。', 'Keep the shikishi corners flat. A stiff board on each side would help.'] },
    'c-suzuki': { text: ['徽章要没拆过的三个一套。', '缶バッジは未開封の3個セットでお願いします。', 'I would like the badge set sealed, all three together.'] },
    'c-takahashi': { thumb: 'acrylic', text: ['立牌只要宵闇，没有的话不用换成暁光。', 'アクスタは宵闇のみ。無ければ暁光への変更は不要です。', 'Only the 宵闇 stand, please. If it is gone, do not swap it for 暁光.'] },
  },
  'fb-east-a18b': {
    'c-tanaka': { thumb: 'book', text: ['两本画集里有一本要送人，麻烦挑书角没磕碰的。', '画集2冊のうち1冊は贈り物です。角に傷みのないものを選んでください。', 'One of the two artbooks is a gift, so please pick a copy with clean corners.'] },
    'c-suzuki': { text: ['文件夹和画集放一起就行。', 'クリアファイルは画集と一緒に入れてください。', 'The clear files can go in with the artbook.'] },
  },
  'fb-west-a04b': {
    'c-sato': { thumb: 'goods', text: ['色纸想要月亮那款，没有的话哪款都行。角别压到。', '色紙は月の絵柄が希望です。無ければどれでも大丈夫。角はつぶさないでください。', 'I would like the moon shikishi. Any design is fine if it is gone. Please keep the corners flat.'] },
    'c-takahashi': { text: ['等补货也没关系，买到后我当面取。', '補充待ちでも構いません。受け取りは手渡しでお願いします。', 'Waiting for the restock is fine. I will pick it up in person.'] },
  },
};
/** What each client wrote when ordering. Read only: who gets which copy is settled later, in Studio 6. */
function OrderNotes({ t, booth }: { t: Translate; booth: NextgenFieldBooth }) {
  const [picked, setPicked] = useState('');
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [long, setLong] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  const notes: Partial<Record<string, OrderNote>> = ORDER_NOTES[booth.id] ?? {};
  const clients = NEXTGEN_CLIENTS.filter(({ id }) => notes[id] && booth.items.some(({ splits }) => splits.some(({ clientId }) => clientId === id)));
  const client = clients.find(({ id }) => id === picked) ?? clients[0];
  const note = client ? notes[client.id] : undefined;
  const copy = note ? t(...note.text) : '';
  useEffect(() => {
    const node = text.current;
    if (!node || open) return;
    const measure = () => setLong(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [copy, open]);
  if (!client || !note) return <p className="nx-panel-note">{t('这一摊没有客户备注。', 'このブースには依頼主のメモがありません。', 'No client notes for this booth.')}</p>;
  return <>
    <div className="nx-fld-tabs" role="group" aria-label={t('按客户查看备注', '依頼主ごとのメモ', 'Notes by client')}>
      {clients.map(({ id, name, tone }) => <button key={id} type="button" lang="ja" data-runner-tone={tone} aria-pressed={id === client.id} onClick={() => { setPicked(id); setOpen(false); setZoom(false); }}>{name}</button>)}
    </div>
    <div className="nx-fld-note" data-zoom={zoom}>
      {note.thumb ? <button type="button" className="nx-fld-note-thumb" aria-expanded={zoom} onClick={() => setZoom(!zoom)}><svg className="nx-art" data-palette={booth.palette} viewBox="-80 -80 160 160" aria-hidden="true"><rect className="nx-art-tile" x={-80} y={-80} width={160} height={160} /><ArtMotif kind={note.thumb} /></svg><span>{t('参考图', '参考画像', 'Reference')}</span></button> : null}
      <div>
        <p ref={text} data-open={open}>{copy}</p>
        {long || open ? <button type="button" className="nx-fld-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('收起', '閉じる', 'Show less') : t('展开全文', '全文を表示', 'Show all')}</button> : null}
      </div>
    </div>
  </>;
}

type ArtPage = 'cover' | 'list' | 'stand';
const PAGES: ReadonlyArray<readonly [ArtPage, Phrase]> = [['cover', ['品书 1', 'お品書き 1', 'Menu 1']], ['list', ['品书 2', 'お品書き 2', 'Menu 2']], ['stand', ['摊位图', 'ブース', 'Booth']]];
/** Drawn stand-ins for the menu and booth pictures. Printed prices never follow what the runner enters. */
function OshinagakiArt({ booth: { palette, motif, circleName, boothCode, items }, page }: { booth: NextgenFieldBooth; page: ArtPage }) {
  return <svg className="nx-art" data-palette={palette} viewBox="0 0 320 400" lang="ja" aria-hidden="true">
    <rect className="nx-art-ground" width={320} height={400} />
    {page === 'cover' ? <>
      <rect className="nx-art-tile" width={320} height={282} /><circle className="nx-art-soft" cx={236} cy={96} r={128} opacity={0.6} />
      <path className="nx-art-mid" d="M0 244C64 218 116 262 184 242S284 226 320 238V282H0Z" opacity={0.55} />
      <g transform="translate(160 146) scale(1.86)"><ArtMotif kind={motif} /></g>
      <text className="nx-art-type" x={22} y={326} fontSize={30}>{circleName}</text><text className="nx-art-type" x={22} y={352} fontSize={15}>C109 お品書き</text><path className="nx-art-line" d="M22 374H138" opacity={0.4} />
    </> : page === 'list' ? <>
      <rect className="nx-art-deep" width={320} height={74} /><text className="nx-art-type nx-art-on" x={22} y={46} fontSize={24}>お品書き</text>
      {items.slice(0, 6).map((item, i) => <g key={item.id} transform={`translate(22 ${114 + i * 46})`}><text className="nx-art-type" fontSize={15}>{item.name}</text><text className="nx-art-type" x={276} fontSize={15} textAnchor="end">{formatJpy(referencePrice(item))}</text><path className="nx-art-line" d="M0 15H276" opacity={0.15} /></g>)}
    </> : <>
      <path className="nx-art-tile" d="M0 284H320V400H0Z" /><g transform="translate(160 124) scale(1.42)"><ArtMotif kind="poster" /></g>
      <path className="nx-art-mid" d="M24 262H296V384H24Z" /><path className="nx-art-deep" d="M18 244H302V266H18Z" />
      <g transform="translate(74 212) scale(0.6)"><ArtMotif kind={motif} /></g><g transform="translate(250 214) scale(0.6)"><ArtMotif kind="goods" /></g>
      <rect className="nx-art-paper" x={92} y={296} width={136} height={48} rx={7} /><text className="nx-art-type" x={160} y={328} fontSize={22} textAnchor="middle" style={{ fill: 'var(--nx-a-ink)' }}>{boothCode}</text>
    </>}
  </svg>;
}
function BoothImages({ t, booth }: { t: Translate; booth: NextgenFieldBooth }) {
  const [current, setCurrent] = useState(0);
  const onScroll = ({ currentTarget: { scrollLeft, scrollWidth, clientWidth } }: UIEvent<HTMLDivElement>) => {
    const travel = scrollWidth - clientWidth;
    setCurrent(travel > 0 ? Math.round((scrollLeft / travel) * (PAGES.length - 1)) : 0);
  };
  return <>
    <div className="nx-fld-bars" role="progressbar" aria-label={t('图片位置', '画像の位置', 'Picture position')} aria-valuemin={1} aria-valuemax={PAGES.length} aria-valuenow={current + 1}>{PAGES.map(([page], i) => <span key={page} data-current={i === current} />)}</div>
    <div className="nx-fld-slides" role="group" aria-label={t('左右滑动查看图片', '左右にスワイプして画像を見る', 'Swipe sideways through the pictures')} onScroll={onScroll}>
      {PAGES.map(([page, label]) => <button key={page} type="button" onClick={event => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'start' })}><OshinagakiArt booth={booth} page={page} /><span>{t(...label)}</span></button>)}
    </div>
  </>;
}

const THREADS: Partial<Record<string, readonly Remark[]>> = {
  'fb-east-a12a': [
    { who: 'ミナ', at: '10:21', text: ['队伍在外侧 3 号口拐弯，别排到隔壁社团那条。', '列は外の3番口で折り返しています。隣のサークルの列と間違えないように。', 'The line turns at outdoor gate 3. Do not join the one for the next circle.'] },
    { who: 'アキラ', at: '10:33', text: ['挂画最后一根我拿到了，套组还有货。', 'タペストリーは最後の1本を確保。セットはまだあります。', 'I got the last tapestry. Sets are still available.'] },
  ],
  'fb-east-a18b': [{ who: 'カナ', at: '10:30', text: ['现在排队约 8 分钟，文件夹还有货。', '待機は約8分。クリアファイルはまだあります。', 'About 8 minutes in line right now. Clear files are still in stock.'] }],
  'fb-west-a04b': [{ who: 'レン', at: '10:33', text: ['色纸 10:45 补货，我先去旁边的摊位再回来。', '色紙は10:45補充とのこと。先に近くを回ってから戻ります。', 'Shikishi restock at 10:45. I will cover nearby booths and come back.'] }],
};
function BoothTalk({ t, thread, pictureUrl, onPost }: { t: Translate; thread: readonly Remark[]; pictureUrl: (file: File) => string; onPost: (remark: Remark) => void }) {
  const [draft, setDraft] = useState('');
  const [picture, setPicture] = useState<string>();
  const ready = draft.trim() !== '' || picture !== undefined;
  const send = () => { if (!ready) return; const text = draft.trim(); onPost({ who: '', at: '', text: [text, text, text], picture }); setDraft(''); setPicture(undefined); };
  /** Enter sends and Shift+Enter breaks the line. An Enter that only confirms Chinese or Japanese input does neither. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return; event.preventDefault(); send(); };
  return <>
    <ol className="nx-fld-talk">{thread.map(({ who, at, text, picture: shot }, index) => <li key={index} data-own={who === ''}>
      {who ? <i className="nx-tsk-face" data-runner-tone={RUNNERS.find(({ name }) => name === who)?.tone} aria-hidden="true">{who.charAt(0)}</i> : null}
      <div><p><b lang={who ? 'ja' : undefined}>{who || t('你', '自分', 'You')}</b><small className="nx-mono">{at || t('刚刚', 'たった今', 'Just now')}</small></p>{text[0] ? <p>{t(...text)}</p> : null}{shot ? <img src={shot} alt={t('讨论图片', 'コメントの画像', 'Picture in the comment')} /> : null}</div>
    </li>)}</ol>
    <form className="nx-tm-compose nx-fld-reply" onSubmit={event => { event.preventDefault(); send(); }}>
      <div className="nx-tm-box">
        {picture ? <span className="nx-fld-shot"><img src={picture} alt={t('待发送的图片', '送信前の画像', 'Picture to send')} /><button type="button" aria-label={t('移除图片', '画像を外す', 'Remove picture')} onClick={() => setPicture(undefined)}><X size={12} aria-hidden="true" /></button></span> : null}
        <textarea rows={1} enterKeyHint="send" value={draft} aria-label={t('回复这一摊', 'このブースに返信', 'Reply about this booth')} placeholder={t('回复队友…', '仲間に返信…', 'Reply to the team…')} onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown} />
        <PicturePick className="nx-tm-image" label={t('添加图片', '画像を添付', 'Attach a picture')} onPick={file => setPicture(pictureUrl(file))}><ImagePlus size={18} aria-hidden="true" /></PicturePick>
      </div>
      <button type="submit" className="nx-btn nx-btn--icon nx-btn--spark" disabled={!ready} aria-label={t('发送', '送信', 'Send')}><SendHorizontal size={17} aria-hidden="true" /></button>
    </form>
  </>;
}

/** Same order as the production booth detail: notes, images, comments. */
export function FieldBoothExtraSections({ t, booth, remarks, pictureUrl, onPost }: { t: Translate; booth: NextgenFieldBooth; remarks: readonly Remark[]; pictureUrl: (file: File) => string; onPost: (remark: Remark) => void }) {
  const [closed, setClosed] = useState<readonly string[]>([]);
  const thread = [...(THREADS[booth.id] ?? []), ...remarks];
  const fold = (name: string) => ({ name, open: !closed.includes(name), onToggle: () => setClosed(closed.includes(name) ? closed.filter(id => id !== name) : [...closed, name]) });
  return <>
    <Fold {...fold('notes')} title={t('下单备注', '依頼メモ', 'Order notes')}><OrderNotes t={t} booth={booth} /></Fold>
    <Fold {...fold('images')} title={t('品书与摊位图', 'お品書き・ブース画像', 'Menu and booth pictures')}><BoothImages t={t} booth={booth} /></Fold>
    <Fold {...fold('comments')} title={t('摊位讨论', 'ブースのコメント', 'Booth comments')} hint={<small className="nx-mono">{thread.length}</small>}><BoothTalk t={t} thread={thread} pictureUrl={pictureUrl} onPost={onPost} /></Fold>
  </>;
}

const minutesOf = (clock: string) => { const [hour, minute] = clock.split(':').map(Number); return hour * 60 + minute; };
const NOW_CLOCK = '10:35';
const NOW_MIN = minutesOf(NOW_CLOCK);
/** Latest time the pickers offer, as minutes from now. Anything past closing is clamped by the model. */
const MAX_OFFSET = 16 * 60 + 55 - NOW_MIN;
const [HOURS, MINUTES] = [[10, 11, 12, 13, 14, 15, 16], Array.from({ length: 12 }, (_, i) => i * 5)];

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

interface DeferProps { t: Translate; booth: NextgenFieldBooth; onConfirm: (clock: string) => void; onCancel: () => void }
function DeferPanel({ t, booth, onConfirm, onCancel }: DeferProps) {
  const [mode, setMode] = useState<DeferralInputMode>('relative');
  /** Minutes from now. Both modes edit this one value, so switching keeps the chosen time. */
  const [offset, setOffset] = useState(() => (booth.deferredUntil ? clamp(minutesOf(booth.deferredUntil) - NOW_MIN, 5, MAX_OFFSET) : 20));
  const due = computeNextgenRelativeClock({ nowClock: NOW_CLOCK, offsetMinutes: offset });
  const [hour, minute] = [Math.floor((NOW_MIN + offset) / 60), (NOW_MIN + offset) % 60];
  const set = (next: number) => setOffset(clamp(next, 5, MAX_OFFSET));
  return <div className="nx-fld-when">
    <div className="nx-seg" role="group" aria-label={t('时间输入方式', '時刻の入力方法', 'How to set the time')}>
      <button type="button" aria-pressed={mode === 'relative'} onClick={() => setMode('relative')}>{t('相对时间', '相対時間', 'From now')}</button>
      <button type="button" aria-pressed={mode === 'absolute'} onClick={() => setMode('absolute')}>{t('绝对时间', '時刻指定', 'Clock time')}</button>
    </div>
    {mode === 'relative' ? <ChipRow key="offset" label={t('多久以后', '何分後', 'How long from now')} value={offset} onPick={set} options={NEXTGEN_RELATIVE_PRESETS.map(m => [m, m % 60 ? `+${m}m` : `+${m / 60}h`] as const)} /> : <>
      <ChipRow key="hour" label={t('小时', '時', 'Hour')} value={hour} onPick={next => set(next * 60 + minute - NOW_MIN)} options={HOURS.map(h => [h, t(`${h} 时`, `${h}時`, `${h}h`)] as const)} />
      <ChipRow key="minute" label={t('分钟', '分', 'Minute')} value={minute} onPick={next => set(hour * 60 + next - NOW_MIN)} options={MINUTES.map(m => [m, `:${String(m).padStart(2, '0')}`, hour * 60 + m <= NOW_MIN] as const)} />
    </>}
    <div className="nx-fld-when-row">
      <output className="nx-fld-due"><b key={due.targetClock} data-flash="">→ {due.targetClock} JST</b><small>{due.clamped ? t('已到 16:30 离场时间', '16:30 の撤収時刻に合わせました', 'Set to the 16:30 close') : t(`${due.effectiveOffset} 分钟后提醒`, `${due.effectiveOffset}分後に通知`, `Reminds you in ${due.effectiveOffset} min`)}</small></output>
      {mode === 'relative' ? <div className="nx-fld-pill" role="group" aria-label={t('微调 5 分钟', '5分単位で微調整', 'Adjust by 5 minutes')}>
        <button type="button" aria-disabled={offset <= 5} aria-label={t('提前 5 分钟', '5分早める', '5 minutes earlier')} onClick={() => set(offset - 5)}>−5m</button>
        <button type="button" aria-disabled={offset >= MAX_OFFSET} aria-label={t('推后 5 分钟', '5分遅らせる', '5 minutes later')} onClick={() => set(offset + 5)}>+5m</button>
      </div> : null}
    </div>
    <div className="nx-tsk-acts">
      <button type="button" className="nx-btn nx-btn--primary" onClick={() => onConfirm(due.targetClock)}><AlarmClock size={16} aria-hidden="true" />{booth.deferredUntil ? t('更新提醒时间', '通知時刻を更新', 'Update reminder') : t('确认滞后', '後回しにする', 'Defer booth')}</button>
      {booth.deferredUntil ? <button type="button" className="nx-btn nx-btn--ghost" onClick={onCancel}>{t('取消滞后', '後回しを解除', 'Cancel deferral')}</button> : null}
    </div>
  </div>;
}
export function FieldDeferDisclosure({ open, onToggle, ...props }: DeferProps & { open: boolean; onToggle: () => void }) {
  const { t, booth } = props;
  return <Fold name="deferral" title={t('滞后提醒', '後回し通知', 'Come back later')} open={open} onToggle={onToggle} hint={booth.deferredUntil ? <span className="nx-badge" data-tone="warn">{booth.deferredUntil} JST</span> : null}>
    {booth.items.some(isUnresolved) ? <DeferPanel key={booth.deferredUntil ?? ''} {...props} /> : <p className="nx-panel-note">{t('这一摊的商品都已记录，不需要滞后。', 'このブースはすべて記録済みのため、後回しは不要です。', 'Every item here is recorded, so there is nothing to defer.')}</p>}
  </Fold>;
}
