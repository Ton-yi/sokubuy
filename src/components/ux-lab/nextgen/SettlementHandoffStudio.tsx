import './nextgen-lab.css';
import './nextgen-studios-b.css';
import './nextgen-studios-c.css';
import { useState, type CSSProperties } from 'react';
import { ArrowLeft, Check, Copy, Minus, Plus, Stamp } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { ArtMotif } from './AiAutofillPanelNext.tsx';
import type { Phrase, Translate } from './TaskHubInspector.tsx';
import { NEXTGEN_CLIENTS, createDefaultSettlementCustomOptions } from './nextgen-fixtures.ts';
import { formatCny, formatJpy, tr } from './nextgen-i18n.ts';
import { buildClientSettlementSummaries, computeBoothFieldStats } from './nextgen-model.ts';
import type { NextgenClientSettlement, NextgenFieldBooth, NextgenFieldItem, NextgenSettlementCustomOptions, NextgenStudioId, SettlementCardLayout } from './nextgen-types.ts';

export interface SettlementHandoffStudioProps {
  booths: NextgenFieldBooth[];
  /** Receives the booths with new client splits. Without it the allocation strip is read-only. */
  onBoothsChange?: (next: NextgenFieldBooth[]) => void;
  seals?: Readonly<Record<string, string>>;
  onSealsChange?: (next: Readonly<Record<string, string>>) => void;
  onOpenStudio?: (studio: NextgenStudioId) => void;
  onToast: (msg: string) => void;
}

type Line = NextgenClientSettlement['lines'][number];
type Options = NextgenSettlementCustomOptions;
/** Client id to the exact figures that were stamped. */
type Seals = Readonly<Record<string, string>>;
/** Why copies are missing: still open on the floor, bought short and not split yet, or really short. */
type Gap = 'none' | 'waiting' | 'undivided' | 'short';
interface ClientView extends NextgenClientSettlement {
  /** Missing copies, counted by reason. */
  gaps: Record<Gap, number>;
  /** Stamped earlier, then changed on the floor or in the split. */
  outdated: boolean;
}
/** An item bought short on the floor. `left` counts the copies nobody has been given yet. */
interface ShortBuy { booth: NextgenFieldBooth; item: NextgenFieldItem; left: number }

const NOBODY: ReadonlySet<string> = new Set();
const CARD_LINES = 4;
const DEFAULTS = createDefaultSettlementCustomOptions();
const DEFAULT_NOTE: Phrase = [DEFAULTS.footerNote, '1/2 以降にまとめて発送します。内容をご確認のうえ、お支払いについてご返信ください。', 'Everything ships together after 2 January. Please check the list and reply to confirm the balance.'];
const LAYOUTS: ReadonlyArray<readonly [SettlementCardLayout, Phrase]> = [['receipt', ['精致账单版', '明細レシート版', 'Compact receipt']], ['oshinagaki', ['品书图文版', 'お品書き図付き版', 'Visual oshinagaki']]];
const TOGGLES: ReadonlyArray<readonly [key: 'includeOshinagaki' | 'showBoothInfo' | 'showUnfulfilled' | 'showFxSummary' | 'showFooterNote' | 'showVerifiedStamp', label: Phrase]> = [
  ['includeOshinagaki', ['附带品书缩图', 'お品書きサムネ', 'Oshinagaki thumbs']],
  ['showBoothInfo', ['摊位与社团名', 'スペース・サークル', 'Booth & circle']],
  ['showUnfulfilled', ['显示少货/无货', '不足・完売も表示', 'Show unbought']],
  ['showFxSummary', ['汇率与费用汇总', '為替・手数料合計', 'FX & fee total']],
  ['showFooterNote', ['寄送与收款备注', '発送・案内メモ', 'Footer note']],
  ['showVerifiedStamp', ['核验印章', '照合印', 'Verified stamp']],
];

const lineKey = (boothCode: string, itemName: string) => `${boothCode} ${itemName}`;
const lineId = (line: Line) => lineKey(line.boothCode, line.itemName);
const portalUrl = (shortTag: string) => `https://s.bbeday.cc/#portal=c109-${shortTag}`;

/** Items nobody has settled on the floor yet, as line ids. */
const waitingLines = (booths: readonly NextgenFieldBooth[]): ReadonlySet<string> => new Set(booths.flatMap(({ boothCode, items }) => items
  .filter(({ state }) => state === 'pending' || state === 'deferred').map(({ name }) => lineKey(boothCode, name))));

const gapOf = (line: Line, waiting: ReadonlySet<string>): Gap => (line.fulfilled >= line.requested ? 'none' : waiting.has(lineId(line)) ? 'waiting' : line.pendingAllocation ? 'undivided' : 'short');

/** Every short buy stays listed after it has been split, so a decision can still be changed. */
const shortBuys = (booths: readonly NextgenFieldBooth[]): ShortBuy[] => booths.flatMap(booth => booth.items
  .filter(({ state, boughtQty }) => state === 'partial' && boughtQty > 0)
  .map(item => ({ booth, item, left: item.boughtQty - item.splits.reduce((sum, { fulfilled }) => sum + fulfilled, 0) })));

/** Gives a client one copy more or one less, never beyond what was bought or what the client asked for. */
function giveCopy(booths: readonly NextgenFieldBooth[], { item, left }: ShortBuy, clientId: string, step: 1 | -1): NextgenFieldBooth[] {
  const splits = item.splits.map(split => (split.clientId === clientId
    ? { ...split, fulfilled: Math.min(split.requested, split.fulfilled + left, Math.max(0, split.fulfilled + step)) } : split));
  return booths.map(booth => ({ ...booth, items: booth.items.map(entry => (entry.id === item.id ? { ...entry, splits } : entry)) }));
}

/** A stamp vouches for quantities, unit prices, and fee/FX settings; any change invalidates the seal. */
const sealOf = ({ lines }: NextgenClientSettlement, waiting: ReadonlySet<string>, options: Options) => [
  ...lines.map(line => `${lineId(line)} ${line.fulfilled}/${line.requested}@${line.unitPriceJpy} ${gapOf(line, waiting)}`),
  `fx:${options.showFxSummary ? `${options.fxRate}:${options.serviceFeeJpy}` : 'off'}`,
].join('\n');

function buildViews(booths: readonly NextgenFieldBooth[], waiting: ReadonlySet<string>, seals: Seals, options: Options): ClientView[] {
  const verifiedIds = new Set(buildClientSettlementSummaries(booths, NOBODY)
    .filter(summary => seals[summary.client.id] === sealOf(summary, waiting, options))
    .map(({ client }) => client.id));
  return buildClientSettlementSummaries(booths, verifiedIds).map(summary => {
    const gaps: Record<Gap, number> = { none: 0, waiting: 0, undivided: 0, short: 0 };
    for (const line of summary.lines) gaps[gapOf(line, waiting)] += line.requested - line.fulfilled;
    return { ...summary, gaps, outdated: !summary.verified && summary.client.id in seals };
  });
}

function groupByBooth(lines: readonly Line[]): Line[][] {
  const groups = new Map<string, Line[]>();
  for (const line of lines) groups.set(line.boothId, [...(groups.get(line.boothId) ?? []), line]);
  return [...groups.values()];
}

/** What is missing, by reason. Only the first part is a confirmed shortage. */
function gapText(t: Translate, { short, undivided, waiting }: Record<Gap, number>): string {
  return [
    short > 0 ? t(`少 ${short} 份`, `${short} 点不足`, `${short} short`) : '',
    undivided > 0 ? t(`${undivided} 份待分配`, `${undivided} 点は配分待ち`, `${undivided} waiting for the split`) : '',
    waiting > 0 ? t(`${waiting} 份现场未处理`, `${waiting} 点が現地で未処理`, `${waiting} not handled yet`) : '',
  ].filter(Boolean).join(t('，', '、', ', '));
}

function InkStamp({ t }: { t: Translate }) {
  return <span className="nx-stl-stamp">{t('已核对', '済み', 'VERIFIED')}</span>;
}

/** Splits copies that were bought short. The floor only counted them, so this is the one place where clients come in. */
function AllocationCard({ t, buys, onGive }: { t: Translate; buys: readonly ShortBuy[]; onGive?: (buy: ShortBuy, clientId: string, step: 1 | -1) => void }) {
  const open = buys.reduce((sum, { left }) => sum + left, 0);
  return (
    <li className="nx-stl-alloc" data-settled={open === 0}>
      <p className="nx-stl-alloc-head">
        <b>{open > 0 ? t('场后待分配少货', '不足分の配分待ち', 'Short buys to split') : t('少货已分配完', '不足分の配分が完了', 'Short buys are split')}</b>
        <span role="status">{open > 0 ? t(`还有 ${open} 份没定给谁`, `あと ${open} 点の行き先が未定`, `${open} without an owner`) : t('需要时可以再改', 'あとから変更できます', 'You can still change this')}</span>
      </p>
      {buys.map(buy => {
        const { booth: { boothCode }, item: { id, name, boughtQty, requestedQty, splits }, left } = buy;
        return <div key={id} className="nx-stl-alloc-row" role="group" aria-label={name}>
          <p className="nx-stl-alloc-item"><span lang="ja">{boothCode} · {name}</span>
            <small className="nx-mono">{left > 0 ? t(`实买 ${boughtQty} / 需求 ${requestedQty}（剩 ${left} 份待分配）`, `購入 ${boughtQty} / 希望 ${requestedQty}（残り ${left} 点を配分）`, `Bought ${boughtQty} of ${requestedQty} (${left} left to split)`) : t(`实买 ${boughtQty} / 需求 ${requestedQty}，已分完`, `購入 ${boughtQty} / 希望 ${requestedQty}、配分済み`, `Bought ${boughtQty} of ${requestedQty}, all split`)}</small></p>
          <div className="nx-stl-alloc-picks">
            {splits.map(({ clientId, requested, fulfilled }) => {
              const client = NEXTGEN_CLIENTS.find(entry => entry.id === clientId);
              if (!client) return null;
              const canAdd = left > 0 && fulfilled < requested;
              return <div key={clientId} className="nx-fld-split" data-runner-tone={client.tone} role="group" aria-label={client.name}>
                <i className="nx-tsk-face" lang="ja" aria-hidden="true">{client.name.charAt(0)}</i><span lang="ja">{client.name}</span>
                <span className="nx-fld-item-qty">
                  <button type="button" disabled={!onGive} aria-disabled={fulfilled === 0} aria-label={t(`${client.name} 减一份`, `${client.name} を1点減らす`, `One less for ${client.name}`)} onClick={() => { if (fulfilled > 0) onGive?.(buy, clientId, -1); }}><Minus size={16} aria-hidden="true" /></button>
                  <output><b>{fulfilled}</b><small>/ {requested}</small></output>
                  <button type="button" disabled={!onGive} aria-disabled={!canAdd} aria-label={t(`${client.name} 加一份`, `${client.name} を1点増やす`, `One more for ${client.name}`)} onClick={() => { if (canAdd) onGive?.(buy, clientId, 1); }}><Plus size={16} aria-hidden="true" /></button>
                </span>
              </div>;
            })}
          </div>
        </div>;
      })}
    </li>
  );
}

function SealButton({ t, view, onToggle }: { t: Translate; view: ClientView; onToggle: () => void }) {
  const { client, verified, outdated } = view;
  return (
    <button type="button" className={verified ? 'nx-btn' : 'nx-btn nx-btn--primary'} onClick={onToggle}
      aria-label={verified ? t(`${client.name} 已核对，点按撤回`, `${client.name} 照合済み、タップで取り消し`, `${client.name} verified. Tap to undo`) : t(`核验 ${client.name} 并盖章`, `${client.name} を照合して押印`, `Verify and stamp ${client.name}`)}>
      {verified ? <>{t('已核对', '照合済み', 'Verified')}<Check size={16} strokeWidth={2.8} aria-hidden="true" /></>
        : <><Stamp size={16} aria-hidden="true" />{outdated ? t('重新核验', '再照合する', 'Verify again') : t('核验盖章', '照合して押印', 'Verify')}</>}
    </button>
  );
}

function LedgerRow({ t, view, onToggle }: { t: Translate; view: ClientView; onToggle: () => void }) {
  const { client, requestedQty, fulfilledQty, shortageQty, gaps, totalJpy, verified, outdated } = view;
  return (
    <li className="nx-stl-row" data-runner-tone={client.tone} data-verified={verified}>
      <i className="nx-tsk-face" lang="ja" aria-hidden="true">{client.name.charAt(0)}</i>
      <div className="nx-stl-who">
        <span lang="ja">{client.name}</span>
        <small className="nx-mono">{t(`买到 ${fulfilledQty}/${requestedQty} 份`, `${fulfilledQty}/${requestedQty} 点を確保`, `${fulfilledQty} of ${requestedQty} bought`)}{outdated ? t('，数据有变，要重新核对', '、データが変わったため再照合が必要', ', changed since the last check') : ''}</small>
      </div>
      {shortageQty > 0 ? <span className={gaps.short > 0 ? 'nx-stl-short' : 'nx-stl-short nx-badge nx-badge--warn'}>{gapText(t, gaps)}</span> : null}
      <b className="nx-stl-sum">{formatJpy(totalJpy)}</b>
      <SealButton t={t} view={view} onToggle={onToggle} />
    </li>
  );
}

function FanCard({ t, view, offset, picked, onPick }: { t: Translate; view: ClientView; offset: number; picked: boolean; onPick: () => void }) {
  const { client, fulfilledQty, requestedQty, totalJpy, verified, lines } = view;
  const bought = lines.filter(line => line.fulfilled > 0);
  const more = bought.length - CARD_LINES;
  return (
    <button type="button" className="nx-stl-card" data-runner-tone={client.tone} aria-pressed={picked} style={{ '--nx-i': offset } as CSSProperties} onClick={onPick}
      aria-label={t(`查看 ${client.name} 的总结长图，${formatJpy(totalJpy)}`, `${client.name} のサマリー画像を表示、${formatJpy(totalJpy)}`, `Show the summary for ${client.name}, ${formatJpy(totalJpy)}`)}>
      <span lang="ja">{client.name}</span>
      <span className="nx-kpi-value">{formatJpy(totalJpy)}</span>
      <small className="nx-mono">{t(`买到 ${fulfilledQty}/${requestedQty} 份`, `${fulfilledQty}/${requestedQty} 点を確保`, `${fulfilledQty} of ${requestedQty} bought`)}</small>
      {bought.slice(0, CARD_LINES).map(line => <small key={lineId(line)} lang="ja">{line.fulfilled} × {line.itemName}</small>)}
      {more > 0 ? <small>{t(`还有 ${more} 项`, `ほか ${more} 種`, `${more} more`)}</small> : null}
      {verified ? <InkStamp t={t} /> : null}
    </button>
  );
}

/** Keeps what is being typed as text and passes on only usable numbers. Leaving the field shows the value in use. */
function NumberField({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (next: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const edit = (text: string) => {
    const next = Number(text.normalize('NFKC'));
    setDraft(text);
    if (text.trim() !== '' && next >= 0 && next <= max) onChange(next);
  };
  return <label className="nx-stl-field"><span>{label}</span><input className="nx-input nx-mono" inputMode="decimal" autoComplete="off" value={draft ?? String(value)} onChange={event => edit(event.target.value)} onBlur={() => setDraft(null)} /></label>;
}

/** Layout, blocks and figures of the client image. Every change shows up in the receipt at once. */
function ImageBuilder({ t, options, note, onChange }: { t: Translate; options: Options; note: string; onChange: (next: Options) => void }) {
  return (
    <section className="nx-stl-builder" aria-labelledby="nx-stl-builder-title">
      <h3 className="nx-panel-title" id="nx-stl-builder-title">{t('自定义长图内容', '画像に載せる内容', 'Customize the image')}</h3>
      <div className="nx-seg" role="group" aria-label={t('长图版式', '画像のレイアウト', 'Image layout')}>
        {LAYOUTS.map(([id, label]) => <button key={id} type="button" aria-pressed={options.layout === id} onClick={() => onChange({ ...options, layout: id })}>{t(...label)}</button>)}
      </div>
      <div className="nx-stl-toggles" role="group" aria-label={t('显示哪些内容', '表示する項目', 'Blocks to show')}>
        {TOGGLES.map(([key, label]) => <button key={key} type="button" role="switch" aria-checked={options[key]} onClick={() => onChange({ ...options, [key]: !options[key] })}>{t(...label)}</button>)}
      </div>
      {options.showFxSummary || options.showFooterNote ? (
        <div className="nx-stl-fields">
          {options.showFxSummary ? <NumberField label={t('日元兑人民币汇率', '円→人民元レート', 'JPY to CNY rate')} value={options.fxRate} max={1} onChange={fxRate => onChange({ ...options, fxRate })} /> : null}
          {options.showFxSummary ? <NumberField label={t('手续费与运费（日元）', '手数料・送料（円）', 'Service & shipping (JPY)')} value={options.serviceFeeJpy} max={999999} onChange={serviceFeeJpy => onChange({ ...options, serviceFeeJpy })} /> : null}
          {options.showFooterNote ? <label className="nx-stl-field" data-wide=""><span>{t('备注内容', 'メモの内容', 'Note text')}</span><textarea className="nx-input" rows={2} maxLength={160} value={note} onChange={event => onChange({ ...options, footerNote: event.target.value })} /></label> : null}
        </div>
      ) : null}
    </section>
  );
}

/** A booth's menu as a small print, in that booth's own palette. */
function MenuCover({ line: { palette, motif } }: { line: Line }) {
  return <div className="nx-stl-cover"><svg className="nx-art" data-palette={palette} viewBox="0 0 160 180" aria-hidden="true">
    <rect className="nx-art-ground" width={160} height={180} /><rect className="nx-art-tile" width={160} height={148} /><circle className="nx-art-soft" cx={120} cy={42} r={64} opacity={0.6} />
    <g transform="translate(80 80)"><ArtMotif kind={motif} /></g><path className="nx-art-line" d="M16 160H100M16 170H66" opacity={0.4} />
  </svg></div>;
}

/** With `showBooth` the booth gets its own row under the name. Without it, name, count and price share one short line. */
function ReceiptLine({ t, line, gap, showBooth }: { t: Translate; line: Line; gap: Gap; showBooth: boolean }) {
  const { boothCode, circleName, itemName, requested, fulfilled, unitPriceJpy } = line;
  const missing = requested - fulfilled;
  const count = `${fulfilled} × ${formatJpy(unitPriceJpy)}`;
  const status = gap === 'none' ? count
    : gap === 'waiting' ? t(`${missing} 份未处理`, `${missing} 点は未処理`, `${missing} not handled yet`)
      : gap === 'undivided' ? t(`${missing} 份待分配`, `${missing} 点は配分待ち`, `${missing} waiting for the split`)
        : fulfilled === 0 ? t(`没买到，少 ${missing} 份`, `購入できず、${missing} 点不足`, `Not bought, ${missing} short`)
          : t(`${count}，少 ${missing} 份`, `${count}、${missing} 点不足`, `${count}, ${missing} short`);
  return <li className="nx-stl-line" data-short={gap === 'short'}>
    <span><span lang="ja">{itemName}</span>{showBooth ? null : <small>{status}</small>}</span><b className="nx-mono" data-num="">{formatJpy(fulfilled * unitPriceJpy)}</b>
    {showBooth ? <><small lang="ja">{boothCode} {circleName}</small><small data-num="">{status}</small></> : null}
  </li>;
}

/** The long image a client receives. `key` it by client and layout so the paper slides in on every switch. */
function Receipt({ t, view, waiting, options, note }: { t: Translate; view: ClientView; waiting: ReadonlySet<string>; options: Options; note: string }) {
  const { client, lines, totalJpy, fulfilledQty, verified } = view;
  const { layout, includeOshinagaki, showBoothInfo, showUnfulfilled, showFxSummary, fxRate, serviceFeeJpy, showFooterNote, showVerifiedStamp } = options;
  const listed = showUnfulfilled ? lines : lines.filter(({ fulfilled }) => fulfilled > 0);
  const omitted = showUnfulfilled ? [] : lines.filter(({ fulfilled }) => fulfilled === 0);
  const omittedShort = omitted.filter(line => gapOf(line, waiting) === 'short').length;
  const omittedOpen = omitted.length - omittedShort;
  const omittedNote = omitted.length === 0 ? '' : omittedOpen === 0 ? t(`另有 ${omittedShort} 项没买到，已隐藏`, `ほか ${omittedShort} 種は購入なしのため省略`, `${omittedShort} not bought, hidden here`)
    : omittedShort === 0 ? t(`另有 ${omittedOpen} 项待处理或待分配，暂未列出`, `ほか ${omittedOpen} 種は未処理・配分待ちのため省略`, `${omittedOpen} pending or unallocated, omitted here`)
      : t(`另有 ${omittedShort} 项没买到、${omittedOpen} 项待处理/待分配，未列出`, `ほか ${omittedShort} 種未購入・${omittedOpen} 種未処理/配分待ちを省略`, `${omittedShort} not bought and ${omittedOpen} pending/unallocated omitted`);
  const illustrated = layout === 'oshinagaki';
  const dueJpy = totalJpy + (showFxSummary ? serviceFeeJpy : 0);
  const rows = (group: readonly Line[], showBooth: boolean) => <ul>{group.map(line => <ReceiptLine key={lineId(line)} t={t} line={line} gap={gapOf(line, waiting)} showBooth={showBooth} />)}</ul>;
  return (
    <article className="nx-stl-receipt nx-enter" data-runner-tone={client.tone} data-layout={layout} aria-label={t(`${client.name} 的总结长图`, `${client.name} のサマリー画像`, `Summary image for ${client.name}`)}>
      <header className="nx-stl-top"><span lang="ja">即売会オーダーメイド</span><span className="nx-mono">C109 Day 1</span></header>
      <div className="nx-stl-client">
        <i className="nx-tsk-face" lang="ja" aria-hidden="true">{client.name.charAt(0)}</i>
        <span lang="ja">{client.name}{t('', ' 様', '')}</span>
        {!showVerifiedStamp ? null : verified ? <InkStamp t={t} /> : <span className="nx-badge">{t('待核对', '照合待ち', 'Not verified')}</span>}
      </div>
      {/* Illustrated: one section per booth. Receipt: the covers form a strip and the lines follow as one list. */}
      {listed.length > 0 && (illustrated || includeOshinagaki) ? (
        <ul className="nx-stl-oshinagaki">
          {groupByBooth(listed).map(group => (
            <li key={group[0].boothId} className="nx-stl-booth">
              {includeOshinagaki ? <MenuCover line={group[0]} /> : null}
              {showBoothInfo ? <p className="nx-stl-booth-copy" lang="ja"><b>{group[0].boothCode}</b>{illustrated ? <span>{group[0].circleName}</span> : null}</p> : null}
              {illustrated ? rows(group, false) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {illustrated ? null : rows(listed, showBoothInfo)}
      {omittedNote ? <p className="nx-stl-line"><small>{omittedNote}</small></p> : null}
      <div className="nx-stl-total"><span>{showFxSummary ? t('应付合计', 'お支払い合計', 'Amount due') : t(`合计 ${fulfilledQty} 份`, `合計 ${fulfilledQty} 点`, `Total, ${fulfilledQty} pcs`)}</span><b>{formatJpy(dueJpy)}</b></div>
      {showFxSummary ? (
        <div className="nx-stl-fx">
          <div><span>{t(`商品小计 ${fulfilledQty} 份`, `商品小計 ${fulfilledQty} 点`, `Goods, ${fulfilledQty} pcs`)}</span><b>{formatJpy(totalJpy)}</b></div>
          <div><span>{t('手续费与运费', '手数料・送料', 'Service & shipping')}</span><b>+ {formatJpy(serviceFeeJpy)}</b></div>
          <div data-total=""><span>{t(`合计 ${formatJpy(dueJpy)}（汇率 ${fxRate}）`, `合計 ${formatJpy(dueJpy)}（レート ${fxRate}）`, `Total ${formatJpy(dueJpy)} (rate ${fxRate})`)}</span><b>≈ {formatCny(dueJpy, fxRate)} CNY</b></div>
        </div>
      ) : null}
      {showFooterNote && note.trim() !== '' ? <div className="nx-stl-note"><b>{t('寄送与收款', '発送・お支払い', 'Shipping and payment')}</b><p>{note}</p></div> : null}
      <div className="nx-stl-bars" aria-hidden="true" />
    </article>
  );
}

export function SettlementHandoffStudio({ booths, onBoothsChange, seals: controlledSeals, onSealsChange, onOpenStudio, onToast }: SettlementHandoffStudioProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [localSeals, setLocalSeals] = useState<Seals>({});
  const seals = controlledSeals ?? localSeals;
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [options, setOptions] = useState(createDefaultSettlementCustomOptions);
  /** The untouched sample note follows the page language. Once edited, it is the user's own text. */
  const note = options.footerNote === DEFAULTS.footerNote ? t(...DEFAULT_NOTE) : options.footerNote;

  const waiting = waitingLines(booths);
  const views = buildViews(booths, waiting, seals, options);
  const picked = views.find(({ client }) => client.id === pickedId) ?? views[0];
  const buys = shortBuys(booths);
  const undivided = buys.reduce((sum, { left }) => sum + left, 0);
  // Counted from the floor, separating calculated merchandise subtotal from confirmed manual cash payments.
  const total = booths.reduce((sum, booth) => {
    const stats = computeBoothFieldStats(booth);
    return { got: sum.got + stats.fulfilledCopies, want: sum.want + stats.requestedCopies, jpy: sum.jpy + stats.subtotalJpy, paidJpy: sum.paidJpy + (booth.manualPaidJpy ?? stats.subtotalJpy) };
  }, { got: 0, want: 0, jpy: 0, paidJpy: 0 });
  const shortItems = booths.flatMap(({ items }) => items).filter(({ state }) => state === 'partial' || state === 'soldout').length;
  const sealedCount = views.filter(({ verified }) => verified).length;
  const url = portalUrl(picked.client.shortTag);

  /** Moves one copy and brings that client's card to the front, where the change can be seen. */
  const give = (buy: ShortBuy, clientId: string, step: 1 | -1) => { onBoothsChange?.(giveCopy(booths, buy, clientId, step)); setPickedId(clientId); };
  /** Stamps or un-stamps a client and brings that card to the front, so the ink lands where the eye goes next. */
  const toggleSeal = (view: ClientView) => {
    const { client: { id, name }, verified, gaps } = view;
    const { [id]: _dropped, ...rest } = seals;
    const nextSeals: Seals = verified ? rest : { ...rest, [id]: sealOf(view, waiting, options) };
    (onSealsChange ?? setLocalSeals)(nextSeals);
    setPickedId(id);
    const openText = gapText(t, { ...gaps, short: 0 });
    if (verified) onToast(t(`已撤回 ${name} 的核对章`, `${name} の照合印を取り消しました`, `Stamp removed for ${name}`));
    else if (openText) onToast(t(`${name} 已核对，还有 ${openText}`, `${name} を照合しました。${openText}です`, `${name} verified. Still open: ${openText}`));
    else onToast(sealedCount + 1 === views.length ? t(`${views.length} 位客户全部核对完`, `依頼主 ${views.length} 名の照合が完了しました`, `All ${views.length} clients verified`) : t(`${name} 已核对盖章`, `${name} を照合しました`, `${name} verified`));
  };
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      onToast(t(`已复制 ${picked.client.name} 的专属链接`, `${picked.client.name} 専用リンクをコピーしました`, `Link for ${picked.client.name} copied`));
    } catch {
      onToast(t('复制失败，请长按链接手动复制', 'コピーできませんでした。リンクを長押ししてコピーしてください', 'Could not copy. Select the link and copy it by hand'));
    }
  };

  const figures: ReadonlyArray<{ id: string; label: string; value: string; unit?: string; hint: string; tone?: string }> = [
    { id: 'copies', label: t('买到的份数', '確保した点数', 'Copies bought'), value: `${total.got}`, unit: `/ ${total.want}`, hint: t(`${booths.length} 个摊位合计`, `${booths.length} ブースの合計`, `Across ${booths.length} booths`) },
    { id: 'short', tone: shortItems > 0 ? 'danger' : undefined, label: t('少货待复核', '不足・要確認', 'Shortages to check'), value: `${shortItems}`, unit: t('件', '種', 'items'), hint: waiting.size > 0 ? t(`另有 ${waiting.size} 件现场未处理`, `ほか ${waiting.size} 種が現地で未処理`, `${waiting.size} more not handled yet`) : t('现场已全部处理', '現地分はすべて処理済み', 'Everything on the floor is handled') },
    { id: 'verified', label: t('已核对客户', '照合済みの依頼主', 'Clients verified'), value: `${sealedCount}`, unit: `/ ${views.length}`, hint: sealedCount === views.length ? t('可以逐个发送了', '順に送信できます', 'Ready to send') : t('对完实物再盖章', '現物を確認してから押印', 'Check the goods, then stamp') },
    { id: 'total', label: t('总金额', '合計金額', 'Grand total'), value: formatJpy(total.jpy), hint: total.paidJpy !== total.jpy ? t(`现场实付 ${formatJpy(total.paidJpy)}（含手填差额）`, `現地支払 ${formatJpy(total.paidJpy)}（手入力差額あり）`, `Floor cash paid: ${formatJpy(total.paidJpy)}`) : undivided > 0 ? t(`含 ${undivided} 份待分配`, `配分待ち ${undivided} 点を含む`, `Includes ${undivided} still to split`) : t('只算买到的', '確保分のみ', 'Bought copies only') },
  ];

  return (
    <div className="nx-stl">
      <section className="nx-kpi-strip" aria-label={t('对账总览', '精算の概況', 'Settlement overview')}>
        {figures.map(({ id, label, value, unit, hint, tone }) => (
          <div key={id} className="nx-kpi" data-tone={tone}><span className="nx-kpi-label">{label}</span><span className="nx-kpi-value">{value}{unit ? <small>{unit}</small> : null}</span><span className="nx-kpi-hint">{hint}</span></div>
        ))}
      </section>

      <section className="nx-panel" aria-labelledby="nx-stl-ledger-title">
        <div className="nx-panel-head">
          <h3 className="nx-panel-title" id="nx-stl-ledger-title">{t('按客户分货对账', '依頼主別の仕分けと照合', 'Reconcile by client')}</h3>
          <button type="button" className="nx-btn nx-btn--sm" onClick={() => onOpenStudio?.('field')}><ArrowLeft size={15} aria-hidden="true" />{t('回到跑摊现场补录', '現地に戻って追記', 'Back to Live Field')}</button>
        </div>
        <ul className="nx-stl-ledger">
          {buys.length > 0 ? <AllocationCard t={t} buys={buys} onGive={onBoothsChange ? give : undefined} /> : null}
          {views.map(view => <LedgerRow key={view.client.id} t={t} view={view} onToggle={() => toggleSeal(view)} />)}
        </ul>
      </section>

      <div className="nx-stl-fan" role="group" aria-label={t('选择客户总结长图', '依頼主のサマリー画像を選択', 'Pick a client summary')}>
        {views.map((view, index) => <FanCard key={view.client.id} t={t} view={view} offset={index - (views.length - 1) / 2} picked={view.client.id === picked.client.id} onPick={() => setPickedId(view.client.id)} />)}
      </div>

      <div className="nx-stl-view"><Receipt key={`${picked.client.id} ${options.layout}`} t={t} view={picked} waiting={waiting} options={options} note={note} /></div>

      <div className="nx-stl-side">
        <ImageBuilder t={t} options={options} note={note} onChange={setOptions} />
        <section className="nx-stl-send" aria-labelledby="nx-stl-side-title">
          <h3 className="nx-panel-title" id="nx-stl-side-title">{t(`把总结发给 ${picked.client.name}`, `${picked.client.name} さんへ送る`, `Send to ${picked.client.name}`)}</h3>
          <p>{picked.verified ? t('已经核对过，可以发送。', '照合済みです。送信できます。', 'Checked and ready to send.') : t('还没有核对。建议先对完实物再发。', 'まだ照合していません。現物を確認してから送るのがおすすめです。', 'Not checked yet. Compare it with the goods before you send it.')}</p>
          {picked.shortageQty > 0 ? <p className="nx-panel-note">{gapText(t, picked.gaps)}</p> : null}
          <div className="nx-stl-share">
            <code>{url}</code>
            <button type="button" className="nx-btn nx-btn--spark" onClick={copyLink}><Copy size={16} aria-hidden="true" />{t('复制发给客户', 'コピーして送る', 'Copy for client')}</button>
          </div>
          <p className="nx-panel-note">{t('这是原型的示例链接，还打不开客户页面。', '試作版のサンプルリンクのため、依頼主ページはまだ開けません。', 'This is a sample link from the prototype. The client page does not open yet.')}</p>
        </section>
      </div>
    </div>
  );
}
