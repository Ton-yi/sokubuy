import { useEffect, useRef } from 'react';

/** Drawer-level Ctrl+V routing contract: a tab registers its image handler, `null` unregisters. */
export type PasteHandlerRegistrar = (handler: ((files: File[]) => void) | null) => void;

/**
 * Registers one stable handler that always forwards to the latest `handler`, so re-renders do not
 * churn the registration. Re-registers only when `register` itself changes; unregisters on unmount.
 */
export function useRegisteredPasteHandler(register: PasteHandlerRegistrar | undefined, handler: (files: File[]) => void): void {
  const latest = useRef(handler);
  useEffect(() => { latest.current = handler; });
  useEffect(() => {
    if (!register) return;
    register(files => latest.current(files));
    return () => register(null);
  }, [register]);
}
