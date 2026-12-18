import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { markFirstRunHintSeen, shouldShowFirstRunHint, VIEWER_HINT_DURATION_MS } from '../../lib/image-viewer-chrome.ts';

type Phase = 'waiting' | 'shown' | 'leaving' | 'done';

const HINT_DELAY_MS = 400;
/** Shorter displays (a quick close, an instant tap) do not count as seen. */
const HINT_MIN_SEEN_MS = 1500;
const HINT_LEAVE_MS = 300;
const DISMISS_EVENTS = ['pointerdown', 'wheel', 'keydown'] as const;

function hintStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/** First-run hint lifecycle: once per device, fades in after open, leaves on timeout or first interaction. */
export function useViewerFirstRunHint(targetRef: RefObject<HTMLElement | null>, enabled: boolean) {
  const [phase, setPhase] = useState<Phase>('waiting');
  const phaseRef = useRef<Phase>('waiting');
  const shownAt = useRef(0);

  const go = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);
  const recordIfSeen = useCallback(() => {
    if (phaseRef.current === 'shown' && Date.now() - shownAt.current >= HINT_MIN_SEEN_MS) markFirstRunHintSeen(hintStorage());
  }, []);
  const dismiss = useCallback(() => {
    if (phaseRef.current === 'waiting') go('done');
    else if (phaseRef.current === 'shown') {
      recordIfSeen();
      go('leaving');
    }
  }, [go, recordIfSeen]);

  useEffect(() => {
    if (!enabled || phaseRef.current !== 'waiting') return;
    if (!shouldShowFirstRunHint(hintStorage())) { go('done'); return; }
    const timer = setTimeout(() => {
      if (phaseRef.current !== 'waiting') return;
      shownAt.current = Date.now();
      go('shown');
    }, HINT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [enabled, go]);

  useEffect(() => {
    if (phase !== 'shown' && phase !== 'leaving') return;
    const timer = phase === 'shown' ? setTimeout(dismiss, VIEWER_HINT_DURATION_MS) : setTimeout(() => go('done'), HINT_LEAVE_MS);
    return () => clearTimeout(timer);
  }, [phase, dismiss, go]);

  useEffect(() => {
    const target = targetRef.current;
    if (!target || (phase !== 'waiting' && phase !== 'shown')) return;
    const options = { capture: true, passive: true };
    for (const type of DISMISS_EVENTS) target.addEventListener(type, dismiss, options);
    return () => { for (const type of DISMISS_EVENTS) target.removeEventListener(type, dismiss, options); };
  }, [phase, dismiss, targetRef]);

  // Closing the viewer while the hint is up counts only after a real look.
  useEffect(() => recordIfSeen, [recordIfSeen]);

  return { visible: phase === 'shown' || phase === 'leaving', leaving: phase === 'leaving' };
}
