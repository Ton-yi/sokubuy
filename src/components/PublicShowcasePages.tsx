import { useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowRight, ArrowUpRight, Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleDot, Database,
  FileInput, FileSpreadsheet, Film, Flag, GitBranch, KeyRound, Languages, LayoutTemplate, Link2, LogIn, Map as MapIcon,
  MapPin, MessagesSquare, NotebookPen, ReceiptText, ScanText, ShieldCheck, Smartphone, WifiOff, Zap,
} from 'lucide-react';
import { useLocale } from '../i18n/index.ts';
import { resolveShowcaseCopy } from '../i18n/showcase.ts';
import type {
  ShowcaseChronicleNote,
  ShowcaseCopy,
  ShowcaseIconKey,
  ShowcasePlanTrack,
  ShowcaseSection,
  ShowcaseTarget,
} from '../i18n/showcase-types.ts';
import './public-showcase.css';

export type { ShowcaseSection, ShowcaseTarget };

type Navigate = (page: ShowcaseTarget) => void;
type Props = { section: ShowcaseSection; appVersion: string; onNavigate: Navigate };
type Icon = typeof MapPin;

const SHOWCASE_ICONS: Readonly<Record<ShowcaseIconKey, Icon>> = {
  map: MapIcon,
  scan: ScanText,
  link: Link2,
  smartphone: Smartphone,
  receipt: ReceiptText,
  pin: MapPin,
  key: KeyRound,
  git: GitBranch,
  shield: ShieldCheck,
  languages: Languages,
  spreadsheet: FileSpreadsheet,
  messages: MessagesSquare,
  layout: LayoutTemplate,
  'wifi-off': WifiOff,
};

/* ---------- 共用片段 ---------- */

function FloorplanCard({ copy }: { copy: ShowcaseCopy['floorplan'] }) {
  return <figure className="showcase-floor" aria-label={copy.figureAria}>
    <figcaption className="showcase-floor-head">
      <span className="showcase-mono">{copy.hallSnapshot}</span>
      <span className="showcase-live"><i aria-hidden="true" />{copy.liveBadge}</span>
    </figcaption>
    <svg className="showcase-floor-map" viewBox="0 0 340 196" role="img" aria-label={copy.mapAria}>
      <defs>
        <marker id="showcase-route-arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" className="showcase-route-head" />
        </marker>
      </defs>
      <rect x="6" y="6" width="328" height="184" rx="10" className="showcase-hall" />
      <line x1="30" y1="98" x2="312" y2="98" className="showcase-aisle" />
      {[
        { x: 30, w: 56, id: 'A-01a', s: '' }, { x: 86, w: 56, id: 'A-01b', s: 'is-ok' },
        { x: 142, w: 112, id: 'A-02ab', s: 'is-merged' }, { x: 254, w: 56, id: 'A-03a', s: '' },
      ].map(b => <g key={b.id}><rect x={b.x} y="24" width={b.w} height="40" className={`showcase-booth ${b.s}`} /><text x={b.x + b.w / 2} y="48" className="showcase-booth-id">{b.id}</text></g>)}
      {[
        { x: 30, id: 'B-01a', s: '' }, { x: 86, id: 'B-01b', s: 'is-queue' }, { x: 142, id: 'B-02a', s: 'is-pending' },
        { x: 198, id: 'B-02b', s: '' }, { x: 254, id: 'B-03a', s: '' },
      ].map(b => <g key={b.id}><rect x={b.x} y="132" width="56" height="40" className={`showcase-booth ${b.s}`} /><text x={b.x + 28} y="156" className="showcase-booth-id">{b.id}</text></g>)}
      <text x="16" y="48" className="showcase-row-id">A</text>
      <text x="16" y="156" className="showcase-row-id">B</text>
      <polyline points="14,98 100,98 114,78 198,78 214,98 186,118 128,118" className="showcase-route" markerEnd="url(#showcase-route-arrow)" />
      <circle cx="114" cy="78" r="7" className="showcase-stop is-done" /><text x="114" y="81" className="showcase-stop-n">1</text>
      <circle cx="198" cy="78" r="7" className="showcase-stop is-current" /><text x="198" y="81" className="showcase-stop-n">2</text>
      <circle cx="170" cy="118" r="7" className="showcase-stop" /><text x="170" y="121" className="showcase-stop-n">3</text>
      <circle cx="114" cy="118" r="7" className="showcase-stop" /><text x="114" y="121" className="showcase-stop-n">4</text>
    </svg>
    <ul className="showcase-legend">
      <li className="is-ok">{copy.legendPurchased}</li>
      <li className="is-queue">{copy.legendQueue}</li>
      <li className="is-merged">{copy.legendMerged}</li>
      <li className="is-pending">{copy.legendPending}</li>
    </ul>
    <div className="showcase-reconcile">
      <span className="showcase-mono">
        {copy.requestedCount} <ArrowRight size={13} aria-hidden="true" /> {copy.purchasedCount} <b>{copy.pendingAllocation}</b>
      </span>
      <span className="showcase-frozen"><Check size={13} aria-hidden="true" />{copy.frozenDaily}</span>
    </div>
  </figure>;
}

function PageHeading({ eyebrow, title, text }: { eyebrow: string; title: string; text: string }) {
  return <header className="showcase-heading">
    <span className="showcase-eyebrow">{eyebrow}</span>
    <h1>{title}</h1>
    <p>{text}</p>
  </header>;
}

/* ---------- #overview ---------- */

function OverviewSection({ copy, appVersion, onNavigate }: { copy: ShowcaseCopy; appVersion: string; onNavigate: Navigate }) {
  const { overview, floorplan } = copy;
  return <>
    <section className="showcase-hero">
      <div className="showcase-hero-copy">
        <span className="showcase-eyebrow"><i className="showcase-dot" aria-hidden="true" />即売会オーダーメイド · v{appVersion}</span>
        <h1>{overview.heroTitleLine1}<br />{overview.heroTitleLine2}</h1>
        <p>{overview.heroDesc}</p>
        <div className="showcase-actions">
          <button type="button" className="showcase-btn is-primary" onClick={() => onNavigate('environment')}><LogIn size={16} />{overview.ctaWorkspace}</button>
          <button type="button" className="showcase-btn" onClick={() => onNavigate('field')}><Zap size={16} />{overview.ctaField}</button>
          <button type="button" className="showcase-link" onClick={() => onNavigate('model')}>{overview.ctaModel}<ArrowRight size={15} /></button>
        </div>
      </div>
      <FloorplanCard copy={floorplan} />
    </section>

    <div className="showcase-section-head">
      <div><span className="showcase-eyebrow">{overview.capabilitiesEyebrow}</span><h2>{overview.capabilitiesHeading}</h2></div>
      <button type="button" className="showcase-link" onClick={() => onNavigate('roadmap')}>{overview.capabilitiesRoadmapLink}<ArrowUpRight size={15} /></button>
    </div>
    <div className="showcase-cap-grid">
      {overview.capabilities.map(c => {
        const CapIcon = SHOWCASE_ICONS[c.icon];
        return <article key={c.n} className="showcase-card showcase-cap">
          <div className="showcase-cap-top"><span className="showcase-icon"><CapIcon size={19} /></span><span className="showcase-mono showcase-index">{c.n}</span></div>
          <h3>{c.title}</h3>
          <p>{c.text}</p>
          <ul className="showcase-tags">{c.tags.map(t => <li key={t}>{t}</li>)}</ul>
          <div className="showcase-cap-links">
            {c.links.map(l => <button type="button" key={l.label} className="showcase-link" onClick={() => onNavigate(l.to)}>{l.label}<ArrowUpRight size={14} /></button>)}
          </div>
        </article>;
      })}
    </div>

    <div className="showcase-lower">
      <section className="showcase-card showcase-stack" aria-labelledby="showcase-stack-title">
        <div className="showcase-panel-head"><Database size={18} /><h2 id="showcase-stack-title">{overview.stackHeading}</h2></div>
        <dl>{overview.stack.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </section>
      <section className="showcase-card showcase-start" aria-labelledby="showcase-start-title">
        <div className="showcase-panel-head"><Flag size={18} /><h2 id="showcase-start-title">{overview.startHeading}</h2></div>
        <div className="showcase-start-block">
          <h3>{overview.startTeamTitle}</h3>
          <p>{overview.startTeamDesc}</p>
          <button type="button" className="showcase-btn is-primary" onClick={() => onNavigate('environment')}><LogIn size={16} />{overview.ctaWorkspace}</button>
        </div>
        <div className="showcase-start-block">
          <h3>{overview.startLocalTitle}</h3>
          <p>{overview.startLocalDesc}</p>
          <div className="showcase-actions">
            <button type="button" className="showcase-btn" onClick={() => onNavigate('field')}><Zap size={16} />{overview.ctaField}</button>
            <button type="button" className="showcase-btn" onClick={() => onNavigate('import')}><FileInput size={16} />{overview.startImportCta}</button>
          </div>
        </div>
      </section>
    </div>
  </>;
}

/* ---------- #model ---------- */

function ModelSection({ copy }: { copy: ShowcaseCopy['model'] }) {
  const [selected, setSelected] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = copy.domains[selected] ?? copy.domains[0];

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number | null = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % copy.domains.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + copy.domains.length) % copy.domains.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = copy.domains.length - 1;
    if (next === null) return;
    event.preventDefault();
    setSelected(next);
    tabRefs.current[next]?.focus();
  }

  return <>
    <PageHeading eyebrow={copy.eyebrow} title={copy.title} text={copy.text} />
    <div className="showcase-model">
      <div className="showcase-rail" role="tablist" aria-label={copy.tablistAria}>
        {copy.domains.map((d, i) => {
          const DomainIcon = SHOWCASE_ICONS[d.icon];
          return <button
            ref={el => { tabRefs.current[i] = el; }}
            type="button"
            role="tab"
            id={`showcase-tab-${d.code}`}
            aria-controls={`showcase-panel-${d.code}`}
            aria-selected={selected === i}
            tabIndex={selected === i ? 0 : -1}
            key={d.code}
            className={selected === i ? 'is-selected' : ''}
            onClick={() => setSelected(i)}
            onKeyDown={event => onTabKeyDown(event, i)}
          >
            <DomainIcon size={18} /><span><strong>{d.name}</strong><small className="showcase-mono">{d.code}</small></span><ChevronRight size={15} className="showcase-rail-chevron" />
          </button>;
        })}
      </div>
      <section
        id={`showcase-panel-${current.code}`}
        className="showcase-card showcase-domain"
        role="tabpanel"
        aria-labelledby={`showcase-tab-${current.code}`}
        tabIndex={0}
      >
        <span className="showcase-eyebrow showcase-mono">0{selected + 1} / {current.code}</span>
        <h2>{current.name}</h2>
        <p className="showcase-summary">{current.summary}</p>
        <p className="showcase-rule">{current.rule}</p>
        <ol className="showcase-entities">{current.entities.map((e, i) => <li key={e}><span className="showcase-mono">0{i + 1}</span><code>{e}</code></li>)}</ol>
        <div className="showcase-callout"><ShieldCheck size={18} /><p>{current.detail}</p></div>
      </section>
    </div>

    <section className="showcase-card showcase-flow" aria-labelledby="showcase-flow-title">
      <h2 id="showcase-flow-title">{copy.flowHeading}</h2>
      <div className="showcase-flow-steps">
        {copy.flowSteps.map((s, i) => <div key={s.c} className="showcase-flow-step">
          {i > 0 && <ArrowRight size={18} className="showcase-flow-arrow" aria-hidden="true" />}
          <small className="showcase-mono">{s.n}</small><h3>{s.h}</h3><p>{s.p}</p><code>{s.c}</code>
        </div>)}
      </div>
    </section>

    <section className="showcase-card showcase-boundary" aria-labelledby="showcase-boundary-title">
      <h2 id="showcase-boundary-title">{copy.boundaryHeading}</h2>
      <div className="showcase-boundary-grid">
        <div><ShieldCheck size={18} /><h3>{copy.boundaryStaffTitle}</h3><p>{copy.boundaryStaffDesc}</p></div>
        <div><KeyRound size={18} /><h3>{copy.boundaryPortalTitle}</h3><p>{copy.boundaryPortalDesc}</p></div>
        <div><FileInput size={18} /><h3>{copy.boundaryMediaTitle}</h3><p>{copy.boundaryMediaDesc}</p></div>
      </div>
    </section>
  </>;
}

/* ---------- #roadmap ---------- */

export const ROADMAP_CHRONICLE_KEYS = ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5', 'v0.6', 'v0.7', 'v0.8'] as const;

/** 切换单张版本卡片的工程笔记；返回新集合，不修改入参。 */
export function toggleRoadmapChronicle(expanded: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(expanded);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** 全部已展开时全部收起，否则全部展开；返回新集合。 */
export function toggleAllRoadmapChronicles(expanded: ReadonlySet<string>, keys: readonly string[]): Set<string> {
  return keys.every(key => expanded.has(key)) ? new Set<string>() : new Set(keys);
}

const chroniclePanelId = (key: string) => `roadmap-chronicle-${key}`;

function ChronicleToggle({
  chronicleKey, label, toggleLabel, countSuffix, count, open, onToggle,
}: {
  chronicleKey: string; label: string; toggleLabel: string; countSuffix: string; count: number; open: boolean; onToggle: () => void;
}) {
  return <button
    type="button"
    className="showcase-chronicle-toggle"
    aria-expanded={open}
    aria-controls={chroniclePanelId(chronicleKey)}
    aria-label={`${label} ${toggleLabel} · ${count}${countSuffix}`}
    onClick={onToggle}
  >
    <NotebookPen size={15} aria-hidden="true" />
    <span className="showcase-chronicle-label">{toggleLabel}</span>
    <span className="showcase-mono showcase-chronicle-count">{count}{countSuffix}</span>
    <ChevronDown size={16} className="showcase-chronicle-chevron" aria-hidden="true" />
  </button>;
}

function ChroniclePanel({ chronicleKey, label, toggleLabel, notes }: {
  chronicleKey: string; label: string; toggleLabel: string; notes: readonly ShowcaseChronicleNote[];
}) {
  return <div
    id={chroniclePanelId(chronicleKey)}
    data-roadmap-chronicle-panel="true"
    className="showcase-chronicle"
    role="region"
    aria-label={`${label} ${toggleLabel}`}
  >
    <ol className="showcase-chronicle-list">
      {notes.map((note, i) => <li key={note.tag}>
        <span className="showcase-mono showcase-chronicle-index" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
        <div><span className="showcase-chronicle-tag">{note.tag}</span><p>{note.text}</p></div>
      </li>)}
    </ol>
  </div>;
}

function PlanTracks({ tracks }: { tracks: readonly ShowcasePlanTrack[] }) {
  return <ol className="showcase-track-grid">
    {tracks.map(t => {
      const TrackIcon = SHOWCASE_ICONS[t.icon];
      return <li key={t.title} className="showcase-track">
        <div className="showcase-track-head"><span className="showcase-icon" aria-hidden="true"><TrackIcon size={17} /></span><span className="showcase-mono showcase-track-badge">{t.badge}</span></div>
        <h4>{t.title}</h4>
        <p>{t.text}</p>
        <ul className="showcase-tags">{t.tags.map(tag => <li key={tag}>{tag}</li>)}</ul>
      </li>;
    })}
  </ol>;
}

export function RoadmapSection({ appVersion, onNavigate, initialExpandedKeys = [] }: {
  appVersion: string; onNavigate: Navigate; initialExpandedKeys?: readonly string[];
}) {
  const { locale } = useLocale();
  const copy = resolveShowcaseCopy(locale).roadmap;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(initialExpandedKeys));
  const total = ROADMAP_CHRONICLE_KEYS.length;
  const openCount = ROADMAP_CHRONICLE_KEYS.filter(key => expanded.has(key)).length;
  const allOpen = openCount === total;
  const toggleOne = (key: string) => setExpanded(prev => toggleRoadmapChronicle(prev, key));
  const toggleAll = () => setExpanded(prev => toggleAllRoadmapChronicles(prev, ROADMAP_CHRONICLE_KEYS));
  const currentOpen = expanded.has('v0.8');

  return <>
    <PageHeading eyebrow={copy.eyebrow} title={copy.title} text={copy.text} />
    <div className="showcase-roadmap-bar">
      <p>{copy.toolbarLead}</p>
      <div className="showcase-roadmap-bar-actions">
        <span className="showcase-mono showcase-roadmap-count" aria-live="polite">{copy.expandedPrefix} <b>{openCount}</b> / {total}</span>
        <button type="button" className="showcase-btn is-compact" onClick={toggleAll}>
          {allOpen ? <ChevronsDownUp size={16} aria-hidden="true" /> : <ChevronsUpDown size={16} aria-hidden="true" />}
          {allOpen ? copy.collapseAll : copy.expandAll}
        </button>
      </div>
    </div>
    <ol className="showcase-timeline">
      {copy.milestones.map(m => {
        const open = expanded.has(m.v);
        return <li key={m.v} className="showcase-stage is-done">
          <span className="showcase-node"><Check size={14} /></span>
          <div className={`showcase-card showcase-stage-body${open ? ' is-open' : ''}`}>
            <div className="showcase-stage-title"><span className="showcase-mono showcase-ver">{m.v}</span><h2>{m.title}</h2><span className="showcase-pill is-ok">{copy.statusDone}</span></div>
            <p>{m.text}</p>
            <ul>{m.items.map(i => <li key={i}><Check size={14} />{i}</li>)}</ul>
            <ChronicleToggle chronicleKey={m.v} label={m.v} toggleLabel={copy.chronicleToggleLabel} countSuffix={copy.chronicleCountSuffix} count={m.notes.length} open={open} onToggle={() => toggleOne(m.v)} />
            {open && <ChroniclePanel chronicleKey={m.v} label={m.v} toggleLabel={copy.chronicleToggleLabel} notes={m.notes} />}
          </div>
        </li>;
      })}
      <li className="showcase-stage is-current">
        <span className="showcase-node"><CircleDot size={14} /></span>
        <div className={`showcase-card showcase-stage-body${currentOpen ? ' is-open' : ''}`}>
          <div className="showcase-stage-title"><span className="showcase-mono showcase-ver">v{appVersion}</span><h2>{copy.current.title}</h2><span className="showcase-pill is-current">{copy.statusCurrent}</span></div>
          <p>{copy.current.text}</p>
          <ul>{copy.current.items.map(i => <li key={i}><Check size={14} />{i}</li>)}</ul>
          <ChronicleToggle chronicleKey="v0.8" label={`v${appVersion}`} toggleLabel={copy.chronicleToggleLabel} countSuffix={copy.chronicleCountSuffix} count={copy.current.notes.length} open={currentOpen} onToggle={() => toggleOne('v0.8')} />
          {currentOpen && <ChroniclePanel chronicleKey="v0.8" label={`v${appVersion}`} toggleLabel={copy.chronicleToggleLabel} notes={copy.current.notes} />}
        </div>
      </li>
    </ol>

    <section className="showcase-plan" aria-labelledby="showcase-plan-title">
      <div className="showcase-section-head">
        <div><span className="showcase-eyebrow">{copy.planEyebrow}</span><h2 id="showcase-plan-title">{copy.planHeading}</h2></div>
        <p className="showcase-plan-note">{copy.planNote}</p>
      </div>
      <ol className="showcase-timeline is-plan">
        <li className="showcase-stage is-next is-near">
          <span className="showcase-node" aria-hidden="true" />
          <div className="showcase-card showcase-plan-body">
            <div className="showcase-stage-title"><span className="showcase-mono showcase-ver">v0.9</span><h3>{copy.nearTermTitle}</h3><span className="showcase-pill is-plan">{copy.nearTermBadge}</span></div>
            <p>{copy.nearTermDesc}</p>
            <PlanTracks tracks={copy.nearTermPlan} />
          </div>
        </li>
        <li className="showcase-stage is-next is-far">
          <span className="showcase-node" aria-hidden="true" />
          <div className="showcase-card showcase-plan-body">
            <div className="showcase-stage-title"><span className="showcase-mono showcase-ver">v0.9+</span><h3>{copy.longTermTitle}</h3><span className="showcase-pill is-far">{copy.longTermBadge}</span></div>
            <p>{copy.longTermDesc}</p>
            <PlanTracks tracks={copy.longTermPlan} />
          </div>
        </li>
      </ol>
    </section>

    <div className="showcase-card showcase-cta">
      <p>{copy.ctaLead}</p>
      <div className="showcase-actions">
        <button type="button" className="showcase-btn is-primary" onClick={() => onNavigate('environment')}><LogIn size={16} />{copy.ctaWorkspace}</button>
        <button type="button" className="showcase-btn" onClick={() => onNavigate('field')}><Zap size={16} />{copy.ctaField}</button>
      </div>
    </div>
  </>;
}

export default function PublicShowcasePages({ section, appVersion, onNavigate }: Props) {
  const { locale } = useLocale();
  const copy = resolveShowcaseCopy(locale);
  const { topNav } = copy;
  return <div className="showcase-root" lang={locale} data-ui-root="" data-ui-scene="crisp">
    <nav className="showcase-top-tabs" aria-label={topNav.ariaLabel}>
      <button type="button" className="showcase-top-tab is-promo" onClick={() => onNavigate('promo')}>
        <Film size={15} aria-hidden="true" />
        <span>{topNav.promo}</span>
        <span className="showcase-mono showcase-top-badge">{topNav.promoBadge}</span>
      </button>
      {(['overview', 'model', 'roadmap'] as const).map(id => (
        <button key={id} type="button" className={`showcase-top-tab${section === id ? ' is-active' : ''}`}
          aria-current={section === id ? 'page' : undefined} onClick={() => onNavigate(id)}>
          {topNav[id]}
        </button>
      ))}
    </nav>
    {section === 'overview' ? <OverviewSection copy={copy} appVersion={appVersion} onNavigate={onNavigate} />
      : section === 'model' ? <ModelSection copy={copy.model} />
        : <RoadmapSection appVersion={appVersion} onNavigate={onNavigate} />}
  </div>;
}
