import { useId, useState, type CSSProperties } from 'react';
import { Coins, Minus, Plus, Radio, RotateCcw, Sparkles, Stamp, Users } from 'lucide-react';
import { useLocale } from '../../i18n/index.ts';
import { fillPromoCopy, resolvePromoCopy, type PromoCopy } from './promo-i18n.ts';

type PlaygroundCopy = PromoCopy['playground'];

/** Staggers entrance animations from CSS. */
const order = (index: number) => ({ '--promo-i': index }) as CSSProperties;

function CardHead({ id, title, description }: { id: string; title: string; description: string }) {
  return (
    <header className="promo-card-head">
      <h3 id={id}>{title}</h3>
      <p>{description}</p>
    </header>
  );
}

/* ------------------------------------------------------------ 1 · Stamps */

type Outcome = 'all' | 'partial' | 'out';

const TASK = { code: '東1 ア-01ab', item: 'C109 新刊限定セット', requested: 3 } as const;

function StampCard({ copy }: { copy: PlaygroundCopy['stamp'] }) {
  const titleId = useId();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [partialQty, setPartialQty] = useState(2);
  const stamps: readonly { id: Outcome; glyph: string; word: string; bought: number }[] = [
    { id: 'all', glyph: copy.glyphAll, word: copy.wordAll, bought: TASK.requested },
    { id: 'partial', glyph: copy.glyphPartial, word: copy.wordPartial, bought: partialQty },
    { id: 'out', glyph: copy.glyphOut, word: copy.wordOut, bought: 0 },
  ];
  const active = stamps.find(({ id }) => id === outcome);
  // A partial buy is at least one copy and always short of the full request.
  const atMin = partialQty <= 1;
  const atMax = partialQty >= TASK.requested - 1;
  const step = (delta: 1 | -1) => setPartialQty(qty => Math.min(TASK.requested - 1, Math.max(1, qty + delta)));

  return (
    <article className="promo-card promo-card--stamp" aria-labelledby={titleId}>
      <CardHead id={titleId} title={copy.title} description={copy.description} />

      <div className="promo-task" data-outcome={outcome ?? 'pending'}>
        <p className="promo-task-code" lang="ja">{TASK.code}</p>
        <p className="promo-task-item" lang="ja">{TASK.item} <b>×{TASK.requested}</b></p>
        <div className="promo-task-meta" role="status">
          <span className="promo-pill" data-outcome={outcome ?? 'pending'}>
            {active ? `${active.word} ${active.bought}/${TASK.requested}` : copy.wordPending}
          </span>
          <span className="promo-sync" data-live={active ? true : undefined}>
            <Users size={13} aria-hidden="true" />{active ? copy.synced : copy.syncWaiting}
          </span>
        </div>
        {/* The key remounts the seal, so the stamping animation runs for every new result. */}
        {active && <span key={active.id} className="promo-seal" data-outcome={active.id} aria-hidden="true">{active.glyph}</span>}
      </div>

      <div className="promo-stamps" role="group" aria-label={copy.groupAria}>
        {stamps.map(({ id, glyph, word }) => (
          <button key={id} type="button" className="promo-stamp" data-outcome={id} aria-pressed={id === outcome}
            onClick={() => setOutcome(id === outcome ? null : id)}>
            <b aria-hidden="true">{glyph}</b>
            <span>{word}</span>
          </button>
        ))}
      </div>

      {outcome === 'partial' && (
        <div className="promo-stepper" role="group" aria-label={copy.stepperAria}>
          {/* aria-disabled keeps keyboard focus on the button when it reaches the limit. */}
          <button type="button" aria-label={copy.decrease} aria-disabled={atMin || undefined} onClick={() => step(-1)}>
            <Minus size={16} aria-hidden="true" />
          </button>
          <span className="promo-stepper-value"><b>{partialQty}</b> / {TASK.requested}</span>
          <button type="button" aria-label={copy.increase} aria-disabled={atMax || undefined} onClick={() => step(1)}>
            <Plus size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      <p className="promo-card-hint">{outcome ? copy.hintUndo : copy.hintPending}</p>
    </article>
  );
}

/* ------------------------------------------------------------- 2 · Route */

type Point = readonly [x: number, y: number];
type Leg = readonly [from: Point, to: Point];

/** Booth positions, listed clockwise around the hall from the entrance. */
const BOOTHS: readonly Point[] = [
  [40, 170], [40, 100], [60, 38], [140, 30], [225, 34], [318, 44], [322, 112], [300, 176], [180, 180],
];
const ISLANDS_X: readonly number[] = [88, 136, 184, 232];
/** Scale of the sample hall: the original order comes to 1.84 km. */
const KM_PER_UNIT = 0.00165;

function crossingOf([[ax, ay], [bx, by]]: Leg, [[cx, cy], [dx, dy]]: Leg): Point | null {
  const det = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (det === 0) return null;
  const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / det;
  const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / det;
  return t > 0 && t < 1 && u > 0 && u < 1 ? [ax + t * (bx - ax), ay + t * (by - ay)] : null;
}

/** Distance and crossings come from the drawn geometry, so the figures always match the picture. */
function planRoute(stops: readonly number[]) {
  const points = stops.map(index => BOOTHS[index]);
  const legs = points.slice(1).map((to, index): Leg => [points[index], to]);
  // Neighbouring legs share a booth, so each leg is only checked from the one after next.
  const crossings = legs.flatMap((leg, index) => legs.slice(index + 2)
    .map(other => crossingOf(leg, other)).filter((hit): hit is Point => hit !== null));
  const km = legs.reduce((sum, [[ax, ay], [bx, by]]) => sum + Math.hypot(bx - ax, by - ay), 0) * KM_PER_UNIT;
  return { stops, crossings, km, line: points.map(point => point.join(',')).join(' ') };
}

const BEFORE = planRoute([0, 2, 1, 4, 3, 7, 6, 8, 5]);
const AFTER = planRoute([0, 1, 2, 3, 4, 5, 6, 7, 8]);
const SAVED_PERCENT = Math.round((1 - AFTER.km / BEFORE.km) * 100);

function RouteCard({ copy }: { copy: PlaygroundCopy['route'] }) {
  const titleId = useId();
  const [optimized, setOptimized] = useState(false);
  const route = optimized ? AFTER : BEFORE;
  const mode = optimized ? 'after' : 'before';
  const distance = `${route.km.toFixed(2)} km`;
  const crossings = fillPromoCopy(copy.crossings, { n: route.crossings.length });
  const tone = optimized ? 'var(--ui-accent)' : 'var(--ui-danger-fg)';

  return (
    <article className="promo-card promo-card--route" data-mode={mode} aria-labelledby={titleId}>
      <CardHead id={titleId} title={copy.title} description={copy.description} />

      <svg className="promo-route-map" viewBox="0 0 360 210" role="img"
        aria-label={fillPromoCopy(copy.mapAria, { crossings, distance })}>
        <rect className="promo-route-floor" x="1" y="1" width="358" height="208" rx="12"
          fill="var(--ui-surface-low)" stroke="var(--ui-border-subtle)" />
        {ISLANDS_X.map(x => (
          <g key={x} className="promo-route-island" stroke="var(--ui-border-subtle)">
            <rect x={x} y="64" width="32" height="88" rx="4" fill="var(--ui-surface-high)" />
            <path d={`M${x + 16} 64v88M${x} 86h32M${x} 108h32M${x} 130h32`} fill="none" />
          </g>
        ))}
        <text className="promo-route-entrance" x="40" y="200" textAnchor="middle" fontSize="11" fill="var(--ui-ink-muted)">
          {copy.entrance}
        </text>
        {/* pathLength 1 lets CSS draw either route with the same dash animation. */}
        <polyline key={mode} className="promo-route-line" points={route.line} pathLength={1} fill="none"
          stroke={tone} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        {route.crossings.map(([x, y], index) => (
          <path key={`${mode}-${index}`} className="promo-route-cross" style={order(index)}
            d={`M${x - 6} ${y - 6}l12 12m0 -12l-12 12`} fill="none" stroke="var(--ui-ink)" strokeWidth="2.5" strokeLinecap="round" />
        ))}
        {BOOTHS.map(([x, y], booth) => {
          const stop = route.stops.indexOf(booth) + 1;
          return (
            <g key={booth} className="promo-route-node" transform={`translate(${x} ${y})`}>
              <circle r="11" fill="var(--ui-surface-lowest)" stroke={tone} strokeWidth="2" />
              <text key={`${mode}-${stop}`} className="promo-route-stop" style={order(stop)} y="4" textAnchor="middle"
                fontSize="12" fontWeight="700" fill="var(--ui-ink)">{stop}</text>
            </g>
          );
        })}
      </svg>

      <div className="promo-route-figures" role="status">
        <span className="promo-pill" data-mode={mode}>{optimized ? copy.after : copy.before}</span>
        <strong>{distance}{optimized && <em className="promo-route-saved"> · -{SAVED_PERCENT}%</em>}</strong>
        <span className="promo-route-crossings">{crossings}</span>
        {optimized && <span className="promo-sync" data-live><Radio size={13} aria-hidden="true" />{copy.synced}</span>}
      </div>

      <button type="button" className="promo-route-run" data-mode={mode} onClick={() => setOptimized(value => !value)}>
        {optimized ? <RotateCcw size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
        {optimized ? copy.revert : copy.run}
      </button>
    </article>
  );
}

/* ----------------------------------------------------------- 3 · Summary */

type Cover = 'book' | 'stand' | 'badge';
type Layout = 'receipt' | 'catalog';

const SUMMARY_LINES: readonly { code: string; name: string; qty: number; unitJpy: number; cover: Cover }[] = [
  { code: '東1 ア-01ab', name: 'C109 新刊限定セット', qty: 3, unitJpy: 2000, cover: 'book' },
  { code: '東7 K-12a', name: 'アクリルスタンド', qty: 2, unitJpy: 1500, cover: 'stand' },
  { code: '南1 c-05b', name: '缶バッジ', qty: 4, unitJpy: 500, cover: 'badge' },
];
const SUBTOTAL_JPY = SUMMARY_LINES.reduce((sum, { qty, unitJpy }) => sum + qty * unitJpy, 0);
const FEE_JPY = Math.round(SUBTOTAL_JPY * 0.05);
/** Sample rates for the demo card; the page labels them as such. */
const CNY_PER_JPY = 0.048;
const USD_PER_JPY = 0.00633;

const COVER_TONES: Readonly<Record<Cover, readonly [paper: string, ink: string]>> = {
  book: ['var(--ui-info-bg)', 'var(--ui-info-fg)'],
  stand: ['var(--ui-warn-bg)', 'var(--ui-warn-fg)'],
  badge: ['var(--ui-danger-bg)', 'var(--ui-danger-fg)'],
};

const yen = (amount: number) => `¥${amount.toLocaleString('en-US')}`;

function MiniCover({ cover, index }: { cover: Cover; index: number }) {
  const [paper, ink] = COVER_TONES[cover];
  return (
    <svg className="promo-cover" data-cover={cover} style={order(index)} viewBox="0 0 48 64" width="48" height="64" aria-hidden="true">
      <rect width="48" height="64" rx="5" fill={paper} />
      <g fill="none" stroke={ink} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        {cover === 'book' && <path d="M12 12h24v32H12zM18 12v32M23 20h8M23 26h8" />}
        {cover === 'stand' && <path d="M24 10a7 7 0 1 1 0 14a7 7 0 1 1 0-14M14 40c0-8 4-13 10-13s10 5 10 13zM10 45h28" />}
        {cover === 'badge' && <path d="M24 14a14 14 0 1 1 0 28a14 14 0 1 1 0-28M24 21l2.6 5 5.4.8-4 3.8 1 5.4-5-2.6-5 2.6 1-5.4-4-3.8 5.4-.8z" />}
        <path d="M12 55h24" />
      </g>
    </svg>
  );
}

function SummaryCard({ copy }: { copy: PlaygroundCopy['summary'] }) {
  const titleId = useId();
  const [layout, setLayout] = useState<Layout>('receipt');
  const [withFx, setWithFx] = useState(false);
  const [sealed, setSealed] = useState(false);
  const totalJpy = SUBTOTAL_JPY + (withFx ? FEE_JPY : 0);
  const converted = `≈ ¥${Math.round(totalJpy * CNY_PER_JPY)} CNY / $${Math.round(totalJpy * USD_PER_JPY)} USD`;
  const layouts: readonly { id: Layout; label: string }[] = [
    { id: 'receipt', label: copy.layoutReceipt },
    { id: 'catalog', label: copy.layoutCatalog },
  ];

  return (
    <article className="promo-card promo-card--summary" aria-labelledby={titleId}>
      <CardHead id={titleId} title={copy.title} description={copy.description} />

      <div className="promo-segment" role="group" aria-label={copy.layoutAria}>
        {layouts.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={id === layout} onClick={() => setLayout(id)}>{label}</button>
        ))}
      </div>
      <div className="promo-chips" role="group" aria-label={copy.extrasAria}>
        <button type="button" className="promo-chip" aria-pressed={withFx} onClick={() => setWithFx(value => !value)}>
          <Coins size={14} aria-hidden="true" />{copy.fxChip}
        </button>
        <button type="button" className="promo-chip" aria-pressed={sealed} onClick={() => setSealed(value => !value)}>
          <Stamp size={14} aria-hidden="true" />{copy.sealChip}
        </button>
      </div>

      <div className="promo-sheet" data-layout={layout} data-sealed={sealed || undefined}>
        <h4 className="promo-sheet-title">{copy.sheetTitle}</h4>
        <ul className="promo-sheet-lines">
          {SUMMARY_LINES.map(({ code, name, qty, unitJpy, cover }, index) => (
            <li key={code} className="promo-sheet-line">
              {layout === 'catalog' && <MiniCover cover={cover} index={index} />}
              <span className="promo-sheet-item" lang="ja"><small>{code}</small><b>{name}</b></span>
              <span className="promo-sheet-qty">×{qty}</span>
              <span className="promo-sheet-price">{yen(qty * unitJpy)}</span>
            </li>
          ))}
        </ul>
        <dl className="promo-sheet-totals" aria-live="polite">
          {withFx && <div><dt>{copy.subtotal}</dt><dd>{yen(SUBTOTAL_JPY)}</dd></div>}
          {withFx && <div><dt>{copy.fee}</dt><dd>+{yen(FEE_JPY)}</dd></div>}
          <div className="promo-sheet-total">
            <dt>{copy.total}</dt>
            <dd><strong>{yen(totalJpy)}</strong>{withFx && <small> {converted}</small>}</dd>
          </div>
        </dl>
        {withFx && (
          <p className="promo-sheet-note">
            {fillPromoCopy(copy.rateNote, { cny: (100 * CNY_PER_JPY).toFixed(2), usd: (100 * USD_PER_JPY).toFixed(2) })}
          </p>
        )}
        {sealed && <span className="promo-seal promo-seal--verified">{copy.seal}</span>}
      </div>
    </article>
  );
}

/** Section B: three working samples on local state only. Nothing is stored or sent. */
export default function PromoMicroPlayground() {
  const { locale } = useLocale();
  const copy = resolvePromoCopy(locale).playground;
  const titleId = useId();

  return (
    <section className="promo-section promo-playground" id="promo-playground" aria-labelledby={titleId}>
      <header className="promo-section-head">
        <p className="promo-eyebrow">{copy.eyebrow}</p>
        <h2 id={titleId}>{copy.title}</h2>
        <p className="promo-section-lead">{copy.description}</p>
      </header>
      <div className="promo-playground-grid">
        <StampCard copy={copy.stamp} />
        <RouteCard copy={copy.route} />
        <SummaryCard copy={copy.summary} />
      </div>
    </section>
  );
}
