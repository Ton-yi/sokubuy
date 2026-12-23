import './nextgen-lab.css';
import './nextgen-studios-b.css';
import { useState, type CSSProperties } from 'react';
import { ArrowLeft, Check, Copy, Stamp } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { formatJpy, tr } from './nextgen-i18n.ts';
import { buildClientSettlementSummaries } from './nextgen-model.ts';
import type { NextgenClientSettlement, NextgenFieldBooth, NextgenStudioId } from './nextgen-types.ts';

export interface SettlementHandoffStudioProps {
  booths: NextgenFieldBooth[];
  seals?: Readonly<Record<string, string>>;
  onSealsChange?: (next: Readonly<Record<string, string>>) => void;
  onOpenStudio?: (studio: NextgenStudioId) => void;
  onToast: (msg: string) => void;
}

/** zh / ja / en copy, and `tr` bound to the current locale. */
type Phrase = readonly [zh: string, ja: string, en: string];
type Translate = (...phrase: Phrase) => string;
type Line = NextgenClientSettlement['lines'][number];
/** Client id to the exact figures that were stamped. */
type Seals = Readonly<Record<string, string>>;
interface ClientView extends NextgenClientSettlement {
  /** Copies whose item is still untouched or deferred on the floor. They may yet be bought, so they are not a confirmed shortage. */
  waitingQty: number;
  /** Stamped earlier, then changed on the floor. */
  outdated: boolean;
}

const NOBODY: ReadonlySet<string> = new Set();
const CARD_LINES = 4;

const lineKey = (boothCode: string, itemName: string) => `${boothCode} ${itemName}`;
const lineId = (line: Line) => lineKey(line.boothCode, line.itemName);
const portalUrl = (shortTag: string) => `https://s.bbeday.cc/#portal=c109-${shortTag}`;

/** Items nobody has settled on the floor yet, as line ids. */
function waitingLines(booths: readonly NextgenFieldBooth[]): ReadonlySet<string> {
  return new Set(booths.flatMap(({ boothCode, items }) => items
    .filter(({ state }) => state === 'pending' || state === 'deferred')
    .map(({ name }) => lineKey(boothCode, name))));
}

/** A stamp vouches for exactly these figures. If the floor changes one of them, the stamp no longer matches and comes off. */
const sealOf = ({ lines }: NextgenClientSettlement, waiting: ReadonlySet<string>) => lines
  .map(line => `${lineId(line)} ${line.fulfilled}/${line.requested}${waiting.has(lineId(line)) ? ' waiting' : ''}`).join('\n');

function buildViews(booths: readonly NextgenFieldBooth[], waiting: ReadonlySet<string>, seals: Seals): ClientView[] {
  const verifiedIds = new Set(buildClientSettlementSummaries(booths, NOBODY)
    .filter(summary => seals[summary.client.id] === sealOf(summary, waiting))
    .map(({ client }) => client.id));
  return buildClientSettlementSummaries(booths, verifiedIds).map(summary => ({
    ...summary,
    waitingQty: summary.lines.reduce((sum, line) => sum + (waiting.has(lineId(line)) ? line.requested - line.fulfilled : 0), 0),
    outdated: !summary.verified && summary.client.id in seals,
  }));
}

/** What is missing, split into copies that are really short and copies nobody has tried to buy yet. */
function shortageText(t: Translate, { shortageQty, waitingQty }: ClientView): string {
  const short = shortageQty - waitingQty;
  if (short === 0) return t(`${waitingQty} 份现场未处理`, `${waitingQty} 点が現地で未処理`, `${waitingQty} not handled yet`);
  if (waitingQty === 0) return t(`少 ${short} 份`, `${short} 点不足`, `${short} short`);
  return t(`少 ${short} 份，另有 ${waitingQty} 份未处理`, `${short} 点不足、ほか ${waitingQty} 点は未処理`, `${short} short, ${waitingQty} not handled yet`);
}

function InkStamp({ t }: { t: Translate }) {
  return <span className="nx-stl-stamp">{t('已核对', '済み', 'VERIFIED')}</span>;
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
  const { client, requestedQty, fulfilledQty, shortageQty, waitingQty, totalJpy, verified, outdated } = view;
  return (
    <li className="nx-stl-row" data-runner-tone={client.tone} data-verified={verified}>
      <i className="nx-tsk-face" lang="ja" aria-hidden="true">{client.name.charAt(0)}</i>
      <div className="nx-stl-who">
        <span lang="ja">{client.name}</span>
        <small className="nx-mono">{t(`买到 ${fulfilledQty}/${requestedQty} 份`, `${fulfilledQty}/${requestedQty} 点を確保`, `${fulfilledQty} of ${requestedQty} bought`)}{outdated ? t('，现场数据有变，要重新核对', '、現地データが変わったため再照合が必要', ', changed on the floor since the last check') : ''}</small>
      </div>
      {shortageQty > 0 ? <span className={shortageQty > waitingQty ? 'nx-stl-short' : 'nx-stl-short nx-badge nx-badge--warn'}>{shortageText(t, view)}</span> : null}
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

function ReceiptLine({ t, line, waiting }: { t: Translate; line: Line; waiting: boolean }) {
  const { boothCode, circleName, itemName, requested, fulfilled, unitPriceJpy } = line;
  const missing = requested - fulfilled;
  const unit = formatJpy(unitPriceJpy);
  const status = missing === 0 ? `${fulfilled} × ${unit}`
    : waiting ? t(`${requested} 份未处理`, `${requested} 点は未処理`, `${requested} not handled yet`)
      : fulfilled === 0 ? t(`无货，少 ${missing} 份`, `完売、${missing} 点不足`, `Sold out, ${missing} short`)
        : t(`${fulfilled} × ${unit}，少 ${missing} 份`, `${fulfilled} × ${unit}、${missing} 点不足`, `${fulfilled} × ${unit}, ${missing} short`);
  return (
    <li className="nx-stl-line" data-short={missing > 0 && !waiting}>
      <span lang="ja">{itemName}</span><b className="nx-mono" data-num="">{formatJpy(fulfilled * unitPriceJpy)}</b>
      <small lang="ja">{boothCode} {circleName}</small><small data-num="">{status}</small>
    </li>
  );
}

/** The long image a client receives. `key` it by client so the paper slides in on every switch. */
function Receipt({ t, view, waiting }: { t: Translate; view: ClientView; waiting: ReadonlySet<string> }) {
  const { client, lines, totalJpy, fulfilledQty, verified } = view;
  return (
    <article className="nx-stl-receipt nx-enter" data-runner-tone={client.tone} aria-label={t(`${client.name} 的总结长图`, `${client.name} のサマリー画像`, `Summary image for ${client.name}`)}>
      <header className="nx-stl-top"><span lang="ja">即売会オーダーメイド</span><span className="nx-mono">C109 Day 1</span></header>
      <div className="nx-stl-client">
        <i className="nx-tsk-face" lang="ja" aria-hidden="true">{client.name.charAt(0)}</i>
        <span lang="ja">{client.name}{t('', ' 様', '')}</span>
        {verified ? <InkStamp t={t} /> : <span className="nx-badge">{t('待核对', '照合待ち', 'Not verified')}</span>}
      </div>
      <ul>{lines.map(line => <ReceiptLine key={lineId(line)} t={t} line={line} waiting={waiting.has(lineId(line))} />)}</ul>
      <div className="nx-stl-total"><span>{t(`合计 ${fulfilledQty} 份`, `合計 ${fulfilledQty} 点`, `Total, ${fulfilledQty} pcs`)}</span><b>{formatJpy(totalJpy)}</b></div>
      <div className="nx-stl-bars" aria-hidden="true" />
    </article>
  );
}

export function SettlementHandoffStudio({ booths, seals: controlledSeals, onSealsChange, onOpenStudio, onToast }: SettlementHandoffStudioProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [localSeals, setLocalSeals] = useState<Seals>({});
  const seals = controlledSeals ?? localSeals;
  const [pickedId, setPickedId] = useState<string | null>(null);

  const waiting = waitingLines(booths);
  const views = buildViews(booths, waiting, seals);
  const picked = views.find(({ client }) => client.id === pickedId) ?? views[0];
  const total = views.reduce((sum, view) => ({ got: sum.got + view.fulfilledQty, want: sum.want + view.requestedQty, jpy: sum.jpy + view.totalJpy }), { got: 0, want: 0, jpy: 0 });
  const shortItems = booths.flatMap(({ items }) => items).filter(({ state }) => state === 'partial' || state === 'soldout').length;
  const sealedCount = views.filter(({ verified }) => verified).length;
  const url = portalUrl(picked.client.shortTag);

  /** Stamps or un-stamps a client and brings that card to the front, so the ink lands where the eye goes next. */
  const toggleSeal = (view: ClientView) => {
    const { client: { id, name }, verified, waitingQty } = view;
    const { [id]: _dropped, ...rest } = seals;
    const nextSeals: Seals = verified ? rest : { ...rest, [id]: sealOf(view, waiting) };
    if (onSealsChange) onSealsChange(nextSeals);
    else setLocalSeals(nextSeals);
    setPickedId(id);
    if (verified) onToast(t(`已撤回 ${name} 的核对章`, `${name} の照合印を取り消しました`, `Stamp removed for ${name}`));
    else if (waitingQty > 0) onToast(t(`${name} 已核对，还有 ${waitingQty} 份现场未处理`, `${name} を照合しました。${waitingQty} 点は現地で未処理です`, `${name} verified. ${waitingQty} pcs are still open on the floor`));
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
    { id: 'total', label: t('总金额', '合計金額', 'Grand total'), value: formatJpy(total.jpy), hint: t('只算买到的', '確保分のみ', 'Bought copies only') },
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
        <ul className="nx-stl-ledger">{views.map(view => <LedgerRow key={view.client.id} t={t} view={view} onToggle={() => toggleSeal(view)} />)}</ul>
      </section>

      <div className="nx-stl-fan" role="group" aria-label={t('选择客户总结长图', '依頼主のサマリー画像を選択', 'Pick a client summary')}>
        {views.map((view, index) => <FanCard key={view.client.id} t={t} view={view} offset={index - (views.length - 1) / 2} picked={view.client.id === picked.client.id} onPick={() => setPickedId(view.client.id)} />)}
      </div>

      <div className="nx-stl-view"><Receipt key={picked.client.id} t={t} view={picked} waiting={waiting} /></div>

      <section className="nx-stl-side" aria-labelledby="nx-stl-side-title">
        <h3 className="nx-panel-title" id="nx-stl-side-title">{t(`把总结发给 ${picked.client.name}`, `${picked.client.name} さんへ送る`, `Send to ${picked.client.name}`)}</h3>
        <p>{picked.verified ? t('已经核对过，可以发送。', '照合済みです。送信できます。', 'Checked and ready to send.') : t('还没有核对。建议先对完实物再发。', 'まだ照合していません。現物を確認してから送るのがおすすめです。', 'Not checked yet. Compare it with the goods before you send it.')}</p>
        {picked.shortageQty > 0 ? <p className="nx-panel-note">{shortageText(t, picked)}</p> : null}
        <div className="nx-stl-share">
          <code>{url}</code>
          <button type="button" className="nx-btn nx-btn--spark" onClick={copyLink}><Copy size={16} aria-hidden="true" />{t('复制发给客户', 'コピーして送る', 'Copy for client')}</button>
        </div>
        <p className="nx-panel-note">{t('这是原型的示例链接，还打不开客户页面。', '試作版のサンプルリンクのため、依頼主ページはまだ開けません。', 'This is a sample link from the prototype. The client page does not open yet.')}</p>
      </section>
    </div>
  );
}
