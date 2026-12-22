import { createScopedTranslator, useLocale, type SupportedLocale } from './index.ts';
import type { FieldDeferralKind } from '../lib/field-deferrals.ts';
import type { FieldMapProgressSummary, FieldRouteProgressSummary } from '../lib/field-menu-progress.ts';
import type { FieldTab, FieldTaskDensity } from '../lib/field-preferences.ts';
import type { FieldMapSheetDragMode } from '../lib/field-map-preferences.ts';
import type { FieldSettingsSubpage } from '../lib/field-settings-presets.ts';
import type { PurchaseFilter } from '../lib/field-task-search.ts';
import type { FieldTodoPrioritySort } from '../lib/field-todo-sort.ts';
import { fieldCoreZh } from './field-core-zh.ts';
import { fieldCoreJa } from './field-core-ja.ts';
import { fieldCoreEn } from './field-core-en.ts';
import { fieldPanelsZh } from './field-panels-zh.ts';
import { fieldPanelsJa } from './field-panels-ja.ts';
import { fieldPanelsEn } from './field-panels-en.ts';
import { fieldSettingsZh } from './field-settings-zh.ts';
import { fieldSettingsJa } from './field-settings-ja.ts';
import { fieldSettingsEn } from './field-settings-en.ts';

export {
  formatFieldDeferralSummary,
  formatFieldDetailSectionsSummary,
  formatFieldMapDisplaySummary,
  formatFieldMarkCommandsSummary,
  formatFieldNavDeviceSummary,
  formatFieldRouteArrowSummary,
  formatFieldTaskCardSummary,
  formatFieldTeammatePresenceSummary,
} from './field-settings-format.ts';

export const fieldZh = {
  ...fieldCoreZh,
  ...fieldPanelsZh,
  ...fieldSettingsZh,
} as const;

export type FieldMessages = typeof fieldZh;
export type FieldMessageKey = keyof FieldMessages;

export const fieldJa: Record<FieldMessageKey, string> = {
  ...fieldCoreJa,
  ...fieldPanelsJa,
  ...fieldSettingsJa,
};

export const fieldEn: Record<FieldMessageKey, string> = {
  ...fieldCoreEn,
  ...fieldPanelsEn,
  ...fieldSettingsEn,
};

const translateField = createScopedTranslator(fieldZh, { ja: fieldJa, en: fieldEn });

export function getFieldTranslator(locale: SupportedLocale) {
  return translateField(locale);
}

export function useFieldMessages() {
  const { locale, setLocale } = useLocale();
  const t = translateField(locale);
  return { locale, setLocale, t };
}

const tokyoDateByLocale: Record<SupportedLocale, Intl.DateTimeFormat> = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', weekday: 'short' }),
  ja: new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', weekday: 'short' }),
  en: new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', weekday: 'short' }),
};

export function fieldFormatTokyoDate(date: Date, locale: SupportedLocale): string {
  return tokyoDateByLocale[locale].format(date);
}

export function fieldTabLabels(locale: SupportedLocale): Record<FieldTab, string> {
  const t = translateField(locale);
  return {
    map: t('navMap'),
    tasks: t('navTasks'),
    differences: t('navDifferences'),
    chat: t('navChat'),
  };
}

export function fieldStatusChipLabels(locale: SupportedLocale): Record<PurchaseFilter, string> {
  const t = translateField(locale);
  return {
    all: t('filterStatusAll'),
    pending: t('filterStatusPending'),
    purchased: t('filterStatusPurchased'),
    partial: t('filterStatusPartial'),
    unavailable: t('filterStatusUnavailable'),
    cancelled: t('filterStatusCancelled'),
  };
}

export function fieldDeferralKindLabels(locale: SupportedLocale): Record<FieldDeferralKind, string> {
  const t = translateField(locale);
  return {
    general: t('deferralKindGeneral'),
    signing: t('deferralKindSigning'),
  };
}

export function fieldPrioritySortCopy(locale: SupportedLocale): Record<FieldTodoPrioritySort, { value: string; sub?: string; aria: string }> {
  const t = translateField(locale);
  return {
    off: { value: t('filterPriorityOff'), aria: t('filterPriorityOffAria') },
    desc: { value: t('filterPriorityDesc'), sub: t('filterPriorityDescSub'), aria: t('filterPriorityDescAria') },
    asc: { value: t('filterPriorityAsc'), sub: t('filterPriorityAscSub'), aria: t('filterPriorityAscAria') },
  };
}

export function fieldFormatEventDayLabel(day: string | null | undefined, eventDays: readonly string[] | undefined, locale: SupportedLocale): string {
  const t = translateField(locale);
  if (!day) return t('dayUndated');
  const index = eventDays?.indexOf(day) ?? -1;
  return index < 0 ? day : t('dayNumbered', { index: index + 1, date: day });
}

export function fieldFormatDayShort(index: number, locale: SupportedLocale): string {
  return translateField(locale)('dayShort', { index: index + 1 });
}

export function fieldFormatPresenceAge(seconds: number, locale: SupportedLocale): string {
  const t = translateField(locale);
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  if (whole < 5) return t('presenceJustNow');
  if (whole < 60) return t('presenceSecondsAgo', { count: whole });
  if (whole < 3600) return t('presenceMinutesAgo', { count: Math.floor(whole / 60) });
  return t('presenceHoursAgo', { count: Math.floor(whole / 3600) });
}

export function fieldFormatMapProgressText(summary: FieldMapProgressSummary, locale: SupportedLocale): string {
  if (locale === 'zh-CN') return summary.progressText;
  const t = translateField(locale);
  if (!summary.totalBooths) {
    return summary.mapBoothScale && summary.mapBoothScale > 0
      ? t('progressMapScale', { scale: summary.mapBoothScale })
      : t('progressMapEmpty');
  }
  return summary.remainingBooths
    ? t('progressMapRemaining', { remaining: summary.remainingBooths, total: summary.totalBooths })
    : t('progressMapDone', { total: summary.totalBooths });
}

export function fieldFormatRouteProgressText(summary: FieldRouteProgressSummary, locale: SupportedLocale): string {
  if (locale === 'zh-CN') return summary.progressText;
  const t = translateField(locale);
  if (!summary.totalStops) return t('progressRouteEmpty');
  return summary.remainingStops
    ? t('progressRouteRemaining', { remaining: summary.remainingStops, total: summary.totalStops })
    : t('progressRouteDone', { total: summary.totalStops });
}

const SUBPAGE_TITLE_KEYS: Record<FieldSettingsSubpage, FieldMessageKey> = {
  'nav-device': 'settingsSubpageNavDevice',
  'task-card': 'settingsSubpageTaskCard',
  'detail-order': 'settingsSubpageDetailOrder',
  deferral: 'settingsSubpageDeferral',
  'map-display': 'settingsSubpageMapDisplay',
  'map-highlights': 'settingsSubpageMapHighlights',
  'teammate-presence': 'settingsSubpageTeammatePresence',
  'route-style': 'settingsSubpageRouteStyle',
  'mark-commands': 'settingsSubpageMarkCommands',
};

export function fieldSettingsSubpageTitle(subpage: FieldSettingsSubpage, locale: SupportedLocale): string {
  return translateField(locale)(SUBPAGE_TITLE_KEYS[subpage]);
}

export function fieldSheetDragModeLabels(locale: SupportedLocale): Record<FieldMapSheetDragMode, string> {
  const t = translateField(locale);
  return { snap: t('settingsSheetDragSnap'), free: t('settingsSheetDragFree') };
}

export function fieldSheetDragModeHints(locale: SupportedLocale): Record<FieldMapSheetDragMode, string> {
  const t = translateField(locale);
  return { snap: t('settingsSheetDragSnapHint'), free: t('settingsSheetDragFreeHint') };
}

export function fieldTaskDensityLabels(locale: SupportedLocale): Record<FieldTaskDensity, string> {
  const t = translateField(locale);
  return {
    standard: t('settingsDensityStandard'),
    medium: t('settingsDensityMedium'),
    compact: t('settingsDensityCompact'),
    minimal: t('settingsDensityMinimal'),
  };
}

export function fieldPurchaseSyncIntervalLabels(locale: SupportedLocale): Record<string, string> {
  const t = translateField(locale);
  return {
    '15': t('settingsSyncSec15'),
    '30': t('settingsSyncSec30'),
    '60': t('settingsSyncSec60'),
    '120': t('settingsSyncSec120'),
    '300': t('settingsSyncSec300'),
  };
}
