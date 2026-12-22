import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowLeft, Check, FlaskConical, RotateCcw } from 'lucide-react';
import { useRehearsalActivity, useRehearsalMaps } from './useRehearsalActivity.ts';
import { createRehearsalSupabaseClient, stripRehearsalResetParam, type RehearsalFieldSandbox } from '../lib/rehearsal-field-client.ts';
import { FieldSheet as SharedFieldSheet, type FieldActivity as SharedFieldActivity } from './live-field/FieldSheet.tsx';
import LiveFieldPage from './LiveFieldPage.tsx';
import { RehearsalEventPreferences } from './RehearsalEventPreferences.tsx';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-page.css';

export interface FieldActivity extends SharedFieldActivity {}
export type { FieldSharedRequests } from './live-field/FieldSheet.tsx';

export function FieldSheet(props: ComponentProps<typeof SharedFieldSheet>) {
  return <SharedFieldSheet {...props} />;
}

function hasRehearsalResetFlag(): boolean {
  if (typeof window === 'undefined') return false;
  const hashQuery = window.location.hash.includes('?') ? window.location.hash.slice(window.location.hash.indexOf('?') + 1) : '';
  return new URLSearchParams(hashQuery).get('reset') === '1'
    || new URLSearchParams(window.location.search).get('reset') === '1';
}

function clearRehearsalResetParam() {
  if (typeof window === 'undefined') return;
  const nextUrl = stripRehearsalResetParam(window.location);
  if (nextUrl !== null) {
    window.history.replaceState(window.history.state, '', nextUrl);
  }
}

/* Rehearsal dock: a slim right-edge tab tucked under the live topbar. It sits
   outside LiveFieldPage's stacking context, so it hides itself (sibling
   selectors) whenever a sheet, dialog, keyboard or map-chrome-hide is active
   instead of relying on z-index alone. Kept identical to FixtureFieldPage.tsx. */
const REHEARSAL_DOCK_CSS = `
.rehearsal-dock {
  --rd-top: calc(59px + env(safe-area-inset-top, 0px) + 10px);
  position: fixed; z-index: 42; top: var(--rd-top); right: env(safe-area-inset-right, 0px);
  pointer-events: none; font-family: var(--ui-font-sans, system-ui, sans-serif); color: var(--ui-ink);
  transition: opacity 160ms ease, visibility 0s linear 0s, top 220ms var(--ui-ease-spring, ease);
}
.live-field-page[data-panel='map'] ~ .rehearsal-dock { --rd-top: calc(env(safe-area-inset-top, 0px) + 136px); }
.live-field-page:is([data-sheet-navigation], [data-map-sheet-level='middle'], [data-map-sheet-level='high'], [data-map-chrome-hidden],
  [data-chat-keyboard], [data-sheet-keyboard], [data-map-keyboard], [data-nav-keyboard], [data-route-editing]) ~ .rehearsal-dock {
  opacity: 0; visibility: hidden; transition-delay: 0s, 160ms, 0s;
}
.live-field-page:has(.field-backdrop, .field-sheet, [aria-modal='true'], .live-field-workspace[inert], .field-frame[data-chrome-hidden='true']) ~ .rehearsal-dock {
  opacity: 0; visibility: hidden; transition-delay: 0s, 160ms, 0s;
}
.rehearsal-dock :where(button, p, h2) { margin: 0; font: inherit; color: inherit; }
.rehearsal-dock__tab {
  position: relative; pointer-events: auto; display: flex; flex-direction: column; align-items: center; gap: 6px;
  width: 30px; padding: 11px 0 10px 2px; cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent;
  color: var(--ui-ink-secondary); background: var(--ui-surface-glass-strong);
  border: 1px solid var(--ui-border-subtle); border-right: 0; border-radius: 15px 0 0 15px;
  box-shadow: var(--ui-specular-top, inset 0 0 0 transparent), -2px 6px 18px var(--ui-shadow-color-deep, rgba(0,0,0,.12)), 0 1px 2px var(--ui-shadow-color);
  -webkit-backdrop-filter: saturate(145%) blur(18px); backdrop-filter: saturate(145%) blur(18px);
  transition: transform 200ms var(--ui-ease-spring, ease), background-color 160ms ease, color 160ms ease;
}
.rehearsal-dock__tab::after { content: ''; position: absolute; inset: -8px 0 -8px -12px; }
.rehearsal-dock__tab-label { writing-mode: vertical-rl; font-size: 11px; font-weight: 700; letter-spacing: .14em; line-height: 1; }
.rehearsal-dock__tab > svg { opacity: .72; }
.rehearsal-dock__beacon {
  position: relative; width: 7px; height: 7px; border-radius: 50%; background: var(--ui-accent);
  box-shadow: 0 0 0 3px var(--ui-accent-ring);
}
.rehearsal-dock__beacon::after {
  content: ''; position: absolute; inset: -3px; border-radius: inherit; border: 1.5px solid var(--ui-accent);
  opacity: 0; animation: rehearsal-dock-ping 2.8s var(--ui-ease-snappy, ease-out) infinite;
}
@keyframes rehearsal-dock-ping { 0% { transform: scale(.6); opacity: .55; } 70%, 100% { transform: scale(2.1); opacity: 0; } }
@media (hover: hover) and (pointer: fine) {
  .rehearsal-dock__tab:hover { transform: translateX(-3px); color: var(--ui-ink); }
}
.rehearsal-dock__tab:active { transform: translateX(-1px) scale(.97); }
.rehearsal-dock[data-expanded] .rehearsal-dock__tab {
  color: var(--ui-accent-soft-fg); background: var(--ui-accent-soft); border-color: var(--ui-accent-soft-border);
}
.rehearsal-dock[data-expanded] .rehearsal-dock__tab > svg { opacity: 1; }
.rehearsal-dock button:focus-visible { outline: 2px solid var(--ui-accent); outline-offset: 2px; }
.rehearsal-dock .rehearsal-dock__tab:focus-visible { outline-offset: -4px; }
.rehearsal-dock__panel {
  position: absolute; top: 0; right: calc(100% + 8px); box-sizing: border-box; width: min(288px, calc(100vw - 54px - env(safe-area-inset-left, 0px)));
  display: grid; gap: 12px; padding: 14px; border-radius: 18px;
  max-height: calc(100dvh - var(--rd-top) - 12px); overflow-y: auto;
  background: var(--ui-surface-glass-strong); border: 1px solid var(--ui-border-subtle);
  box-shadow: var(--ui-popup-shadow, 0 8px 28px -6px rgba(0,0,0,.2));
  -webkit-backdrop-filter: saturate(150%) blur(22px); backdrop-filter: saturate(150%) blur(22px);
  transform-origin: top right; opacity: 0; visibility: hidden; transform: translateX(10px) scale(.96);
  transition: opacity 160ms ease, transform 220ms var(--ui-ease-spring, ease), visibility 0s linear 220ms;
}
.rehearsal-dock[data-expanded] .rehearsal-dock__panel {
  pointer-events: auto; opacity: 1; visibility: visible; transform: none; transition-delay: 0s;
}
.rehearsal-dock__head { display: grid; grid-template-columns: 34px minmax(0, 1fr); align-items: start; gap: 10px; }
.rehearsal-dock__glyph {
  display: grid; place-items: center; width: 34px; height: 34px; border-radius: 11px;
  color: var(--ui-accent-soft-fg); background: var(--ui-accent-soft); border: 1px solid var(--ui-accent-soft-border);
}
.rehearsal-dock__title { font-size: 14px; font-weight: 700; line-height: 1.3; color: var(--ui-ink); }
.rehearsal-dock__desc { margin-top: 3px; font-size: 12px; line-height: 1.5; color: var(--ui-ink-muted); }
.rehearsal-dock__actions { display: grid; gap: 6px; }
.rehearsal-dock__action {
  display: flex; align-items: center; justify-content: center; gap: 7px; min-height: 40px; padding: 0 12px;
  border-radius: 12px; border: 1px solid transparent; cursor: pointer; touch-action: manipulation;
  font-size: 13px; font-weight: 650; white-space: nowrap;
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 120ms ease;
}
.rehearsal-dock__action:active { transform: scale(.98); }
.rehearsal-dock__action[data-variant='reset'] {
  color: var(--ui-accent-soft-fg); background: var(--ui-accent-soft); border-color: var(--ui-accent-soft-border);
}
.rehearsal-dock__action[data-variant='reset'][data-confirming] {
  color: var(--ui-danger-fg); background: var(--ui-danger-bg); border-color: var(--ui-danger-border);
}
.rehearsal-dock__action[data-variant='back'] { color: var(--ui-ink-secondary); background: transparent; }
@media (hover: hover) and (pointer: fine) {
  .rehearsal-dock__action[data-variant='reset']:not([data-confirming]):hover { background: var(--ui-accent-soft-hover, var(--ui-accent-soft)); }
  .rehearsal-dock__action[data-variant='back']:hover { background: var(--ui-surface-high); color: var(--ui-ink); }
}
.rehearsal-dock__hint { min-height: 1em; font-size: 11px; line-height: 1.4; text-align: center; color: var(--ui-ink-subtle); }
.rehearsal-dock__hint:empty { min-height: 0; margin-top: -6px; }
.rehearsal-dock__toast {
  position: absolute; top: 50%; right: calc(100% + 8px); display: inline-flex; align-items: center; gap: 6px;
  padding: 7px 12px 7px 9px; border-radius: 999px; white-space: nowrap; font-size: 12px; font-weight: 650;
  color: var(--ui-ok-fg); background: var(--ui-ok-bg); border: 1px solid var(--ui-ok-border);
  box-shadow: 0 6px 18px var(--ui-shadow-color-deep, rgba(0,0,0,.12));
  opacity: 0; visibility: hidden; transform: translate(8px, -50%);
  transition: opacity 160ms ease, transform 240ms var(--ui-ease-spring, ease), visibility 0s linear 240ms;
}
.rehearsal-dock__toast[data-visible] { opacity: 1; visibility: visible; transform: translate(0, -50%); transition-delay: 0s; }
.rehearsal-dock__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (orientation: landscape) and (max-height: 600px) {
  .rehearsal-dock { --rd-top: calc(51px + env(safe-area-inset-top, 0px) + 8px); }
}
@media (prefers-reduced-motion: reduce) {
  .rehearsal-dock, .rehearsal-dock *, .rehearsal-dock *::after { transition-duration: 0s !important; animation: none !important; }
  .rehearsal-dock__panel, .rehearsal-dock[data-expanded] .rehearsal-dock__panel { transform: none; }
}
`;

function RehearsalDock({ sandbox, resetNotice, onReset, onBack }: { sandbox: RehearsalFieldSandbox; resetNotice: boolean; onReset: () => void; onBack: () => void }) {
  const { t } = useFieldDeepMessages();
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const dock = useRef<HTMLElement>(null);
  const tab = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const titleId = useId();

  const collapse = useCallback((restoreFocus: boolean) => {
    setExpanded(false);
    setConfirming(false);
    if (restoreFocus) tab.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!expanded) return;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && dock.current?.contains(event.target)) return;
      setExpanded(false);
      setConfirming(false);
    }
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [expanded]);

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), 3200);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || !expanded) return;
    event.preventDefault();
    event.stopPropagation();
    collapse(true);
  }

  function onResetClick() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    onReset();
    collapse(true);
  }

  return <aside ref={dock} className="rehearsal-dock" aria-label={t('rehearsalDockAria')} data-expanded={expanded || undefined} onKeyDown={onKeyDown}>
    <style>{REHEARSAL_DOCK_CSS}</style>
    <button ref={tab} type="button" className="rehearsal-dock__tab" aria-expanded={expanded} aria-controls={panelId}
      aria-label={expanded ? t('rehearsalTabCollapseAria') : t('rehearsalTabExpandAria')} title={t('rehearsalTitle')}
      onClick={() => expanded ? collapse(false) : setExpanded(true)}>
      <span className="rehearsal-dock__beacon" aria-hidden="true" />
      <span className="rehearsal-dock__tab-label" aria-hidden="true">{t('rehearsalTabShort')}</span>
      <RotateCcw size={12} strokeWidth={2.4} aria-hidden="true" />
    </button>
    <section id={panelId} className="rehearsal-dock__panel" role="group" aria-labelledby={titleId} inert={!expanded || undefined}>
      <div className="rehearsal-dock__head">
        <span className="rehearsal-dock__glyph" aria-hidden="true"><FlaskConical size={17} /></span>
        <div>
          <h2 id={titleId} className="rehearsal-dock__title">{t('rehearsalTitle')}</h2>
          <p className="rehearsal-dock__desc">{t('rehearsalDesc')}</p>
        </div>
      </div>
      {expanded && <RehearsalEventPreferences sandbox={sandbox} />}
      <div className="rehearsal-dock__actions">
        <button type="button" className="rehearsal-dock__action" data-variant="reset" data-confirming={confirming || undefined} onClick={onResetClick}>
          <RotateCcw size={15} aria-hidden="true" />
          {confirming ? t('rehearsalResetConfirmBtn') : <>{t('rehearsalResetBtn')}</>}
        </button>
        <p className="rehearsal-dock__hint" aria-live="polite">{confirming ? t('rehearsalResetConfirmHint') : ''}</p>
        <button type="button" className="rehearsal-dock__action" data-variant="back" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          {t('rehearsalBackProfileBtn')}
        </button>
      </div>
    </section>
    <p className="rehearsal-dock__toast" data-visible={resetNotice || undefined} aria-hidden="true">
      <Check size={14} strokeWidth={2.6} />{t('rehearsalRestoredToast')}
    </p>
    <p className="rehearsal-dock__sr" role="status" aria-live="polite">{resetNotice ? t('rehearsalRestoredToast') : ''}</p>
  </aside>;
}

export default function FieldPage({ onBack }: { onBack: () => void }) {
  const [session, setSession] = useState<{ sandbox: RehearsalFieldSandbox; generation: number; needsIdbClear: boolean }>(() => {
    const shouldReset = hasRehearsalResetFlag();
    const sandbox = createRehearsalSupabaseClient({ reset: shouldReset });
    if (shouldReset) clearRehearsalResetParam();
    return { sandbox, generation: 1, needsIdbClear: shouldReset };
  });
  const [mapId, setMapId] = useState(() => session.sandbox.location.mapId);
  const [resetNotice, setResetNotice] = useState(false);
  const [resetting, setResetting] = useState(() => session.needsIdbClear);
  const sessionRef = useRef(session.sandbox);
  sessionRef.current = session.sandbox;
  const resetSeq = useRef(0);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => { unmountedRef.current = true; };
  }, []);

  useEffect(() => {
    if (!session.needsIdbClear) return;
    let cancelled = false;
    const seq = resetSeq.current;
    void session.sandbox.clearIndexedDb().finally(() => {
      if (cancelled || unmountedRef.current || resetSeq.current !== seq) return;
      setSession(prev => ({ ...prev, needsIdbClear: false }));
      setResetting(false);
    });
    return () => { cancelled = true; };
  }, [session.needsIdbClear, session.sandbox]);

  const performReset = useCallback(() => {
    const seq = ++resetSeq.current;
    setResetting(true);
    const activeSandbox = sessionRef.current;
    void Promise.resolve()
      .then(() => activeSandbox.clearIndexedDb())
      .finally(() => {
        if (unmountedRef.current || resetSeq.current !== seq) return;
        const nextSandbox = createRehearsalSupabaseClient({ reset: true });
        setSession(prev => ({ sandbox: nextSandbox, generation: prev.generation + 1, needsIdbClear: false }));
        setMapId(nextSandbox.location.mapId);
        setResetting(false);
        setResetNotice(true);
      });
  }, []);

  useEffect(() => {
    if (!resetNotice) return;
    const timer = window.setTimeout(() => setResetNotice(false), 2400);
    return () => window.clearTimeout(timer);
  }, [resetNotice]);

  useEffect(() => {
    function onHashChange() {
      if (!hasRehearsalResetFlag()) return;
      clearRehearsalResetParam();
      performReset();
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [performReset]);

  const { sandbox, generation } = session;
  const maps = useRehearsalMaps(sandbox);
  const activeMapId = maps.some(m => m.id === mapId) ? mapId : sandbox.location.mapId;
  const location = useMemo(() => ({
    ...sandbox.location,
    mapId: activeMapId,
  }), [sandbox.location, activeMapId]);
  const activity = useRehearsalActivity(sandbox, activeMapId);

  return <>
    {!resetting && <LiveFieldPage
      key={generation}
      client={sandbox.client}
      userId={sandbox.userId}
      location={location}
      activity={activity}
      maps={maps}
      mapsLoaded
      eventDays={sandbox.eventDays}
      eventDayHours={sandbox.eventDayHours}
      onMapChange={setMapId}
      onRetryMap={() => {}}
      onBack={onBack}
    />}
    <RehearsalDock sandbox={sandbox} resetNotice={resetNotice} onReset={performReset} onBack={onBack} />
  </>;
}
