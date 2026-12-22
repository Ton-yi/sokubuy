import {
  useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, X } from 'lucide-react';
import type { ActivityRehearsal } from '../../lib/demo-store.ts';
import type { CloudDemandTask } from '../../lib/cloud-demand.ts';
import type { MapSheetDragMode, MapSheetLevel } from '../../lib/field-map-sheet-motion.ts';
import { fieldEditorScrollDelta } from '../../lib/field-viewport.ts';
import { FieldDetailHeader, type FieldDetailHeaderOptions } from '../FieldDetailHeader.tsx';
import type { FieldMapBackground } from '../FieldMapCanvas.tsx';
import { FieldSheetLayers, handleFieldPanelKey } from '../FieldSheetSubpanel.tsx';
import { mapSheetExpandLabel } from '../fieldMapSheetDrag.ts';
import { useFieldBackdropDismiss } from '../useFieldBackdropDismiss.ts';
import { useFieldSheetDrag } from '../useFieldSheetDrag.ts';
import { useFieldSheetEditorVisibility } from '../useFieldViewport.ts';
import { useFieldMessages } from '../../i18n/field.ts';
import '../field-page.css';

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

export function FieldSheet({ title, close, beforeClose, restoreTo, children, label, closeLabel, initialFocus, dragBody = false, dismissDisabled = false, mapSheet, settingsList = false, detailHeader, headerAction, revealEditor = false, navigation, back, stacked = false }: {
  title: string; close: () => boolean | void; beforeClose?: () => boolean; restoreTo: HTMLElement | SVGElement | null; children: ReactNode;
  label?: string; closeLabel?: string; initialFocus?: string; dragBody?: boolean; dismissDisabled?: boolean; mapSheet?: MapSheet; settingsList?: boolean;
  detailHeader?: FieldDetailHeaderOptions; headerAction?: ReactNode; revealEditor?: boolean; navigation?: RefObject<HTMLElement | null>;
  back?: { label?: string; onBack: () => void };
  stacked?: boolean;
}) {
  const { t } = useFieldMessages();
  const resolvedLabel = label ?? t('sheetLabelBoothDetail');
  const resolvedCloseLabel = closeLabel ?? t('sheetCloseAria', { label: resolvedLabel });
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
  const returnAfterComment = useRef<MapSheetLevel | null>(null);
  const commentReturnFrame = useRef<number | undefined>(undefined);
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const snap = useFieldSheetDrag(panel, closeFromSurface, dragBody, dismissDisabled, {
    beforeClose: () => beforeCloseRef.current?.() !== false,
    nativeScroll: settingsList,
    mapSheet: mapSheet && { level: mapSheet.level, onLevel(level) {
      if (level !== 'high') {
        returnAfterDeferral.current = null;
        returnAfterComment.current = null;
      }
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
  useEffect(() => {
    if (!mapPreview) {
      returnAfterDeferral.current = null;
      returnAfterComment.current = null;
    }
    return () => {
      if (commentReturnFrame.current !== undefined) {
        window.cancelAnimationFrame(commentReturnFrame.current);
        commentReturnFrame.current = undefined;
      }
    };
  }, [mapPreview]);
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
    returnAfterComment.current = null;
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
    if (commentReturnFrame.current !== undefined) {
      window.cancelAnimationFrame(commentReturnFrame.current);
      commentReturnFrame.current = undefined;
    }
    const drawer = panel.current;
    const grip = drawer?.firstElementChild;
    if (mapSheet?.level !== 'middle' || !drawer || !grip || !drawer.contains(target) || grip.contains(target) || host.current?.firstElementChild) return;
    const bounds = target.getBoundingClientRect();
    const clipped = bounds.top < grip.getBoundingClientRect().bottom || bounds.bottom > drawer.getBoundingClientRect().bottom;
    const isCommentInput = target.matches('textarea[data-field-comment]');
    if (!isCommentInput && !(tabbing.current && clipped)) return;
    if (isCommentInput) returnAfterComment.current = 'middle';
    snap('high', () => {
      if (document.activeElement !== target || !drawer.contains(target)) return;
      const group = target.closest('[data-field-editor-group]');
      const delta = fieldEditorScrollDelta(target.getBoundingClientRect(), grip.getBoundingClientRect().bottom, drawer.getBoundingClientRect().bottom, group?.getBoundingClientRect().bottom);
      if (delta) drawer.scrollBy({ top: delta, behavior: 'instant' });
    });
  }

  function restoreAfterCommentBlur(target: EventTarget) {
    // Any control may be the one losing focus (the textarea, a composer action on browsers that
    // focus buttons, or another field reached from the comment); the drawer returns once focus
    // leaves both the comment block and every other editable field of this drawer.
    if (!returnAfterComment.current || !(target instanceof HTMLElement)) return;
    if (commentReturnFrame.current !== undefined) window.cancelAnimationFrame(commentReturnFrame.current);
    commentReturnFrame.current = window.requestAnimationFrame(() => {
      commentReturnFrame.current = undefined;
      // Do not collapse the background drawer behind an open subpanel or modal dialog.
      if (host.current?.firstElementChild || document.querySelector('dialog[open]')) {
        returnAfterComment.current = null;
        return;
      }
      const active = document.activeElement;
      if (active instanceof Element && active.closest('.field-task-comments, [data-composer-popup]')) return;
      // Hopping to another field of the same drawer keeps the keyboard up: stay expanded and
      // keep the pending return for when that field is left in turn.
      if (active instanceof HTMLElement && panel.current?.contains(active) &&
        (active.isContentEditable || active.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, select'))) return;
      const level = returnAfterComment.current;
      returnAfterComment.current = null;
      if (level && currentSheet.current && activeMapLevel(currentSheet.current.level) === 'high') {
        snap(level);
      }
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
        onFocusCapture={event => revealPreviewFocus(event.target)}
        onBlurCapture={event => restoreAfterCommentBlur(event.target)}>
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
            title={title} titleId={titleId} onClose={requestClose} closeLabel={resolvedCloseLabel} />
            : <header data-has-back={back ? '' : undefined}>
              {back && <button type="button" data-no-swipe className="field-icon-button field-sheet-back"
                aria-label={back.label ?? t('sheetBackAria')} onClick={back.onBack}><ArrowLeft size={20} aria-hidden="true" /></button>}
              <div><small>{resolvedLabel} · {mapSheet && mapSheet.level !== 'high' ? t('sheetExpandUp') : t('sheetCollapseDown')}</small><h2 id={titleId}>{title}</h2></div>
              {headerAction ? (
                <div className="field-sheet-head-actions" data-no-swipe>
                  {headerAction}
                  <button type="button" data-no-swipe className="field-icon-button" onClick={requestClose} aria-label={resolvedCloseLabel}><X size={21} /></button>
                </div>
              ) : (
                <button type="button" data-no-swipe className="field-icon-button" onClick={requestClose} aria-label={resolvedCloseLabel}><X size={21} /></button>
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
