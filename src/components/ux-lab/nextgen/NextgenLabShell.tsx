import './nextgen-lab.css';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useLocale, type SupportedLocale } from '../../../i18n/index.ts';
import { CommandTowerStudio } from './CommandTowerStudio.tsx';
import { EventStudioNext } from './EventStudioNext.tsx';
import { LiveFieldStudio } from './LiveFieldStudio.tsx';
import { MapMatrixStudio } from './MapMatrixStudio.tsx';
import { SettlementHandoffStudio } from './SettlementHandoffStudio.tsx';
import { TaskHubStudio } from './TaskHubStudio.tsx';
import { createInitialFieldBooths } from './nextgen-fixtures.ts';
import { NEXTGEN_STUDIOS, tr, type StudioMeta } from './nextgen-i18n.ts';
import type { NextgenStudioId } from './nextgen-types.ts';

export interface NextgenLabShellProps {
  initialStudio?: NextgenStudioId;
  onStudioChange?: (studio: NextgenStudioId) => void;
  onToast: (msg: string) => void;
}

/** zh / ja / en copy, and `tr` bound to the current locale. */
type Phrase = readonly [zh: string, ja: string, en: string];
type Translate = (...phrase: Phrase) => string;

const TOTAL = NEXTGEN_STUDIOS.length;
const TITLE_ID = 'nx-stage-title';

/** Browser only: call it from handlers and effects. */
const scrollMode = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

function localize(meta: StudioMeta, locale: SupportedLocale) {
  return {
    name: tr(locale, meta.shortZh, meta.shortJa, meta.shortEn),
    title: tr(locale, meta.titleZh, meta.titleJa, meta.titleEn),
    tagline: tr(locale, meta.taglineZh, meta.taglineJa, meta.taglineEn),
    act: tr(locale, meta.actBadgeZh, meta.actBadgeJa, meta.actBadgeEn),
  };
}

/** Arrow keys, Home and End walk the rail. Enter opens, so passing a studio on the way never discards the one in use. */
function walkRail(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const tabs = [...event.currentTarget.querySelectorAll('button')];
  const from = tabs.findIndex(tab => tab === document.activeElement);
  const targets: Partial<Record<string, number>> = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: TOTAL - 1 };
  const to = targets[event.key];
  if (from < 0 || to === undefined) return;
  event.preventDefault();
  tabs[Math.min(TOTAL - 1, Math.max(0, to))]?.focus();
}

/** Remount it with a new `key` to reset the demo data. `initialStudio` is only read on mount. */
export default function NextgenLabShell({ initialStudio = 'command', onStudioChange, onToast }: NextgenLabShellProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [studio, setStudio] = useState<NextgenStudioId>(initialStudio);
  /** One floor for Live Field and Settlement, so whatever is bought in 05 is what 06 reconciles. */
  const [booths, setBooths] = useState(createInitialFieldBooths);
  const [settlementSeals, setSettlementSeals] = useState<Readonly<Record<string, string>>>({});
  const [focusedBooth, setFocusedBooth] = useState<{ code: string; seq: number } | null>(null);
  const focusSeq = useRef(0);
  const rail = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(studio);

  useEffect(() => {
    setStudio(initialStudio);
  }, [initialStudio]);

  const at = Math.max(0, NEXTGEN_STUDIOS.findIndex(({ id }) => id === studio));
  const current = NEXTGEN_STUDIOS[at];
  const { title, tagline, act } = localize(current, locale);
  const previous = at > 0 ? NEXTGEN_STUDIOS[at - 1] : null;
  const next = at < TOTAL - 1 ? NEXTGEN_STUDIOS[at + 1] : null;
  const previousName = previous ? localize(previous, locale).name : '';
  const nextName = next ? localize(next, locale).name : '';
  const backLabel = previous ? t(`上一站：${previousName}`, `前へ：${previousName}`, `Back: ${previousName}`) : t('已经是第一站', '最初のスタジオです', 'This is the first studio');

  const selectStudio = (id: NextgenStudioId, boothCode?: string) => {
    if (id === 'field' && boothCode) {
      const match = booths.find(item => item.boothCode === boothCode);
      if (!match) {
        const list = booths.map(item => item.boothCode).join(' / ');
        onToast(t(`${boothCode} 不在 3 摊现场演示路线中（仅包含 ${list}）`, `${boothCode} は現地デモの対象外です（${list} のみ）`, `${boothCode} is outside the 3-booth field demo (${list})`));
        return;
      }
      focusSeq.current += 1;
      setFocusedBooth({ code: match.boothCode, seq: focusSeq.current });
    }
    setStudio(id);
    onStudioChange?.(id);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: scrollMode() });
  };

  useEffect(() => {
    const switched = shown.current !== studio;
    shown.current = studio;
    // Scroll the rail itself. scrollIntoView would also move the page and fight the scroll to the top.
    const tab = rail.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (rail.current && tab) {
      rail.current.scrollTo({
        left: tab.offsetLeft - rail.current.offsetLeft - (rail.current.clientWidth - tab.offsetWidth) / 2,
        behavior: switched ? scrollMode() : 'auto',
      });
    }
    // A link inside a studio leaves the page together with it, so hand its focus to the new title.
    if (switched && document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [studio]);

  return (
    <div className="nx-shell">
      <nav ref={rail} className="nx-rail" aria-label={t('六个体验站', '6つのスタジオ', 'Six studios')} onKeyDown={walkRail}>
        {NEXTGEN_STUDIOS.map(meta => {
          const stop = localize(meta, locale);
          return (
            <button key={meta.id} type="button" className="nx-studio-tab" aria-current={meta.id === studio ? 'page' : undefined} onClick={() => selectStudio(meta.id)}>
              <span className="nx-studio-index">{meta.index}</span>
              <span className="nx-studio-name">{stop.name}</span>
              <span className="nx-act">{stop.act}</span>
            </button>
          );
        })}
      </nav>

      <header className="nx-stage">
        <span className="nx-stage-index" aria-hidden="true">{current.index}</span>
        <div className="nx-stage-copy">
          <h2 ref={heading} id={TITLE_ID} className="nx-stage-title" tabIndex={-1}>{title}</h2>
          <p className="nx-stage-tagline">{tagline}</p>
        </div>
        <span className="nx-act">{act}</span>
        <div className="nx-stage-tour" role="group" aria-label={t('按顺序参观', '順番に見る', 'Walk through in order')}>
          <button type="button" className="nx-btn nx-btn--icon" aria-disabled={previous === null} aria-label={backLabel} title={backLabel} onClick={() => { if (previous) selectStudio(previous.id); }}>
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
          <span className="nx-mono">{t(`第 ${at + 1} / ${TOTAL} 步`, `STEP ${at + 1} / ${TOTAL}`, `Step ${at + 1} / ${TOTAL}`)}</span>
          <button type="button" className="nx-btn nx-btn--spark" onClick={() => selectStudio(next ? next.id : NEXTGEN_STUDIOS[0].id)}>
            {next ? t(`下一站 ${nextName}`, `次へ ${nextName}`, `Next: ${nextName}`) : t('回到第一站', '最初に戻る', 'Back to the start')}
            {next ? <ArrowRight size={16} aria-hidden="true" /> : null}
          </button>
        </div>
      </header>

      <section key={studio} className="nx-studio" aria-labelledby={TITLE_ID}>
        {studio === 'command' ? <CommandTowerStudio onOpenStudio={selectStudio} onToast={onToast} /> : null}
        {studio === 'studio' ? <EventStudioNext onOpenStudio={selectStudio} onToast={onToast} /> : null}
        {studio === 'maps' ? <MapMatrixStudio onOpenStudio={selectStudio} onToast={onToast} /> : null}
        {studio === 'tasks' ? <TaskHubStudio onOpenStudio={selectStudio} onToast={onToast} /> : null}
        {studio === 'field' ? <LiveFieldStudio booths={booths} focusedBooth={focusedBooth} onBoothsChange={setBooths} onOpenStudio={selectStudio} onToast={onToast} /> : null}
        {studio === 'settlement' ? <SettlementHandoffStudio booths={booths} onBoothsChange={setBooths} seals={settlementSeals} onSealsChange={setSettlementSeals} onOpenStudio={selectStudio} onToast={onToast} /> : null}
      </section>
    </div>
  );
}
