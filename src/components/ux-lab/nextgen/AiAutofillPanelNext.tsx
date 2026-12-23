import './nextgen-lab.css';
import './nextgen-studios-b.css';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ArrowRight, Check, Link2, Minus, Plus, RotateCcw, X } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { NEXTGEN_CLIENTS, createInitialAiCropItems } from './nextgen-fixtures.ts';
import { formatJpy, tr } from './nextgen-i18n.ts';
import { computeAiAllocationSummary } from './nextgen-model.ts';
import type { NextgenAiCropItem, NextgenTaskCard } from './nextgen-types.ts';

export interface AiBoothRef { boothCode: string; circleName: string }
export interface AiImportResult extends AiBoothRef {
  items: NextgenAiCropItem[];
  summary: ReturnType<typeof computeAiAllocationSummary>;
  sourceUrl: string;
}
export interface AiAutofillPanelNextProps {
  open: boolean;
  /** Pasted link or image name. Shown as the source only: the prototype always reads its built-in sample menu. */
  initialUrl?: string;
  /** Booth the recognised items go to. Defaults to the sample circle. */
  booth?: AiBoothRef;
  onClose: () => void;
  onImport: (result: AiImportResult) => void;
  onToast: (msg: string) => void;
}

/** zh / ja / en copy, and `tr` bound to the current locale. */
type Phrase = readonly [zh: string, ja: string, en: string];
type Translate = (...phrase: Phrase) => string;
export type ArtMotifKind = NextgenTaskCard['motif'] | 'set';

export const SAMPLE_BOOTH: AiBoothRef = { boothCode: '東A-12a', circleName: '蒼月書房' };
/** The menu is drawn 400 x 500, so a cropBox percentage maps to 4 units across and 5 down. */
const [PRINT_W, PRINT_H] = [400, 500];
/** Beam travel, pause before a cropped card lifts off, and the moment the last card has landed. */
const [SWEEP_MS, LIFT_MS, SCAN_MS] = [1500, 140, 2080];
const PRINT: Partial<Record<string, { motif: ArtMotifKind; label: string }>> = {
  'ai-1': { motif: 'set', label: '新刊フルセット' }, 'ai-2': { motif: 'book', label: '新刊単品' }, 'ai-3': { motif: 'acrylic', label: 'アクスタ' },
  'ai-4': { motif: 'poster', label: 'B2タペストリー' }, 'ai-5': { motif: 'goods', label: 'ミニ色紙' },
};
const MOON = 'M6 -16A17 17 0 1 0 16 6A13 13 0 0 1 6 -16Z';
const STAR = 'M0 -9L2.6 -2.6L9 0L2.6 2.6L0 9L-2.6 2.6L-9 0L-2.6 -2.6Z';

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const copiesOf = (item: NextgenAiCropItem) => Object.values(item.allocations).reduce((sum, qty) => sum + qty, 0);
/** A crop locks at the exact moment the beam clears its lower edge. */
const lockAt = ({ cropBox }: NextgenAiCropItem) => Math.round(((cropBox.y + cropBox.h) / 100) * SWEEP_MS);
const prefersCalm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Goods artwork shared by the menu, its cropped thumbnails and the gallery posters. Centred on (0, 0), about 120 units wide. */
export function ArtMotif({ kind }: { kind: ArtMotifKind }) {
  switch (kind) {
    case 'set': // tote bag with the new book behind it
      return (
        <g>
          <g transform="translate(26 -4) rotate(7) scale(0.86)"><ArtMotif kind="book" /></g>
          <path className="nx-art-line" d="M-42 -8C-42 -50 -8 -50 -8 -8" />
          <path className="nx-art-sheet" d="M-57 -12H7L11 56H-61Z" />
          <path className="nx-art-mid" d={MOON} transform="translate(-25 18)" />
          <path className="nx-art-deep" d="M-42 44H-8V48H-42Z" />
        </g>
      );
    case 'book': // moon over a night sea
      return (
        <g>
          <path className="nx-art-ink" d="M-35 -49H47V59H-35Z" opacity={0.16} />
          <rect className="nx-art-deep" x={-41} y={-56} width={82} height={108} rx={3} />
          <path className="nx-art-pop" d={MOON} transform="translate(10 -18) scale(1.15)" />
          <path className="nx-art-mid" d="M-41 22C-26 10 -10 28 8 18S32 12 41 20V49Q41 52 38 52H-38Q-41 52 -41 49Z" />
          <path className="nx-art-soft" d="M-41 36C-22 26 -4 42 14 33S34 30 41 34V49Q41 52 38 52H-38Q-41 52 -41 49Z" />
          <path className="nx-art-paper" d="M-26 -45H4V-41H-26ZM-26 -36H-10V-33H-26Z" />
          <path className="nx-art-ink" d="M-38 -56H-34V52H-38Q-41 52 -41 49V-53Q-41 -56 -38 -56Z" opacity={0.4} />
        </g>
      );
    case 'acrylic': // cloaked figure in a clear stand
      return (
        <g>
          <ellipse className="nx-art-mid" cx={0} cy={50} rx={42} ry={9} />
          <ellipse className="nx-art-soft" cx={0} cy={46} rx={42} ry={9} />
          <path className="nx-art-sheet" d="M-31 46V-20C-31 -68 31 -68 31 -20V46Z" />
          <path className="nx-art-deep" d="M0 -14C18 -10 22 20 25 41H-25C-22 20 -18 -10 0 -14Z" />
          <path className="nx-art-mid" d="M-24 32C-8 26 8 38 24 32L25 41H-25Z" />
          <path className="nx-art-ink" d="M-17 -25C-19 -52 19 -52 17 -25L15 -7H-15Z" />
          <circle className="nx-art-paper" cx={0} cy={-24} r={11} />
          <path className="nx-art-ink" d="M-13 -26C-10 -42 10 -42 13 -26C5 -32 -3 -34 -13 -26Z" />
          <path className="nx-art-line" d="M-4.5 -23V-20.5M4.5 -23V-20.5" />
          <path className="nx-art-pop" d={STAR} transform="translate(20 -42)" />
        </g>
      );
    case 'poster': // hanging tapestry, traveller in front of a full moon
      return (
        <g>
          <path className="nx-art-line" d="M-22 -58L0 -70L22 -58" />
          <rect className="nx-art-deep" x={-37} y={-56} width={74} height={108} />
          <circle className="nx-art-pop" cx={0} cy={-16} r={25} />
          <path className="nx-art-ink" d="M0 -20C5 -20 7 -16 7 -12C7 -8 15 4 17 22H-17C-15 4 -7 -8 -7 -12C-7 -16 -5 -20 0 -20Z" />
          <path className="nx-art-mid" d="M-37 22C-22 8 -6 14 4 20S28 10 37 16V52H-37Z" />
          <path className="nx-art-soft" d="M-37 36C-18 26 2 40 18 32S32 28 37 30V52H-37Z" />
          <path className="nx-art-paper" d={STAR} transform="translate(-24 -42) scale(0.5)" />
          <path className="nx-art-ink" d="M-41 -60H41V-55H-41ZM-41 51H41V56H-41Z" />
        </g>
      );
    case 'goods': // a pair of foil-stamped shikishi boards
      return (
        <g>
          <g transform="translate(-22 -6) rotate(-8)">
            <rect className="nx-art-sheet" x={-31} y={-35} width={62} height={70} rx={3} />
            <rect className="nx-art-deep" x={-24} y={-28} width={48} height={48} rx={2} />
            <path className="nx-art-pop" d={MOON} transform="translate(0 -4)" />
          </g>
          <g transform="translate(24 8) rotate(7)">
            <rect className="nx-art-sheet" x={-31} y={-35} width={62} height={70} rx={3} />
            <rect className="nx-art-mid" x={-24} y={-28} width={48} height={48} rx={2} />
            <path className="nx-art-pop" d={STAR} transform="translate(-4 -8) scale(1.7)" />
            <path className="nx-art-paper" d={STAR} transform="translate(13 9) scale(0.7)" />
          </g>
        </g>
      );
  }
}

/** One product zone, drawn in the menu's own coordinates so a thumbnail is a true crop of the same print. */
function ZoneArt({ item }: { item: NextgenAiCropItem }) {
  const [x, y, w, h] = zoneOf(item);
  const { motif, label } = PRINT[item.id] ?? { motif: 'goods' as const, label: item.title };
  const tall = h > 150;
  const [textX, textY] = tall ? [x + w / 2, y + h - 34] : [x + 92, y + h / 2 - 2];
  return (
    <g data-palette={item.palette}>
      <rect className="nx-art-tile" x={x} y={y} width={w} height={h} rx={8} />
      <g transform={tall ? `translate(${x + w / 2} ${y + 74}) scale(0.94)` : `translate(${x + 46} ${y + h / 2}) scale(0.72)`}><ArtMotif kind={motif} /></g>
      <text className="nx-art-type" x={textX} y={textY} fontSize={15} textAnchor={tall ? 'middle' : 'start'}>{label}</text>
      <text className="nx-art-type" x={textX} y={textY + 21} fontSize={17} textAnchor={tall ? 'middle' : 'start'}>{formatJpy(item.priceJpy)}</text>
    </g>
  );
}

function zoneOf({ cropBox }: NextgenAiCropItem): [x: number, y: number, w: number, h: number] {
  return [(cropBox.x * PRINT_W) / 100, (cropBox.y * PRINT_H) / 100, (cropBox.w * PRINT_W) / 100, (cropBox.h * PRINT_H) / 100];
}

function MenuPoster({ booth, items }: { booth: AiBoothRef; items: readonly NextgenAiCropItem[] }) {
  return (
    <svg className="nx-art" viewBox={`0 0 ${PRINT_W} ${PRINT_H}`} lang="ja" aria-hidden="true">
      <rect className="nx-art-ground" width={PRINT_W} height={PRINT_H} />
      <text className="nx-art-type" x={24} y={38} fontSize={26}>{booth.circleName}</text>
      <text className="nx-art-type" x={24} y={58} fontSize={13.5}>C109 新刊お品書き</text>
      <path className="nx-art-pop" d={MOON} transform="translate(262 38)" />
      <rect className="nx-art-deep" x={288} y={22} width={88} height={34} rx={7} />
      <text className="nx-art-type nx-art-on" x={332} y={45} fontSize={15} textAnchor="middle">{booth.boothCode}</text>
      {items.map(item => <ZoneArt key={item.id} item={item} />)}
      <text className="nx-art-type" x={24} y={483} fontSize={12}>数量限定です。売り切れの際はご容赦ください。</text>
    </svg>
  );
}

function AllocationMatrix({ t, items, focus, onFocus, onSet }: {
  t: Translate; items: readonly NextgenAiCropItem[]; focus: string | null;
  onFocus: (clientId: string | null) => void; onSet: (itemId: string, clientId: string, qty: number) => void;
}) {
  const cols = NEXTGEN_CLIENTS.map(client => (client.id === focus ? 'minmax(124px, 2.2fr)' : 'minmax(0, 1fr)')).join(' ');
  return (
    <section className="nx-ai-split nx-enter" aria-labelledby="nx-ai-split-title">
      <div className="nx-panel-head">
        <h4 className="nx-panel-title" id="nx-ai-split-title">{t('多客户聚焦选取', '依頼主ごとの割り当て', 'Split between clients')}</h4>
        <span className="nx-panel-note">{t('点格子在 0、1、2 之间切换，点客户名单独填这一位', 'マスをタップで 0・1・2 を切替、名前をタップで1名に集中', 'Tap a cell for 0, 1, 2. Tap a name to fill one client')}</span>
      </div>
      {items.length === 0 ? <p className="nx-empty">{t('还没有勾选商品。先在上面勾选要买的。', '商品が選ばれていません。上のリストで選んでください。', 'No items are ticked. Tick the ones to buy above.')}</p> : (
        <div className="nx-ai-matrix" style={{ '--nx-cols': cols } as CSSProperties}>
          <div className="nx-ai-mrow" data-head="">
            {NEXTGEN_CLIENTS.map(({ id, name, tone }) => (
              <button key={id} type="button" className="nx-ai-client" data-runner-tone={tone} aria-pressed={focus === id} onClick={() => onFocus(focus === id ? null : id)}>
                <i className="nx-tsk-face" lang="ja" aria-hidden="true">{name.charAt(0)}</i><span lang="ja">{name}</span>
              </button>
            ))}
          </div>
          {items.map(item => {
            const copies = copiesOf(item);
            const { limitPerPerson: limit } = item;
            return (
              <div key={item.id} className="nx-ai-mrow" role="group" aria-label={item.title}>
                <div className="nx-ai-mname">
                  <strong lang="ja">{item.title}</strong>
                  {copies === 0 ? <span className="nx-badge" data-tone="warn">{t('未分配，不会导入', '未割当・取込対象外', 'Unassigned, skipped')}</span>
                    : limit !== null && copies > limit ? <span className="nx-badge" data-tone="warn">{t(`共 ${copies} 份，要分 ${Math.ceil(copies / limit)} 单`, `計 ${copies} 点・${Math.ceil(copies / limit)} 会計に分割`, `${copies} pcs, needs ${Math.ceil(copies / limit)} orders`)}</span>
                      : <span className="nx-badge">{t(`共 ${copies} 份`, `計 ${copies} 点`, `${copies} pcs`)}</span>}
                </div>
                {NEXTGEN_CLIENTS.map(({ id, name, tone }) => {
                  const qty = item.allocations[id] ?? 0;
                  const set = (next: number) => onSet(item.id, id, Math.min(9, Math.max(0, next)));
                  return id === focus ? (
                    <div key={id} className="nx-ai-cell" data-runner-tone={tone} data-focus="" data-filled={qty > 0}>
                      <button type="button" aria-disabled={qty === 0} aria-label={t(`${name} 减一份`, `${name} を1点減らす`, `One less for ${name}`)} onClick={() => set(qty - 1)}><Minus size={17} aria-hidden="true" /></button>
                      <output className="nx-mono">{qty}</output>
                      <button type="button" aria-disabled={qty === 9} aria-label={t(`${name} 加一份`, `${name} を1点増やす`, `One more for ${name}`)} onClick={() => set(qty + 1)}><Plus size={17} aria-hidden="true" /></button>
                    </div>
                  ) : (
                    <button key={id} type="button" className="nx-ai-cell nx-mono" data-runner-tone={tone} data-filled={qty > 0} onClick={() => set(qty >= 2 ? 0 : qty + 1)}
                      aria-label={t(`${name} ${qty} 份，点一下切换`, `${name} ${qty} 点、タップで切替`, `${name}, ${qty}. Tap to change`)}>{qty}</button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function AutofillTheater({ initialUrl = '', booth = SAMPLE_BOOTH, onClose, onImport, onToast }: Omit<AiAutofillPanelNextProps, 'open'>) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [items, setItems] = useState(createInitialAiCropItems);
  const [run, setRun] = useState(1);
  const [scanning, setScanning] = useState(true);
  const [hovered, setHovered] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const cards = useRef<HTMLOListElement>(null);

  const lit = hovered ?? pinned;
  const ready = scanning ? [] : items.filter(item => item.selected && copiesOf(item) > 0);
  const summary = computeAiAllocationSummary(ready);
  const { selectedCount, totalCopies, totalJpy, perClient } = summary;

  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    root.current?.scrollIntoView({ block: 'start', behavior: prefersCalm() ? 'auto' : 'smooth' });
  }, []);
  useEffect(() => {
    if (!scanning) return;
    const timer = window.setTimeout(() => {
      setScanning(false);
      onToast(t(`识别完成，裁出 ${items.length} 件商品`, `解析完了：${items.length} 点を切り抜きました`, `Done. ${items.length} items cropped`));
    }, prefersCalm() ? 0 : SCAN_MS);
    return () => window.clearTimeout(timer);
  }, [scanning]);

  const patch = (id: string, change: (item: NextgenAiCropItem) => Partial<NextgenAiCropItem>) => setItems(prev => prev.map(item => (item.id === id ? { ...item, ...change(item) } : item)));
  /** Replays the sweep. Ticks and quantities already entered are kept. */
  const rescan = () => { if (!scanning) { setRun(run + 1); setPinned(null); setScanning(true); } };
  const pin = (id: string) => {
    setPinned(prev => (prev === id ? null : id));
    cards.current?.querySelector(`[data-item="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => { if (event.key === 'Escape') onClose(); };

  return (
    <section ref={root} className="nx-ai" tabIndex={-1} aria-labelledby="nx-ai-title" aria-busy={scanning} onKeyDown={onKeyDown}>
      <div className="nx-ai-head">
        <span className="nx-ai-booth" lang="ja"><b className="nx-mono">{booth.boothCode}</b>{booth.circleName}</span>
        <div className="nx-ai-head-copy">
          <h3 id="nx-ai-title">{scanning ? t('正在识别品书', 'お品書きを解析中', 'Reading the menu') : t(`识别出 ${items.length} 件商品`, `${items.length} 点を検出`, `${items.length} items found`)}</h3>
          {initialUrl ? <p><Link2 size={13} aria-hidden="true" /><span>{initialUrl}</span></p> : null}
        </div>
        <button type="button" className="nx-btn" aria-disabled={scanning} onClick={rescan}><RotateCcw size={15} aria-hidden="true" />{t('重新扫描', '再スキャン', 'Scan again')}</button>
        <button type="button" className="nx-btn nx-btn--icon nx-btn--ghost" aria-label={t('关闭识别面板', '解析パネルを閉じる', 'Close the scan panel')} onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </div>

      <div key={run} className="nx-ai-theater" style={{ '--nx-sweep': `${SWEEP_MS}ms` } as CSSProperties}>
        <div className="nx-ai-stage">
          <div className="nx-ai-sheet">
            <MenuPoster booth={booth} items={items} />
            {items.map((item, index) => (
              <button key={item.id} type="button" className="nx-ai-crop" data-lit={lit === item.id} data-on={item.selected} aria-pressed={pinned === item.id}
                aria-label={t(`${index + 1} ${item.title}，在列表中高亮`, `${index + 1} ${item.title}、リストで強調`, `${index + 1} ${item.title}, highlight in the list`)}
                style={{ left: `${item.cropBox.x}%`, top: `${item.cropBox.y}%`, width: `${item.cropBox.w}%`, height: `${item.cropBox.h}%`, '--nx-delay': `${lockAt(item)}ms` } as CSSProperties}
                onPointerEnter={() => setHovered(item.id)} onPointerLeave={() => setHovered(null)} onClick={() => pin(item.id)}><b>{index + 1}</b></button>
            ))}
            <i className="nx-ai-beam" aria-hidden="true" />
          </div>
          <p className="nx-panel-note">{t('原型不联网，固定识别这张内置样例品书', '試作版は通信せず、内蔵のサンプルお品書きを解析します', 'This prototype stays offline and always reads this built-in sample')}</p>
        </div>
        <ol ref={cards} className="nx-ai-cards" inert={scanning}>
          {items.map((item, index) => {
            const lift = (item.cropBox.y + item.cropBox.h / 2 - ((index + 0.5) * 100) / items.length) * 4.6;
            return (
              <li key={item.id} className="nx-ai-card" data-item={item.id} data-lit={lit === item.id} data-on={item.selected} style={{ '--nx-delay': `${lockAt(item) + LIFT_MS}ms`, '--nx-lift': `${Math.round(lift)}px` } as CSSProperties}
                onPointerEnter={() => setHovered(item.id)} onPointerLeave={() => setHovered(null)} onFocus={() => setPinned(item.id)}>
                <label className="nx-ai-pick">
                  <input className="ux-visually-hidden" type="checkbox" checked={item.selected} onChange={() => patch(item.id, ({ selected }) => ({ selected: !selected }))} />
                  <span className="nx-ai-check" aria-hidden="true"><Check size={15} strokeWidth={3.2} /></span>
                  <svg className="nx-art nx-ai-thumb" viewBox={zoneOf(item).join(' ')} aria-hidden="true"><ZoneArt item={item} /></svg>
                  <span className="nx-ai-card-copy" lang="ja"><strong><b className="nx-mono">{index + 1}</b> {item.title}</strong><small>{item.subtitle}</small></span>
                  <span className="nx-ai-card-price"><b className="nx-mono">{formatJpy(item.priceJpy)}</b>{item.limitPerPerson === null ? null : <span className="nx-badge" data-tone="warn">{t(`每人限 ${item.limitPerPerson}`, `1人 ${item.limitPerPerson} 点まで`, `Limit ${item.limitPerPerson} each`)}</span>}</span>
                </label>
              </li>
            );
          })}
        </ol>
      </div>

      {scanning ? null : <AllocationMatrix t={t} items={items.filter(item => item.selected)} focus={focus} onFocus={setFocus} onSet={(itemId, clientId, qty) => patch(itemId, ({ allocations }) => ({ allocations: { ...allocations, [clientId]: qty } }))} />}

      <div className="nx-ai-dock">
        <ul className="nx-ai-dock-clients" aria-label={t('各客户小计', '依頼主別の小計', 'Subtotal by client')}>
          {NEXTGEN_CLIENTS.map(({ id, name, tone }) => (
            <li key={id} data-runner-tone={tone} data-focus={focus === id}><i className="nx-tsk-face" lang="ja" aria-hidden="true">{name.charAt(0)}</i><span lang="ja">{name}</span><b className="nx-mono">×{perClient[id]?.copies ?? 0}</b><small className="nx-mono">{formatJpy(perClient[id]?.jpy ?? 0)}</small></li>
          ))}
        </ul>
        <div className="nx-ai-dock-total">
          <span className="nx-mono">{t(`${selectedCount} 件，共 ${totalCopies} 份`, `${selectedCount} 種・計 ${totalCopies} 点`, `${plural(selectedCount, 'item')}, ${totalCopies} pcs`)}</span>
          <b key={totalJpy} className="nx-mono" data-flash={scanning ? undefined : ''}>{formatJpy(totalJpy)}</b>
        </div>
        <button type="button" className="nx-btn nx-btn--spark" disabled={totalCopies === 0} onClick={() => onImport({ ...booth, items: ready, summary, sourceUrl: initialUrl })}>
          {scanning ? t('识别中', '解析中', 'Reading') : totalCopies === 0 ? t('先给客户分配数量', '先に数量を割り当て', 'Assign copies first') : t('一键导入任务清单', 'タスクへ一括取込', 'Import to task list')}<ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** Give it a new `key` per scan request, so every request starts from a fresh menu. */
export function AiAutofillPanelNext({ open, ...props }: AiAutofillPanelNextProps) {
  return open ? <AutofillTheater {...props} /> : null;
}
