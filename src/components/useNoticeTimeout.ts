import { useEffect, useRef } from 'react';

export const NOTICE_DURATION_MS = 3_000;

// A new notice starts its own timer, even when the previous notice has the same text.
export function useNoticeTimeout(identity: unknown, dismiss: () => void) {
  const currentDismiss = useRef(dismiss);
  currentDismiss.current = dismiss;
  useEffect(() => {
    if (identity == null) return;
    const timer = window.setTimeout(() => currentDismiss.current(), NOTICE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [identity]);
}
