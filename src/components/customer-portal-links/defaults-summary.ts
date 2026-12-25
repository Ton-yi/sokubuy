import type { SupportedLocale } from '../../i18n/index.ts';
import { getTasksTranslator } from '../../i18n/tasks.ts';
import type { CustomerPortalAccessMode } from '../../lib/customer-portal.ts';
import { defaultExpiryDaysToLinkExpiryState } from '../../lib/customer-portal-settings.ts';
import type { RuleContext, Rules } from './rule-model.tsx';

function formatAccess(mode: CustomerPortalAccessMode, locale: SupportedLocale): string {
  const t = getTasksTranslator(locale);
  return mode === 'editable' ? t('cprSummaryEditable') : t('cprSummaryReadonly');
}

function formatDays(days: number | null, locale: SupportedLocale): string {
  const t = getTasksTranslator(locale);
  return days === null ? t('cprSummaryNeverExpire') : t('cprSummaryDays', { days });
}

/**
 * Counts how many rule groups in a new-link draft differ from the event's global defaults.
 * Avoids false positives for custom day counts (e.g., 14d) whose exact ISO timestamp shifts each render.
 */
export function countLinkRuleOverrides(rules: Rules, context: RuleContext): number {
  const defaults = context.eventSettings;
  const defaultExpiry = defaultExpiryDaysToLinkExpiryState(defaults.defaultExpiryDays);
  const expiryMatchesPresetDays =
    defaults.defaultExpiryDays !== null
    && rules.preservedPresetExpiry?.mode === 'days'
    && rules.preservedPresetExpiry.days === defaults.defaultExpiryDays;
  const expiryCustom = expiryMatchesPresetDays
    ? false
    : (rules.expiry !== defaultExpiry.expiry
      || (rules.expiry === 'custom' && rules.customExpiry !== defaultExpiry.custom));

  let count = 0;
  if (rules.accessMode !== defaults.defaultAccessMode) count += 1;
  if (expiryCustom) count += 1;
  if (context.supportsStage8fControls && (rules.realtime !== null || rules.cutoff)) count += 1;
  if (rules.policyMode === 'custom') count += 1;
  if (rules.noticeMode === 'custom') count += 1;
  if (rules.chatMode === 'custom') count += 1;
  return count;
}

/** Formats the event's global portal defaults into a concise 1-line strip for fast link creation. */
export function formatGlobalDefaultsSummary(context: RuleContext, locale: SupportedLocale = 'zh-CN'): string {
  const t = getTasksTranslator(locale);
  const { eventSettings: defaults, supportsStage8fControls } = context;
  const parts: string[] = [
    formatAccess(defaults.defaultAccessMode, locale),
    formatDays(defaults.defaultExpiryDays, locale),
  ];
  if (supportsStage8fControls) {
    if (defaults.cutoffLocked) {
      parts.push(t('cpgSummaryCutoffLocked'));
    } else {
      parts.push(t(defaults.allowRealtimeImport ? 'cpgSummaryRealtimeOn' : 'cpgSummaryRealtimeOff'));
    }
  }
  parts.push(t(defaults.notice.enabled ? 'cpgSummaryNoticeOn' : 'cpgSummaryNoticeOff'));
  return parts.join(' · ');
}

/** Formats the live effective summary of a link draft so customized overrides are accurately reflected. */
export function formatEffectiveLinkSummary(rules: Rules, context: RuleContext, locale: SupportedLocale = 'zh-CN'): string {
  const t = getTasksTranslator(locale);
  const { eventSettings: defaults, supportsStage8fControls } = context;
  const expiryLabel = rules.expiry === 'none'
    ? formatDays(null, locale)
    : rules.expiry === '7d'
      ? formatDays(7, locale)
      : rules.expiry === '30d'
        ? formatDays(30, locale)
        : rules.preservedPresetExpiry?.mode === 'days'
          ? formatDays(rules.preservedPresetExpiry.days, locale)
          : t('cprCustomShort');
  const parts: string[] = [formatAccess(rules.accessMode, locale), expiryLabel];
  if (supportsStage8fControls) {
    const locked = defaults.cutoffLocked || rules.cutoff;
    const allowRealtime = rules.realtime ?? defaults.allowRealtimeImport;
    if (locked) parts.push(t('cpgSummaryCutoffLocked'));
    else parts.push(t(allowRealtime ? 'cpgSummaryRealtimeOn' : 'cpgSummaryRealtimeOff'));
  }
  const noticeEnabled = rules.noticeMode === 'custom' ? rules.notice.enabled : defaults.notice.enabled;
  parts.push(t(noticeEnabled ? 'cpgSummaryNoticeOn' : 'cpgSummaryNoticeOff'));
  return parts.join(' · ');
}
