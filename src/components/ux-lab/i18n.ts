import { createScopedTranslator, useLocale, type SupportedLocale } from '../../i18n/index.ts';
import { UX_LAB_MESSAGES_ZH, type UxLabMessageKey } from './i18n-zh.ts';
import { UX_LAB_MESSAGES_JA } from './i18n-ja.ts';
import { UX_LAB_MESSAGES_EN } from './i18n-en.ts';

export { UX_LAB_MESSAGES_ZH, UX_LAB_MESSAGES_JA, UX_LAB_MESSAGES_EN, type UxLabMessageKey };

export const getUxLabTranslator = createScopedTranslator(UX_LAB_MESSAGES_ZH, {
  ja: UX_LAB_MESSAGES_JA,
  en: UX_LAB_MESSAGES_EN,
});

export function useUxLabI18n() {
  const { locale, setLocale } = useLocale();
  const t = getUxLabTranslator(locale);
  return { locale, setLocale, t };
}

export function statusMessageKey(status: string): UxLabMessageKey {
  switch (status) {
    case 'active': return 'status.active';
    case 'prepared': return 'status.prepared';
    case 'settling': return 'status.settling';
    case 'closed': return 'status.closed';
    case 'archived': return 'status.archived';
    case 'draft': return 'status.draft';
    default: return 'status.closed';
  }
}

export function roleMessageKey(role: string): UxLabMessageKey {
  switch (role) {
    case 'owner': return 'role.owner';
    case 'manager': return 'role.manager';
    case 'member': return 'role.member';
    case 'guest': return 'role.guest';
    default: return 'role.member';
  }
}

export function formatLocalizedDateRange(
  startDate: string,
  endDate: string,
  days: number,
  locale: SupportedLocale,
): string {
  const fmtStart = startDate.replaceAll('-', '/');
  if (days <= 1 || startDate === endDate) return fmtStart;
  const endMd = endDate.slice(5).replace('-', '/');
  return locale === 'ja'
    ? `${fmtStart}–${endMd}（${days}日間）`
    : locale === 'en'
      ? `${fmtStart}–${endMd} · ${days} days`
      : `${fmtStart}–${endMd} · ${days} 天`;
}
