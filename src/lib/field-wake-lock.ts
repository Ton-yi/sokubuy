import { useEffect } from 'react';

type WakeLockSentinelLike = {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener?(type: 'release', listener: () => void, options?: AddEventListenerOptions): void;
  removeEventListener?(type: 'release', listener: () => void): void;
};

type WakeLockNavigatorLike = {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
};

export function isScreenWakeLockSupported(
  nav: WakeLockNavigatorLike | undefined = typeof navigator !== 'undefined' ? (navigator as unknown as WakeLockNavigatorLike) : undefined,
): boolean {
  return Boolean(nav && nav.wakeLock && typeof nav.wakeLock.request === 'function');
}

export type FieldScreenWakeLockController = {
  setEnabled(next: boolean): Promise<void>;
  isActive(): boolean;
  dispose(): void;
};

/**
 * Manages the Screen Wake Lock API lifecycle safely:
 * - Acquires a screen wake lock only when enabled AND the page is visible.
 * - Immediately releases when the page becomes hidden (pocket/background) or disabled.
 * - Re-acquires automatically when returning to visible while still enabled.
 * - Handles in-flight request cancellation and Low Power Mode rejections silently.
 */
export function createFieldScreenWakeLockController(options?: {
  navigator?: WakeLockNavigatorLike;
  document?: Document;
}): FieldScreenWakeLockController {
  const nav = options?.navigator ?? (typeof navigator !== 'undefined' ? (navigator as unknown as WakeLockNavigatorLike) : undefined);
  const doc = options?.document ?? (typeof document !== 'undefined' ? document : undefined);

  let enabled = false;
  let disposed = false;
  let requesting = false;
  let generation = 0;
  let sentinel: WakeLockSentinelLike | null = null;

  function isVisible(): boolean {
    if (!doc) return true;
    return doc.visibilityState !== 'hidden';
  }

  async function releaseCurrent(): Promise<void> {
    generation++;
    const current = sentinel;
    sentinel = null;
    if (!current) return;
    try {
      if (!current.released) await current.release();
    } catch { /* Browser may already have released the sentinel. */ }
  }

  async function acquireIfNeeded(): Promise<void> {
    if (disposed || !enabled || !isVisible() || requesting || sentinel || !isScreenWakeLockSupported(nav)) {
      return;
    }
    const token = ++generation;
    requesting = true;
    try {
      const acquired = await nav!.wakeLock!.request('screen');
      if (disposed || !enabled || !isVisible() || token !== generation) {
        try {
          await acquired.release();
        } catch { /* ignore */ }
        return;
      }
      sentinel = acquired;
      acquired.addEventListener?.('release', () => {
        if (sentinel === acquired) sentinel = null;
      }, { once: true });
    } catch {
      // Low Power Mode, policy denial, or unsupported tab state: fail softly.
    } finally {
      requesting = false;
    }
  }

  function onVisibilityChange() {
    if (disposed) return;
    if (isVisible()) {
      if (enabled) void acquireIfNeeded();
    } else {
      void releaseCurrent();
    }
  }

  doc?.addEventListener('visibilitychange', onVisibilityChange);

  return {
    async setEnabled(next: boolean) {
      if (disposed) return;
      enabled = next;
      if (enabled) {
        await acquireIfNeeded();
      } else {
        await releaseCurrent();
      }
    },
    isActive() {
      return Boolean(sentinel && !sentinel.released);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      enabled = false;
      doc?.removeEventListener('visibilitychange', onVisibilityChange);
      void releaseCurrent();
    },
  };
}

export function useFieldScreenWakeLock(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !isScreenWakeLockSupported()) return;
    const controller = createFieldScreenWakeLockController();
    void controller.setEnabled(true);
    return () => {
      controller.dispose();
    };
  }, [enabled]);
}
