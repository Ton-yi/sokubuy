import type { SupportedLocale } from './index.ts';
import { getFieldTranslator } from './field.ts';
import { getFieldDeepTranslator } from './field-deep.ts';
import { fieldDeepActionLabels } from './field-deep-helpers.ts';
import type { FieldSwipePreferences } from '../lib/field-preferences.ts';
import type { FieldDayMenuSummary } from '../lib/field-menu-progress.ts';
import type { PresenceMarkerSize, PresenceOutlineTone } from '../lib/field-teammate-presence.ts';
import type { TaskImageCategory } from '../lib/field-task-images.ts';

export function fieldDeepEffectiveSwipeLabel(
  swipe: FieldSwipePreferences,
  deferralEnabled: boolean,
  locale: SupportedLocale,
): string {
  const t = getFieldDeepTranslator(locale);
  if (swipe.mode === 'defer') return deferralEnabled ? t('setSwipeModeDefer') : t('setSwipeModeNone');
  if (swipe.mode === 'none' || !swipe.actions.length) return t('setSwipeModeNone');
  const actions = fieldDeepActionLabels(locale);
  const tf = getFieldTranslator(locale);
  return swipe.actions.slice(0, 2).map(a => actions[a] ?? tf('summarySwipeQuick')).join(' / ');
}

export function fieldDeepFormalDayLabel(
  day: string | null | undefined,
  dayNumber: number | null | undefined,
  locale: SupportedLocale,
): string {
  const t = getFieldDeepTranslator(locale);
  if (!day) return t('formalUndatedDay');
  return dayNumber ? t('roomMgrDaySpaced', { index: dayNumber, day }) : day;
}

export function fieldDeepPresenceSizeLabels(locale: SupportedLocale): Record<PresenceMarkerSize, string> {
  const tf = getFieldTranslator(locale);
  return {
    compact: tf('summaryPresenceSizeCompact'),
    standard: tf('summaryPresenceSizeStandard'),
  };
}

export function fieldDeepPresenceOutlineLabels(locale: SupportedLocale): Record<PresenceOutlineTone, string> {
  const tf = getFieldTranslator(locale);
  return {
    none: tf('summaryPresenceOutlineNone'),
    ink: tf('summaryPresenceOutlineInk'),
    slate: tf('summaryPresenceOutlineSlate'),
    sage: tf('summaryPresenceOutlineSage'),
    moss: tf('summaryPresenceOutlineMoss'),
    sand: tf('summaryPresenceOutlineSand'),
    clay: tf('summaryPresenceOutlineClay'),
    plum: tf('summaryPresenceOutlinePlum'),
  };
}

export function fieldDeepFormatDayProgressText(summary: FieldDayMenuSummary, locale: SupportedLocale): string {
  if (locale === 'zh-CN') return summary.progressText;
  const tf = getFieldTranslator(locale);
  if (!summary.totalBooths) return tf('progressMapEmpty');
  return summary.remainingBooths
    ? tf('progressMapRemaining', { remaining: summary.remainingBooths, total: summary.totalBooths })
    : tf('progressMapDone', { total: summary.totalBooths });
}

export function fieldDeepTaskImageCategoryLabel(
  category: TaskImageCategory,
  locale: SupportedLocale,
): string {
  const t = getFieldDeepTranslator(locale);
  switch (category) {
    case 'catalog': return t('photoCatCatalog');
    case 'product': return t('photoCatProduct');
    case 'field': return t('photoCatField');
    case 'note': return t('photoCatNote');
    case 'booth': return t('photoCatBooth');
  }
}

export function fieldDeepTranslateAudienceLabel(raw: string, locale: SupportedLocale): string {
  if (locale === 'zh-CN') return raw;
  const t = getFieldDeepTranslator(locale);
  if (raw === '自己') return t('deferralRecipientSelf');
  if (raw === '全体成员' || raw === '全员') return t('deferralRecipientAll');
  return raw;
}
