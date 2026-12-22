import type { MessageParams, SupportedLocale } from './index.ts';
import type { FieldSettingsMessages } from './field-settings-zh.ts';
import {
  FIELD_DETAIL_SECTION_LABELS,
  type FieldDetailSection,
  type FieldPreferencesValue,
  type FieldTaskPreferences,
} from '../lib/field-preferences.ts';
import type { FieldMapPreferences, FieldTeammatePresencePreferences } from '../lib/field-map-preferences.ts';
import type { PresenceOutlineTone } from '../lib/field-teammate-presence.ts';
import {
  DEFAULT_FIELD_ROUTE_COLLINEAR_CURVE_AMOUNT,
  DEFAULT_FIELD_ROUTE_COLLINEAR_CURVE_DIRECTION,
  DEFAULT_FIELD_ROUTE_CURRENT_SEGMENT_OPACITY,
  defaultFieldRouteArrowStyle,
  fieldRouteCollinearCurveSetting,
  fieldRouteCurrentSegmentSetting,
  type FieldRouteArrowStyle,
} from '../lib/field-route-arrow-style.ts';
import {
  summarizeDeferral,
  summarizeDetailSections,
  summarizeMapDisplay,
  summarizeMarkCommands,
  summarizeNavDevice,
  summarizeRouteArrowStyle,
  summarizeTaskCard,
  summarizeTeammatePresence,
} from '../lib/field-settings-presets.ts';

type SettingsT = (key: keyof FieldSettingsMessages, params?: MessageParams) => string;

const OUTLINE_KEYS: Record<PresenceOutlineTone, keyof FieldSettingsMessages> = {
  none: 'summaryPresenceOutlineNone',
  ink: 'summaryPresenceOutlineInk',
  slate: 'summaryPresenceOutlineSlate',
  sage: 'summaryPresenceOutlineSage',
  moss: 'summaryPresenceOutlineMoss',
  sand: 'summaryPresenceOutlineSand',
  clay: 'summaryPresenceOutlineClay',
  plum: 'summaryPresenceOutlinePlum',
};

const CONTROL_KEYS = {
  both: 'summaryControlBoth',
  checkbox: 'summaryControlCheckbox',
  image: 'summaryControlImage',
  none: 'summaryControlNone',
} as const;

const PREFIX_KEYS = {
  template: 'summaryPrefixTemplate',
  show: 'summaryPrefixShow',
  hide: 'summaryPrefixHide',
} as const;

const ARROW_HEAD_KEYS = {
  standard: 'summaryRouteHeadStandard',
  wide: 'summaryRouteHeadWide',
  none: 'summaryRouteHeadNone',
} as const;

const COLLINEAR_DIR_KEYS = {
  auto: 'summaryRouteDirAuto',
  'up-left': 'summaryRouteDirUpLeft',
  'down-right': 'summaryRouteDirDownRight',
} as const;

export function formatFieldNavDeviceSummary(preferences: FieldPreferencesValue, locale: SupportedLocale, t: SettingsT): string {
  if (locale === 'zh-CN') return summarizeNavDevice(preferences);
  const visible = preferences.nav.filter(row => row.visible).length;
  return t('summaryNavDevice', { visible, rotate: preferences.rotate ? t('summaryOn') : t('summaryOff') });
}

export function formatFieldTaskCardSummary(task: FieldTaskPreferences, deferralEnabled: boolean, locale: SupportedLocale, t: SettingsT): string {
  if (locale === 'zh-CN') return summarizeTaskCard(task, deferralEnabled);
  const swipe = task.swipe.left;
  const swipeLabel = swipe.mode === 'defer'
    ? (deferralEnabled ? t('summarySwipeDefer') : t('summarySwipeNone'))
    : swipe.mode === 'none' || !swipe.actions.length
      ? t('summarySwipeNone')
      : t('summarySwipeQuick');
  return `${t(CONTROL_KEYS[task.controls])} · ${t('summarySwipeLeft')}${swipeLabel}`;
}

export function formatFieldDetailSectionsSummary(preferences: FieldPreferencesValue, locale: SupportedLocale, t: SettingsT): string {
  if (locale === 'zh-CN') return summarizeDetailSections(preferences);
  const total = preferences.detailOrder.length;
  const hidden = preferences.hiddenDetailSections.filter(section =>
    (Object.keys(FIELD_DETAIL_SECTION_LABELS) as FieldDetailSection[]).includes(section)).length;
  return t('summaryDetailShown', { shown: Math.max(0, total - hidden), total });
}

export function formatFieldDeferralSummary(preferences: FieldPreferencesValue, locale: SupportedLocale, t: SettingsT): string {
  if (locale === 'zh-CN') return summarizeDeferral(preferences);
  const { deferral } = preferences;
  if (!deferral.enabled) return t('summaryDisabled');
  const lead = deferral.leadMinutes === 0 ? t('summaryDeferralOnTime') : t('summaryDeferralLead', { minutes: deferral.leadMinutes });
  return `${deferral.dualEnabled ? t('summaryDeferralDualPrefix') : ''}${deferral.defaultTime} · ${t('summaryDeferralStep', { step: deferral.timeStep })} · ${lead}`;
}

export function formatFieldMapDisplaySummary(map: FieldMapPreferences, locale: SupportedLocale, t: SettingsT): string {
  if (locale === 'zh-CN') return summarizeMapDisplay(map);
  const prefix = t(PREFIX_KEYS[map.boothPrefix]);
  return map.sheetDragMode === 'free'
    ? t('summaryMapFree', { percent: map.mapSheetMiddlePercent, prefix })
    : t('summaryMapSnap', { percent: map.mapSheetMiddlePercent, prefix });
}

export function formatFieldRouteArrowSummary(style: FieldRouteArrowStyle, locale: SupportedLocale, t: SettingsT): string {
  if (locale === 'zh-CN') return summarizeRouteArrowStyle(style);
  const parts = [
    style.pattern === 'dashed' ? t('summaryRouteDashed') : t('summaryRouteSolid'),
    `${style.width} px`,
    `${style.opacity}%`,
    t(ARROW_HEAD_KEYS[style.arrowHead]),
  ];
  const startCap = style.startCap === 'circle' ? t('summaryRouteCapCircle')
    : style.startCap === 'square' ? t('summaryRouteCapSquare') : '';
  if (startCap) {
    parts.push(style.startCapSize !== defaultFieldRouteArrowStyle.startCapSize
      ? `${startCap} ${style.startCapSize} px`
      : startCap);
  }
  const collinear = fieldRouteCollinearCurveSetting(style);
  if (collinear.amount === 0) {
    parts.push(t('summaryRouteCollinearStraight'));
  } else if (collinear.direction !== DEFAULT_FIELD_ROUTE_COLLINEAR_CURVE_DIRECTION
    || collinear.amount !== DEFAULT_FIELD_ROUTE_COLLINEAR_CURVE_AMOUNT) {
    parts.push(t('summaryRouteCollinearCurve', { dir: t(COLLINEAR_DIR_KEYS[collinear.direction]), amount: collinear.amount }));
  }
  const currentSegment = fieldRouteCurrentSegmentSetting(style);
  if (!currentSegment.highlight) {
    parts.push(t('summaryRouteCurrentOff'));
  } else if (currentSegment.opacity !== DEFAULT_FIELD_ROUTE_CURRENT_SEGMENT_OPACITY) {
    parts.push(t('summaryRouteCurrentOpacity', { opacity: currentSegment.opacity }));
  }
  return parts.join(' · ');
}

export function formatFieldTeammatePresenceSummary(presence: FieldTeammatePresencePreferences, locale: SupportedLocale, t: SettingsT): string {
  if (locale === 'zh-CN') return summarizeTeammatePresence(presence);
  if (!presence.enabled) return t('summaryDisabled');
  return t('summaryPresenceTemplate', {
    seconds: presence.decaySeconds,
    opacity: presence.minOpacityPercent,
    size: presence.size === 'compact' ? t('summaryPresenceSizeCompact') : t('summaryPresenceSizeStandard'),
    outline: t(OUTLINE_KEYS[presence.outline]),
  });
}

export function formatFieldMarkCommandsSummary(
  personal: number | null,
  shared: number | null,
  hasError: boolean,
  locale: SupportedLocale,
  t: SettingsT,
): string {
  if (locale === 'zh-CN') return summarizeMarkCommands(personal, shared, hasError);
  if (personal === null) return hasError ? t('summaryMarkLoadFailed') : t('summaryMarkLoading');
  if (shared === null) return t('summaryMarkPersonalOnly', { personal });
  return t('summaryMarkPersonalShared', { personal, shared });
}
