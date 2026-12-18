import type { UxLabMessageKey } from './i18n.ts';

type Translate = (key: UxLabMessageKey, params?: Record<string, string | number>) => string;

/** "12 秒前" / "3 分钟前" for a presence report age in seconds. */
export function formatPresenceAge(seconds: number, t: Translate): string {
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return whole < 60
    ? t('presence.ago.seconds', { n: whole })
    : t('presence.ago.minutes', { n: Math.floor(whole / 60) });
}
