import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ArrowLeft, Check, FlaskConical, RotateCcw, Upload } from 'lucide-react';
import { readPrivateRehearsal, type PrivateRehearsal } from '../lib/private-rehearsal.ts';
import {
  createRehearsalSupabaseClient,
  stripRehearsalResetParam,
  type RehearsalFieldSandbox,
} from '../lib/rehearsal-field-client.ts';
import LiveFieldPage from './LiveFieldPage.tsx';
import { useRehearsalActivity, useRehearsalMaps } from './useRehearsalActivity.ts';
import { RehearsalEventPreferences } from './RehearsalEventPreferences.tsx';

function hasResetParam(): boolean {
  if (typeof window === 'undefined') return false;
  const hashQuery = window.location.hash.includes('?') ? window.location.hash.slice(window.location.hash.indexOf('?') + 1) : '';
  return new URLSearchParams(hashQuery).get('reset') === '1'
    || new URLSearchParams(window.location.search).get('reset') === '1';
}

function clearResetParam() {
  if (typeof window === 'undefined') return;
  const nextUrl = stripRehearsalResetParam(window.location);
  if (nextUrl !== null) {
    window.history.replaceState(window.history.state, '', nextUrl);
  }
}

/* Rehearsal dock: a slim right-edge tab tucked under the live topbar. It sits
   outside LiveFieldPage's stacking context, so it hides itself (sibling
   selectors) whenever a sheet, dialog, keyboard or map-chrome-hide is active
   instead of relying on z-index alone. Kept identical to FieldPage.tsx. */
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
.rehearsal-dock__action[data-variant='secondary'] {
  color: var(--ui-ink); background: var(--ui-surface-high); border-color: var(--ui-border-subtle);
}
.rehearsal-dock__action[data-variant='back'] { color: var(--ui-ink-secondary); background: transparent; }
.rehearsal-dock__action:disabled { opacity: .55; cursor: progress; }
@media (hover: hover) and (pointer: fine) {
  .rehearsal-dock__action[data-variant='reset']:not([data-confirming]):hover { background: var(--ui-accent-soft-hover, var(--ui-accent-soft)); }
  .rehearsal-dock__action[data-variant='secondary']:not(:disabled):hover { border-color: var(--ui-border-strong, var(--ui-border-subtle)); }
  .rehearsal-dock__action[data-variant='back']:hover { background: var(--ui-surface-high); color: var(--ui-ink); }
}
.rehearsal-dock__hint { min-height: 1em; font-size: 11px; line-height: 1.4; text-align: center; color: var(--ui-ink-subtle); }
.rehearsal-dock__hint:empty { min-height: 0; margin-top: -6px; }
.rehearsal-dock__error {
  padding: 8px 10px; border-radius: 10px; font-size: 12px; line-height: 1.45;
  color: var(--ui-danger-fg); background: var(--ui-danger-bg); border: 1px solid var(--ui-danger-border);
}
.rehearsal-dock__file { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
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

type RehearsalDockProps = {
  sandbox: RehearsalFieldSandbox;
  notice: string | null;
  collapseSignal: number;
  privateInfo: { title: string; requestCount: number } | null;
  importBusy: boolean;
  importError: string | null;
  onReset: () => void;
  onImportPrivate: (file: File) => void;
  onExitPrivate: () => void;
  onBack: () => void;
};

function RehearsalDock({
  sandbox,
  notice,
  collapseSignal,
  privateInfo,
  importBusy,
  importError,
  onReset,
  onImportPrivate,
  onExitPrivate,
  onBack,
}: RehearsalDockProps) {
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const dock = useRef<HTMLElement>(null);
  const tab = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const titleId = useId();

  useEffect(() => {
    if (collapseSignal <= 1) return;
    setExpanded(false);
    setConfirming(false);
  }, [collapseSignal]);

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

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setConfirming(false);
    onImportPrivate(file);
  }

  function onExitPrivateClick() {
    onExitPrivate();
    collapse(true);
  }

  return <aside ref={dock} className="rehearsal-dock" aria-label="本机演练模式控制" data-expanded={expanded || undefined} onKeyDown={onKeyDown}>
    <style>{REHEARSAL_DOCK_CSS}</style>
    <input
      ref={fileInput}
      type="file"
      accept=".json,application/json"
      className="rehearsal-dock__file"
      aria-label="选择本机演练包 JSON 文件"
      onChange={onFileChange}
    />
    <button ref={tab} type="button" className="rehearsal-dock__tab" aria-expanded={expanded} aria-controls={panelId}
      aria-label={expanded ? '收起演练控制' : '本机演练模式 · 展开重置与导入'} title="本机演练模式"
      onClick={() => expanded ? collapse(false) : setExpanded(true)}>
      <span className="rehearsal-dock__beacon" aria-hidden="true" />
      <span className="rehearsal-dock__tab-label" aria-hidden="true">演练</span>
      <RotateCcw size={12} strokeWidth={2.4} aria-hidden="true" />
    </button>
    <section id={panelId} className="rehearsal-dock__panel" role="group" aria-labelledby={titleId} inert={!expanded || undefined}>
      <div className="rehearsal-dock__head">
        <span className="rehearsal-dock__glyph" aria-hidden="true"><FlaskConical size={17} /></span>
        <div>
          <h2 id={titleId} className="rehearsal-dock__title">{privateInfo ? '私有演练包' : '本机演练模式'}</h2>
          <p className="rehearsal-dock__desc">
            {privateInfo
              ? `${privateInfo.title} · ${privateInfo.requestCount} 项需求（图片仅留在本机内存）`
              : '操作仅保存在此浏览器，不会同步云端'}
          </p>
        </div>
      </div>
      {importError && <p className="rehearsal-dock__error" role="alert">{importError}</p>}
      {expanded && <RehearsalEventPreferences sandbox={sandbox} />}
      <div className="rehearsal-dock__actions">
        <button type="button" className="rehearsal-dock__action" data-variant="reset" data-confirming={confirming || undefined} onClick={onResetClick}>
          <RotateCcw size={15} aria-hidden="true" />
          {confirming ? '再点一次确认重置' : <>重置演练数据</>}
        </button>
        <p className="rehearsal-dock__hint" aria-live="polite">{confirming ? '本机改动将清空，恢复为初始演练数据' : ''}</p>
        <button
          type="button"
          className="rehearsal-dock__action"
          data-variant="secondary"
          disabled={importBusy}
          onClick={() => fileInput.current?.click()}
        >
          <Upload size={15} aria-hidden="true" />
          {importBusy ? '正在读取演练包…' : privateInfo ? '更换演练包 (JSON)' : '导入演练包 (JSON)'}
        </button>
        {privateInfo && (
          <button type="button" className="rehearsal-dock__action" data-variant="secondary" onClick={onExitPrivateClick}>
            <FlaskConical size={15} aria-hidden="true" />
            切回内置演练
          </button>
        )}
        <button type="button" className="rehearsal-dock__action" data-variant="back" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          返回个人档案
        </button>
      </div>
    </section>
    <p className="rehearsal-dock__toast" data-visible={Boolean(notice) || undefined} aria-hidden="true">
      <Check size={14} strokeWidth={2.6} />{notice ?? ''}
    </p>
    <p className="rehearsal-dock__sr" role="status" aria-live="polite">{notice ?? ''}</p>
  </aside>;
}

export default function FixtureFieldPage({ onBack }: { onBack: () => void }) {
  const [session, setSession] = useState<{
    sandbox: RehearsalFieldSandbox;
    generation: number;
    needsIdbClear: boolean;
    privateInfo: { title: string; requestCount: number } | null;
  }>(() => {
    const reset = hasResetParam();
    const sandbox = createRehearsalSupabaseClient({ reset });
    if (reset) clearResetParam();
    return { sandbox, generation: 1, needsIdbClear: reset, privateInfo: null };
  });
  const [mapId, setMapId] = useState(() => session.sandbox.location.mapId);
  const [notice, setNotice] = useState<string | null>(null);
  const [resetting, setResetting] = useState(() => session.needsIdbClear);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const sessionSandboxRef = useRef(session.sandbox);
  sessionSandboxRef.current = session.sandbox;
  const privatePkgRef = useRef<PrivateRehearsal | null>(null);
  const retiredPkgsRef = useRef<PrivateRehearsal[]>([]);
  const resetSeqRef = useRef(0);
  const importSeqRef = useRef(0);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      for (const retired of retiredPkgsRef.current.splice(0)) retired.release();
      privatePkgRef.current?.release();
      privatePkgRef.current = null;
    };
  }, []);

  useEffect(() => {
    for (const retired of retiredPkgsRef.current.splice(0)) retired.release();
  }, [session.generation]);

  useEffect(() => {
    if (!session.needsIdbClear) return;
    let cancelled = false;
    const seq = resetSeqRef.current;
    void session.sandbox.clearIndexedDb().finally(() => {
      if (cancelled || unmountedRef.current || resetSeqRef.current !== seq) return;
      setSession(prev => ({ ...prev, needsIdbClear: false }));
      setResetting(false);
    });
    return () => { cancelled = true; };
  }, [session.needsIdbClear, session.sandbox]);

  const handleReset = useCallback((forceBuiltIn = false) => {
    const seq = ++resetSeqRef.current;
    setResetting(true);
    setImportError(null);
    const activeSandbox = sessionSandboxRef.current;
    if (forceBuiltIn && privatePkgRef.current) {
      retiredPkgsRef.current.push(privatePkgRef.current);
      privatePkgRef.current = null;
    }
    const activePrivate = forceBuiltIn ? null : privatePkgRef.current;
    void Promise.resolve()
      .then(() => activeSandbox.clearIndexedDb())
      .finally(() => {
        if (unmountedRef.current || resetSeqRef.current !== seq) return;
        const nextSandbox = createRehearsalSupabaseClient({
          reset: true,
          ...(activePrivate ? { privateRehearsal: activePrivate } : {}),
        });
        setSession(prev => ({
          sandbox: nextSandbox,
          generation: prev.generation + 1,
          needsIdbClear: false,
          privateInfo: activePrivate
            ? {
              title: activePrivate.title,
              requestCount: activePrivate.fixture.halls.reduce((sum, h) => sum + h.initial.requests.length, 0),
            }
            : null,
        }));
        setMapId(nextSandbox.location.mapId);
        setResetting(false);
        setNotice('已恢复初始演练数据');
      });
  }, []);

  const handleImportPrivate = useCallback((file: File) => {
    const importSeq = ++importSeqRef.current;
    setImportBusy(true);
    setImportError(null);
    void readPrivateRehearsal(file).then(nextPkg => {
      if (unmountedRef.current || importSeqRef.current !== importSeq) {
        nextPkg.release();
        return;
      }
      if (privatePkgRef.current) retiredPkgsRef.current.push(privatePkgRef.current);
      privatePkgRef.current = nextPkg;
      const nextSandbox = createRehearsalSupabaseClient({ privateRehearsal: nextPkg });
      const requestCount = nextPkg.fixture.halls.reduce((sum, h) => sum + h.initial.requests.length, 0);
      setSession(prev => ({
        sandbox: nextSandbox,
        generation: prev.generation + 1,
        needsIdbClear: false,
        privateInfo: { title: nextPkg.title, requestCount },
      }));
      setMapId(nextSandbox.location.mapId);
      setResetting(false);
      setImportBusy(false);
      setNotice(`已载入演练包：${nextPkg.title}`);
    }).catch(error => {
      if (unmountedRef.current || importSeqRef.current !== importSeq) return;
      setImportBusy(false);
      setImportError(error instanceof Error ? error.message : '无法读取该演练包文件。');
    });
  }, []);

  const handleExitPrivate = useCallback(() => {
    importSeqRef.current += 1;
    setImportBusy(false);
    setImportError(null);
    if (privatePkgRef.current) {
      retiredPkgsRef.current.push(privatePkgRef.current);
      privatePkgRef.current = null;
    }
    const nextSandbox = createRehearsalSupabaseClient();
    setSession(prev => ({
      sandbox: nextSandbox,
      generation: prev.generation + 1,
      needsIdbClear: false,
      privateInfo: null,
    }));
    setMapId(nextSandbox.location.mapId);
    setResetting(false);
    setNotice('已切回内置演练数据');
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    function onHashChange() {
      if (!hasResetParam()) return;
      clearResetParam();
      handleReset(true);
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [handleReset]);

  const { sandbox, generation, privateInfo } = session;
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
    <RehearsalDock sandbox={sandbox}
      notice={notice}
      collapseSignal={generation}
      privateInfo={privateInfo}
      importBusy={importBusy}
      importError={importError}
      onReset={() => handleReset(false)}
      onImportPrivate={handleImportPrivate}
      onExitPrivate={handleExitPrivate}
      onBack={onBack}
    />
  </>;
}
