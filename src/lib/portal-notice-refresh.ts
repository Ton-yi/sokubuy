import { mediaUrlExpiresAt } from './media-storage.ts';

export function startNoticeRefresh(sign: (signal: AbortSignal) => Promise<Map<string, string>>,
  publish: (urls: Map<string, string>) => void) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>, busy = false, stopped = false;
  let failures = 0, imageAttempts = 0;
  function schedule(delay: number, regular = false) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (regular) imageAttempts = 0;
      void refresh();
    }, delay);
  }
  async function refresh() {
    if (busy || stopped) return;
    busy = true;
    try {
      const urls = await sign(controller.signal);
      if (stopped) return;
      publish(urls);
      failures = 0;
      const expiry = Math.min(...Array.from(urls.values(), url => mediaUrlExpiresAt(url) ?? Infinity));
      schedule(Math.max(15_000, Math.min(240_000, (expiry - Date.now()) * 0.8)), true);
    } catch (error) {
      if (stopped) return;
      const failure = error as { status?: number; statusCode?: string };
      if ([401, 403].includes(Number(failure?.status ?? failure?.statusCode))) {
        stopped = true;
        publish(new Map());
      } else {
        schedule(Math.min(60_000, 2_000 * 2 ** Math.min(failures++, 5)));
      }
    } finally { busy = false; }
  }
  void refresh();
  return {
    imageFailed() {
      if (busy || stopped || failures || imageAttempts >= 2) return;
      imageAttempts++;
      clearTimeout(timer);
      void refresh();
    },
    stop() { stopped = true; clearTimeout(timer); controller.abort(); }
  };
}
