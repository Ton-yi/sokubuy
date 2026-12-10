import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  COMPOSER_CLEARANCE_PX, COMPOSER_HYSTERESIS_PX, evaluateComposerDockState, shouldReverseSwipeDismissKeyboard,
  type ComposerLayoutState,
} from '../lib/field-composer-motion.ts';

/** Crisp single-line composer height shared by chat and comments (matches field-chat.css). */
export const COMPOSER_SINGLE_LINE_PX = 44;

/** Overlay inset of `.field-chat-compose-actions` from the stage's inline end (see field-chat.css). */
const ACTIONS_OVERLAY_INSET_PX = 4;

type ComposerMetrics = {
  stageWidth: number;
  containerInnerWidth: number;
  actionsWidth: number;
  font: string;
  fontSize: number;
  letterSpacing: number;
};

// One offscreen canvas for every composer: measureText never touches the DOM layout.
let measureContext: CanvasRenderingContext2D | null | undefined;
let measureFont = '';

function textMeasureContext() {
  if (measureContext === undefined) {
    try {
      measureContext = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    } catch {
      measureContext = null;
    }
  }
  return measureContext;
}

function measureFirstLine(text: string, metrics: ComposerMetrics) {
  const firstLine = text.split('\n')[0];
  if (!firstLine) return 0;
  const characters = [...firstLine].length;
  const context = textMeasureContext();
  // Without canvas, overestimate with full-width glyphs so text never slides under the actions.
  if (!context) return characters * metrics.fontSize;
  if (measureFont !== metrics.font) {
    context.font = metrics.font;
    measureFont = metrics.font;
  }
  const width = context.measureText(firstLine).width;
  return metrics.letterSpacing ? width + metrics.letterSpacing * characters : width;
}

function readMetrics(stage: HTMLElement, textarea: HTMLTextAreaElement, actions: HTMLElement | null): ComposerMetrics {
  const style = getComputedStyle(textarea);
  const fontSize = parseFloat(style.fontSize) || 16;
  const paddingStart = parseFloat(style.paddingInlineStart || style.paddingLeft) || 0;
  const stageWidth = stage.clientWidth;
  return {
    stageWidth,
    containerInnerWidth: Math.max(0, stageWidth - paddingStart - ACTIONS_OVERLAY_INSET_PX),
    // offsetWidth ignores transforms, so the gliding actions never skew the measurement.
    actionsWidth: actions?.offsetWidth ?? 0,
    font: `${style.fontStyle} ${style.fontWeight} ${fontSize}px ${style.fontFamily}`,
    fontSize,
    letterSpacing: parseFloat(style.letterSpacing) || 0,
  };
}

export type FieldComposerLayoutOptions = {
  stageRef: RefObject<HTMLElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  actionsRef: RefObject<HTMLElement | null>;
  text: string;
  enabled?: boolean;
  maxTextareaHeight?: number;
};

export type FieldComposerLayout = {
  layoutState: ComposerLayoutState;
  focused: boolean;
  docked: boolean;
  onFocus: () => void;
  onBlur: () => void;
  remeasure: () => void;
};

/**
 * Shared idle / overlay / docked layout for the chat and comment composers.
 * Widths are cached by ResizeObserver; keystrokes only run a canvas measureText.
 */
export function useFieldComposerLayout({
  stageRef, textareaRef, actionsRef, text, enabled = true, maxTextareaHeight = 112,
}: FieldComposerLayoutOptions): FieldComposerLayout {
  const [focused, setFocused] = useState(false);
  const [layoutState, setLayoutState] = useState<ComposerLayoutState>('idle');
  const [metricsVersion, setMetricsVersion] = useState(0);
  const metrics = useRef<ComposerMetrics | null>(null);

  const measure = useCallback((force: boolean) => {
    const stage = stageRef.current, textarea = textareaRef.current;
    if (!stage || !textarea) return;
    const previous = metrics.current;
    const actions = actionsRef.current;
    // ResizeObserver also fires for height-only changes while docking; skip those cheaply.
    if (!force && previous && previous.stageWidth === stage.clientWidth && previous.actionsWidth === (actions?.offsetWidth ?? 0)) return;
    const next = readMetrics(stage, textarea, actions);
    // A hidden composer reports zero widths; keep the CSS fallback until it is shown again.
    if (next.actionsWidth > 0) stage.style.setProperty('--composer-actions-w', `${next.actionsWidth}px`);
    metrics.current = next;
    if (!previous || previous.containerInnerWidth !== next.containerInnerWidth || previous.actionsWidth !== next.actionsWidth ||
      previous.font !== next.font || previous.letterSpacing !== next.letterSpacing) {
      setMetricsVersion(version => version + 1);
    }
  }, [stageRef, textareaRef, actionsRef]);

  const remeasure = useCallback(() => measure(true), [measure]);

  useLayoutEffect(() => {
    const stage = stageRef.current, textarea = textareaRef.current;
    if (!enabled || !stage || !textarea) return;
    if (document.activeElement === textarea) setFocused(true);
    measure(true);
    let cancelled = false;
    // Web fonts change glyph widths without resizing anything.
    void document.fonts?.ready.then(() => {
      if (cancelled) return;
      measure(true);
      setMetricsVersion(version => version + 1);
    }).catch(() => {});
    if (typeof ResizeObserver === 'undefined') return () => { cancelled = true; };
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(stage);
    const actions = actionsRef.current;
    if (actions) observer.observe(actions);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [enabled, measure, stageRef, textareaRef, actionsRef]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const isFocused = enabled && focused && Boolean(textarea) && document.activeElement === textarea;
    if (!isFocused) { setLayoutState('idle'); return; }
    const current = metrics.current;
    const firstLineWidth = current ? measureFirstLine(text, current) : 0;
    setLayoutState(previous => evaluateComposerDockState({
      focused: true,
      text,
      currentlyDocked: previous === 'docked',
      firstLineWidth,
      containerInnerWidth: current?.containerInnerWidth ?? 0,
      actionsWidth: current?.actionsWidth ?? 0,
      clearancePx: COMPOSER_CLEARANCE_PX,
      hysteresisPx: COMPOSER_HYSTERESIS_PX,
    }));
  }, [enabled, focused, text, metricsVersion, textareaRef]);

  useLayoutEffect(() => {
    void metricsVersion;
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (!enabled || layoutState !== 'docked' || !text) {
      if (textarea.style.height) textarea.style.height = '';
      return;
    }
    const ceiling = Math.max(COMPOSER_SINGLE_LINE_PX, maxTextareaHeight);
    textarea.style.height = `${COMPOSER_SINGLE_LINE_PX}px`;
    const next = Math.min(ceiling, Math.max(COMPOSER_SINGLE_LINE_PX, textarea.scrollHeight));
    textarea.style.height = `${next}px`;
  }, [enabled, layoutState, text, maxTextareaHeight, metricsVersion, textareaRef]);

  const onFocus = useCallback(() => {
    setFocused(true);
    measure(true);
  }, [measure]);
  const onBlur = useCallback(() => setFocused(false), []);

  return { layoutState, focused, docked: layoutState === 'docked', onFocus, onBlur, remeasure };
}

/** A ref or a getter, so a section can target whichever of its composers currently has focus. */
export type ComposerElementSource<T extends Element> = RefObject<T | null> | (() => T | null | undefined);

function resolveElement<T extends Element>(source: ComposerElementSource<T> | undefined): T | null {
  if (!source) return null;
  return typeof source === 'function' ? source() ?? null : source.current;
}

export type ReverseSwipeDismissOptions = {
  containerRef: RefObject<HTMLElement | null>;
  composerRef?: ComposerElementSource<Element>;
  inputRef: ComposerElementSource<HTMLElement>;
  enabled?: boolean;
  onDismiss?: () => void;
  /** Called when the touch/pointer gesture that triggered `onDismiss` finishes or cancels. */
  onDismissEnd?: () => void;
};

type SwipeGesture = {
  kind: 'touch' | 'pointer';
  id: number;
  x: number;
  y: number;
  startedOnComposer: boolean;
  insidePopup: boolean;
  textareaCanScrollUp: boolean;
  done: boolean;
};

/**
 * Blurs the focused composer on a deliberate downward swipe over the list or composer.
 * Listeners are passive and never cancel scrolling; upward pulls are ignored entirely.
 */
export function useReverseSwipeDismissKeyboard({
  containerRef, composerRef, inputRef, enabled = true, onDismiss, onDismissEnd,
}: ReverseSwipeDismissOptions) {
  const latest = useRef({ composerRef, inputRef, onDismiss, onDismissEnd });
  latest.current = { composerRef, inputRef, onDismiss, onDismissEnd };

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return;
    const doc = container.ownerDocument;
    const controller = new AbortController();
    const options: AddEventListenerOptions = { capture: true, passive: true, signal: controller.signal };
    let gesture: SwipeGesture | undefined;

    function focusedInput() {
      const input = resolveElement(latest.current.inputRef);
      return input && doc.activeElement === input ? input : null;
    }
    function finishGesture() {
      const finished = gesture;
      gesture = undefined;
      if (finished?.done) latest.current.onDismissEnd?.();
    }
    function begin(kind: SwipeGesture['kind'], id: number, target: EventTarget | null, x: number, y: number) {
      finishGesture();
      const input = focusedInput();
      if (!input) return;
      const element = target instanceof Element ? target : null;
      const composer = resolveElement(latest.current.composerRef);
      gesture = {
        kind, id, x, y, done: false,
        startedOnComposer: Boolean(element && composer?.contains(element)),
        insidePopup: Boolean(element?.closest('[data-composer-popup]')),
        // A scrolled multiline draft consumes the downward drag itself.
        textareaCanScrollUp: element === input && input instanceof HTMLTextAreaElement && input.scrollTop > 1,
      };
    }
    function track(kind: SwipeGesture['kind'], id: number, x: number, y: number) {
      const active = gesture;
      if (!active || active.done || active.kind !== kind || active.id !== id) return;
      const input = focusedInput();
      if (!input) { gesture = undefined; return; }
      if (!shouldReverseSwipeDismissKeyboard({
        focused: true,
        dx: x - active.x,
        dy: y - active.y,
        startedOnComposer: active.startedOnComposer,
        insidePopup: active.insidePopup,
        textareaCanScrollUp: active.textareaCanScrollUp,
      })) return;
      active.done = true;
      input.blur();
      latest.current.onDismiss?.();
    }
    function end(kind: SwipeGesture['kind'], id: number) {
      if (gesture?.kind === kind && gesture.id === id) finishGesture();
    }

    container.addEventListener('touchstart', event => {
      if (event.touches.length !== 1) { finishGesture(); return; }
      const finger = event.touches[0];
      begin('touch', finger.identifier, event.target, finger.clientX, finger.clientY);
    }, options);
    container.addEventListener('touchmove', event => {
      if (event.touches.length !== 1) { finishGesture(); return; }
      const finger = event.touches[0];
      track('touch', finger.identifier, finger.clientX, finger.clientY);
    }, options);
    container.addEventListener('touchend', event => {
      const finger = event.changedTouches[0];
      if (finger) end('touch', finger.identifier);
    }, options);
    container.addEventListener('touchcancel', finishGesture, options);
    container.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch' || !event.isPrimary || event.button !== 0) return;
      // Desktop text selection inside the draft stays untouched.
      if (event.pointerType === 'mouse' && event.target instanceof Element && event.target.closest('textarea')) return;
      begin('pointer', event.pointerId, event.target, event.clientX, event.clientY);
    }, options);
    doc.addEventListener('pointermove', event => {
      if (gesture?.kind === 'pointer') track('pointer', event.pointerId, event.clientX, event.clientY);
    }, options);
    doc.addEventListener('pointerup', event => end('pointer', event.pointerId), options);
    doc.addEventListener('pointercancel', event => end('pointer', event.pointerId), options);
    return () => { finishGesture(); controller.abort(); };
  }, [containerRef, enabled]);
}
