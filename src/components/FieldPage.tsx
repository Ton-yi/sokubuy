import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, FlaskConical, RotateCcw, X } from 'lucide-react';
import type { ActivityRehearsal } from '../lib/demo-store.ts';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import type { MapSheetDragMode, MapSheetLevel } from '../lib/field-map-sheet-motion.ts';
import { fieldEditorScrollDelta } from '../lib/field-viewport.ts';
import { createRehearsalSupabaseClient, stripRehearsalResetParam, type RehearsalFieldSandbox } from '../lib/rehearsal-field-client.ts';
import { FieldDetailHeader, type FieldDetailHeaderOptions } from './FieldDetailHeader.tsx';
import type { FieldMapBackground } from './FieldMapCanvas.tsx';
import { FieldSheetLayers, handleFieldPanelKey } from './FieldSheetSubpanel.tsx';
import LiveFieldPage from './LiveFieldPage.tsx';
import { mapSheetExpandLabel } from './fieldMapSheetDrag.ts';
import { useFieldBackdropDismiss } from './useFieldBackdropDismiss.ts';
import { useFieldSheetDrag } from './useFieldSheetDrag.ts';
import { useFieldSheetEditorVisibility } from './useFieldViewport.ts';
import './field-page.css';

export interface FieldActivity extends ActivityRehearsal {
  eventName: string;
  eventDay?: string | null;
  venueName?: string;
  hallName: string;
  background?: FieldMapBackground;
}

export type FieldSharedRequests = { onRefresh: () => void } & (
  { status: 'loading' } | { status: 'error'; error: string } | { status: 'ready'; rows: readonly CloudDemandTask[] }
);

type MapSheet = {
  identity: string;
  level: MapSheetLevel;
  onLevel: (level: MapSheetLevel) => void;
  control?: RefObject<((level: MapSheetLevel, onSettled?: () => void) => void) | null>;
  productRows: number;
  onSubpanelChange?: (open: boolean) => void;
  /** 'snap' (default) = three stops; 'free' = stepless drawer that parks where released. */
  dragMode?: MapSheetDragMode;
  /** Host-owned free parking height, so a remounted drawer reopens where it was parked. */
  parkedHeightRef?: { current: number | undefined };
  /** Free mode: the height the drawer rests at / heads to; `undefined` once closed or back in snap mode. */
  onParkedChange?: (height: number | undefined) => void;
};

export function FieldSheet({ title, close, beforeClose, restoreTo, children, label = '摊位详情', closeLabel, initialFocus, dragBody = false, dismissDisabled = false, mapSheet, settingsList = false, detailHeader, headerAction, revealEditor = false, navigation, back, stacked = false }: {
  title: string; close: () => boolean | void; beforeClose?: () => boolean; restoreTo: HTMLElement | SVGElement | null; children: ReactNode;
  label?: string; closeLabel?: string; initialFocus?: string; dragBody?: boolean; dismissDisabled?: boolean; mapSheet?: MapSheet; settingsList?: boolean;
  detailHeader?: FieldDetailHeaderOptions; headerAction?: ReactNode; revealEditor?: boolean; navigation?: RefObject<HTMLElement | null>;
  back?: { label?: string; onBack: () => void };
  stacked?: boolean;
}) {
  const panel = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const parentLayers = useContext(FieldSheetLayers);
  const mapPreview = Boolean(mapSheet);
  const freeMapSheet = mapSheet?.dragMode === 'free';
  const titleId = useId();
  const closeRef = useRef(close);
  closeRef.current = close;
  function closeFromSurface(): boolean {
    if (host.current?.firstElementChild || document.querySelector('dialog[open]')) return false;
    return closeRef.current() !== false;
  }
  const requestCloseRef = useRef<() => void>(() => {});
  const backdropHandlers = useFieldBackdropDismiss(() => requestCloseRef.current());
  useFieldSheetEditorVisibility(panel, Boolean(detailHeader) || revealEditor);
  const returnAfterDeferral = useRef<MapSheetLevel | null>(null);
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const snap = useFieldSheetDrag(panel, closeFromSurface, dragBody, dismissDisabled, {
    beforeClose: () => beforeCloseRef.current?.() !== false,
    nativeScroll: settingsList,
    mapSheet: mapSheet && { level: mapSheet.level, onLevel(level) {
      if (level !== 'high') returnAfterDeferral.current = null;
      mapSheet.onLevel(level);
    }, free: freeMapSheet, parked: mapSheet.parkedHeightRef, onParkedChange: mapSheet.onParkedChange },
  });
  function activeMapLevel(fallback: MapSheetLevel) {
    return (panel.current?.dataset.mapTargetLevel as MapSheetLevel | undefined) ?? fallback;
  }
  const deferralSpace = useRef<(expand: boolean) => void>(() => {});
  deferralSpace.current = expand => {
    if (!mapSheet) return;
    const level = activeMapLevel(mapSheet.level);
    if (expand && level !== 'high') {
      returnAfterDeferral.current = level;
      snap('high');
    } else if (!expand && returnAfterDeferral.current) {
      const level = returnAfterDeferral.current;
      returnAfterDeferral.current = null;
      snap(level);
    }
  };
  const onSubpanelChange = mapSheet?.onSubpanelChange;
  const layers = useMemo(() => ({ host, backdrop, navigation, onSubpanelChange, deferralSpace: mapPreview ? deferralSpace : undefined }),
    [navigation, mapPreview, onSubpanelChange]);
  useEffect(() => { if (!mapPreview) returnAfterDeferral.current = null; }, [mapPreview]);
  useImperativeHandle(mapSheet?.control, () => snap, [snap]);
  const currentSheet = useRef(mapSheet);
  currentSheet.current = mapSheet;
  const previousIdentity = useRef(mapSheet?.identity);
  useLayoutEffect(() => {
    const next = currentSheet.current;
    const previous = previousIdentity.current;
    previousIdentity.current = next?.identity;
    const drawer = panel.current;
    if (!previous || !next || next.identity === previous || !drawer) return;
    returnAfterDeferral.current = null;
    // A free drawer keeps its parked height across booths (stops().middle is the
    // parking memory); only the reading position resets to the top.
    drawer.scrollTop = 0;
    if (drawer.dataset.sheetMotion && drawer.dataset.sheetMotion !== 'rest') {
      // A free drawer lets an in-flight park / expand land where it was heading.
      snap(next.dragMode === 'free' ? (drawer.dataset.mapTargetLevel as MapSheetLevel | undefined) ?? next.level : next.level);
    }
  }, [mapSheet?.identity, snap]);
  const requestClose = () => {
    if (beforeCloseRef.current?.() === false) return;
    if (dismissDisabled) return;
    if (mapSheet) snap('closed');
    else if (!host.current?.firstElementChild && !document.querySelector('dialog[open]')) snap('closed');
  };
  requestCloseRef.current = requestClose;
  const backRef = useRef(back);
  backRef.current = back;
  const keyState = useRef({ requestClose, level: mapSheet?.level });
  keyState.current = { requestClose, level: mapSheet?.level };
  const tabbing = useRef(false);

  function revealPreviewFocus(target: HTMLElement) {
    const drawer = panel.current;
    const grip = drawer?.firstElementChild;
    if (mapSheet?.level !== 'middle' || !drawer || !grip || !drawer.contains(target) || grip.contains(target) || host.current?.firstElementChild) return;
    const bounds = target.getBoundingClientRect();
    const clipped = bounds.top < grip.getBoundingClientRect().bottom || bounds.bottom > drawer.getBoundingClientRect().bottom;
    if (!target.matches('textarea[data-field-comment]') && !(tabbing.current && clipped)) return;
    snap('high', () => {
      if (document.activeElement !== target || !drawer.contains(target)) return;
      const delta = fieldEditorScrollDelta(target.getBoundingClientRect(), grip.getBoundingClientRect().bottom, drawer.getBoundingClientRect().bottom);
      if (delta) drawer.scrollBy({ top: delta, behavior: 'instant' });
    });
  }

  useLayoutEffect(() => {
    const drawer = panel.current;
    const page = drawer?.closest<HTMLElement>('.live-field-page');
    if (!mapPreview || !drawer || !page) return;
    const measure = () => {
      if (drawer.dataset.sheetMotion && drawer.dataset.sheetMotion !== 'rest') return;
      const height = page.getBoundingClientRect().bottom - drawer.getBoundingClientRect().top;
      page.style.setProperty('--live-field-map-sheet-height', Math.max(0, height) + 'px');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(drawer);
    return () => {
      observer.disconnect();
      page.style.removeProperty('--live-field-map-sheet-height');
    };
  }, [mapPreview]);
  const restoration = useRef(restoreTo);
  restoration.current = restoreTo;
  useEffect(() => {
    const previous = document.activeElement;
    // Only the root FieldSheet owns the body scroll lock; stacked children rely
    // on the root's lock so cleanup cannot race with the parent restoring overflow.
    const overflow = document.body.style.overflow;
    if (!stacked) document.body.style.overflow = 'hidden';
    if (!host.current?.firstElementChild && !panel.current?.contains(document.activeElement)) {
      (panel.current?.querySelector<HTMLElement>(initialFocus ?? 'button') ?? panel.current?.querySelector('button'))?.focus({ preventScroll: true });
    }
    let tabReset: number | undefined;
    function keydown(event: KeyboardEvent) {
      if (!panel.current || host.current?.firstElementChild) return;
      const { requestClose, level } = keyState.current;
      // The exposed part of the map remains keyboard-accessible in both preview sizes.
      if (event.key === 'Tab' && level && level !== 'high') {
        // The browser chooses the next control as the default action of this keypress.
        if (level === 'middle' && !event.defaultPrevented) {
          tabbing.current = true;
          window.clearTimeout(tabReset);
          tabReset = window.setTimeout(() => { tabbing.current = false; }, 0);
        }
        return;
      }
      // When a back handler is provided and we're inside a focused subpage (no
      // subpanel or open dialog), Escape pops up a level instead of closing.
      if (event.key === 'Escape' && backRef.current && !event.defaultPrevented &&
        !document.querySelector('dialog[open]:not([data-field-navigation-dialog])')) {
        event.preventDefault();
        backRef.current.onBack();
        return;
      }
      handleFieldPanelKey(event, panel.current, requestClose, navigation?.current);
    }
    document.addEventListener('keydown', keydown);
    return () => {
      if (!stacked) document.body.style.overflow = overflow;
      document.removeEventListener('keydown', keydown);
      window.clearTimeout(tabReset);
      tabbing.current = false;
      const target = restoration.current ?? previous;
      const active = document.activeElement;
      const usingMap = mapPreview && active?.closest('.live-field-workspace, .field-rehearsal .field-frame') && !active.closest('[inert]');
      if (!usingMap && !navigation?.current?.contains(active) && (target instanceof HTMLElement || target instanceof SVGElement) &&
        target.isConnected && target.getClientRects().length && !target.closest('[inert]')) {
        target.focus({ preventScroll: true });
      }
    };
  }, [initialFocus, navigation, mapPreview, stacked]);

  // When stacked, lock the underlying parent sheet while mounted so focus, Tab,
  // and clicks naturally yield to this child drawer.
  useLayoutEffect(() => {
    if (!stacked) return;
    const parentBackdrop = parentLayers?.backdrop.current;
    if (!parentBackdrop) return;
    const previousInert = parentBackdrop.inert;
    parentBackdrop.inert = true;
    return () => { parentBackdrop.inert = previousInert; };
  }, [stacked, parentLayers]);
  const content = <FieldSheetLayers.Provider value={layers}>
    <div ref={backdrop} className="field-backdrop" data-map-preview={mapPreview || undefined}
      data-stacked={stacked || undefined} data-field-sheet-stacked={stacked ? '' : undefined}
      data-map-product-rows={mapSheet ? Math.min(2, mapSheet.productRows) : undefined} {...(mapSheet ? {} : backdropHandlers)}
      onClickCapture={event => {
        // A queued activation can still name a control in the now-inert drawer.
        // Portal events share this React ancestry, but their DOM targets are in the editing layer.
        if (host.current?.firstElementChild && event.currentTarget.contains(event.target as Node)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      <section className="field-sheet" ref={panel} role="dialog" aria-modal={!navigation && (!mapSheet || mapSheet.level === 'high') || undefined} aria-labelledby={titleId}
        data-drag-body={dragBody || undefined} data-map-level={mapSheet?.level}
        data-map-drag-mode={freeMapSheet ? 'free' : undefined}
        data-settings-sheet={settingsList ? '' : undefined}
        data-booth-detail={detailHeader ? true : undefined} onClick={event => event.stopPropagation()}
        onFocusCapture={event => revealPreviewFocus(event.target)}>
        <div className="field-sheet-grip">
          {mapSheet ? <button type="button" className="field-detail-expand" aria-label={mapSheetExpandLabel(mapSheet.level, freeMapSheet)}
            onClick={() => {
              const activeLevel = activeMapLevel(mapSheet.level);
              // Free: 'middle' is the parked height (or the default middle stop before any park).
              if (freeMapSheet) snap(activeLevel === 'high' ? 'middle' : 'high');
              else snap(activeLevel === 'middle' ? 'high' : 'middle');
            }}
            onKeyDown={event => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
              event.preventDefault();
              const activeLevel = activeMapLevel(mapSheet.level);
              if (freeMapSheet) {
                if (event.key === 'ArrowUp') snap('high');
                else snap(activeLevel === 'high' ? 'middle' : 'closed');
                return;
              }
              if (event.key === 'ArrowUp') snap(activeLevel === 'low' ? 'middle' : 'high');
              else snap(activeLevel === 'high' ? 'middle' : activeLevel === 'middle' ? 'low' : 'closed');
            }}><span className="field-sheet-handle" /></button> : <div className="field-sheet-handle" />}
          {detailHeader ? <FieldDetailHeader {...detailHeader} anchorMenu={mapSheet?.level === 'low' || mapSheet?.level === 'middle'}
            title={title} titleId={titleId} onClose={requestClose} closeLabel={closeLabel ?? ('关闭' + label)} />
            : <header data-has-back={back ? '' : undefined}>
              {back && <button type="button" data-no-swipe className="field-icon-button field-sheet-back"
                aria-label={back.label ?? '返回上一级'} onClick={back.onBack}><ArrowLeft size={20} aria-hidden="true" /></button>}
              <div><small>{label} · {mapSheet && mapSheet.level !== 'high' ? '上滑展开' : '下滑收起'}</small><h2 id={titleId}>{title}</h2></div>
              {headerAction ? (
                <div className="field-sheet-head-actions" data-no-swipe>
                  {headerAction}
                  <button type="button" data-no-swipe className="field-icon-button" onClick={requestClose} aria-label={closeLabel ?? ('关闭' + label)}><X size={21} /></button>
                </div>
              ) : (
                <button type="button" data-no-swipe className="field-icon-button" onClick={requestClose} aria-label={closeLabel ?? ('关闭' + label)}><X size={21} /></button>
              )}
            </header>}
        </div>
        <div className="field-sheet-content">{children}</div>
      </section>
    </div>
    <div ref={host} className="field-sheet-subpanel-host" />
  </FieldSheetLayers.Provider>;
  if (stacked) return createPortal(content, parentLayers?.host.current ?? document.body);
  return content;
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

function RehearsalDock({ resetNotice, onReset, onBack }: { resetNotice: boolean; onReset: () => void; onBack: () => void }) {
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

  return <aside ref={dock} className="rehearsal-dock" aria-label="本机演练模式控制" data-expanded={expanded || undefined} onKeyDown={onKeyDown}>
    <style>{REHEARSAL_DOCK_CSS}</style>
    <button ref={tab} type="button" className="rehearsal-dock__tab" aria-expanded={expanded} aria-controls={panelId}
      aria-label={expanded ? '收起演练控制' : '本机演练模式 · 展开重置'} title="本机演练模式"
      onClick={() => expanded ? collapse(false) : setExpanded(true)}>
      <span className="rehearsal-dock__beacon" aria-hidden="true" />
      <span className="rehearsal-dock__tab-label" aria-hidden="true">演练</span>
      <RotateCcw size={12} strokeWidth={2.4} aria-hidden="true" />
    </button>
    <section id={panelId} className="rehearsal-dock__panel" role="group" aria-labelledby={titleId} inert={!expanded || undefined}>
      <div className="rehearsal-dock__head">
        <span className="rehearsal-dock__glyph" aria-hidden="true"><FlaskConical size={17} /></span>
        <div>
          <h2 id={titleId} className="rehearsal-dock__title">本机演练模式</h2>
          <p className="rehearsal-dock__desc">操作仅保存在此浏览器，不会同步云端</p>
        </div>
      </div>
      <div className="rehearsal-dock__actions">
        <button type="button" className="rehearsal-dock__action" data-variant="reset" data-confirming={confirming || undefined} onClick={onResetClick}>
          <RotateCcw size={15} aria-hidden="true" />
          {confirming ? '再点一次确认重置' : <>重置演练数据</>}
        </button>
        <p className="rehearsal-dock__hint" aria-live="polite">{confirming ? '本机改动将清空，恢复为初始演练数据' : ''}</p>
        <button type="button" className="rehearsal-dock__action" data-variant="back" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          返回个人档案
        </button>
      </div>
    </section>
    <p className="rehearsal-dock__toast" data-visible={resetNotice || undefined} aria-hidden="true">
      <Check size={14} strokeWidth={2.6} />已恢复初始演练数据
    </p>
    <p className="rehearsal-dock__sr" role="status" aria-live="polite">{resetNotice ? '已恢复初始演练数据' : ''}</p>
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
  const activeMapId = sandbox.maps.some(m => m.id === mapId) ? mapId : sandbox.location.mapId;
  const location = useMemo(() => ({
    ...sandbox.location,
    mapId: activeMapId,
  }), [sandbox.location, activeMapId]);
  const activity = useMemo(() => sandbox.getActivity(activeMapId), [sandbox, activeMapId]);

  return <>
    {!resetting && <LiveFieldPage
      key={generation}
      client={sandbox.client}
      userId={sandbox.userId}
      location={location}
      activity={activity}
      maps={sandbox.maps}
      mapsLoaded
      eventDays={sandbox.eventDays}
      eventDayHours={sandbox.eventDayHours}
      onMapChange={setMapId}
      onRetryMap={() => {}}
      onBack={onBack}
    />}
    <RehearsalDock resetNotice={resetNotice} onReset={performReset} onBack={onBack} />
  </>;
}
