import { useLayoutEffect, useState, type RefObject } from 'react';
import { computeComposerKeyboardOffset } from './chat-composer-state.ts';

function isEditableInside(active: Element | null, container: HTMLElement | null): boolean {
  if (!(active instanceof HTMLElement)) return false;
  if (container && !container.contains(active)) return false;
  if (active.isContentEditable) return true;
  if (active instanceof HTMLTextAreaElement) return !active.readOnly && !active.disabled;
  return active instanceof HTMLInputElement && !active.readOnly && !active.disabled
    && !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(active.type);
}

export type ChatComposerViewportState = {
  keyboardOffset: number;
  keyboardVisible: boolean;
};

/**
 * Tracks mobile virtual keyboard height via `window.visualViewport` with strictly
 * non-negative clamping (preventing iOS rubber-band negative jitter) and writes
 * `--chat-composer-keyboard-offset` onto `targetRef` when provided.
 */
export function useChatComposerViewport({
  enabled,
  containerRef,
  targetRef,
}: {
  enabled: boolean;
  containerRef?: RefObject<HTMLElement | null>;
  targetRef?: RefObject<HTMLElement | null>;
}): ChatComposerViewportState {
  const [state, setState] = useState<ChatComposerViewportState>({ keyboardOffset: 0, keyboardVisible: false });

  useLayoutEffect(() => {
    const target = targetRef?.current ?? containerRef?.current ?? null;
    if (!enabled || typeof window === 'undefined') {
      target?.style.removeProperty('--chat-composer-keyboard-offset');
      setState(prev => (prev.keyboardOffset === 0 && !prev.keyboardVisible ? prev : { keyboardOffset: 0, keyboardVisible: false }));
      return;
    }

    const viewport = window.visualViewport;
    let frame: number | undefined;
    let lastOffset = -1;

    const update = () => {
      frame = undefined;
      const layoutHeight = Math.max(document.documentElement.clientHeight, window.innerHeight);
      const viewportHeight = viewport?.height ?? layoutHeight;
      const offsetTop = viewport?.offsetTop ?? 0;
      const scale = viewport?.scale ?? 1;
      const editing = isEditableInside(document.activeElement, containerRef?.current ?? null);
      const keyboardOffset = computeComposerKeyboardOffset({
        layoutHeight,
        viewportHeight,
        offsetTop,
        scale,
        editing,
      });
      const keyboardVisible = keyboardOffset > 0;
      const node = targetRef?.current ?? containerRef?.current ?? null;
      if (node && lastOffset !== keyboardOffset) {
        lastOffset = keyboardOffset;
        node.style.setProperty('--chat-composer-keyboard-offset', `${keyboardOffset}px`);
      }
      setState(prev => (
        prev.keyboardOffset === keyboardOffset && prev.keyboardVisible === keyboardVisible
          ? prev
          : { keyboardOffset, keyboardVisible }
      ));
    };

    const schedule = () => {
      frame ??= window.requestAnimationFrame(update);
    };

    update();
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);

    return () => {
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      const node = targetRef?.current ?? containerRef?.current ?? null;
      node?.style.removeProperty('--chat-composer-keyboard-offset');
    };
  }, [enabled, containerRef, targetRef]);

  return state;
}
