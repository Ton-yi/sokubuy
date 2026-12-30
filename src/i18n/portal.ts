import { createScopedTranslator, useLocale, type SupportedLocale } from './index.ts';
import type { DemandPriority } from '../domain/priority.ts';
import {
  CustomerPortalAccessError,
  CustomerPortalConflictError,
  CustomerPortalLockedError,
  type CustomerPortalAuthorizedChatRoom,
  type CustomerPortalLockReason,
  type CustomerPortalTask,
  type CustomerPortalTaskSummary,
} from '../lib/customer-portal.ts';
import { portalCoreZh } from './portal-core-zh.ts';
import { portalCoreJa } from './portal-core-ja.ts';
import { portalCoreEn } from './portal-core-en.ts';
import { portalIntakeZh } from './portal-intake-zh.ts';
import { portalIntakeJa } from './portal-intake-ja.ts';
import { portalIntakeEn } from './portal-intake-en.ts';
import { portalFormsZh } from './portal-forms-zh.ts';
import { portalFormsJa } from './portal-forms-ja.ts';
import { portalFormsEn } from './portal-forms-en.ts';
import { portalDetailZh } from './portal-detail-zh.ts';
import { portalDetailJa } from './portal-detail-ja.ts';
import { portalDetailEn } from './portal-detail-en.ts';

export const portalZh = {
  ...portalCoreZh,
  ...portalIntakeZh,
  ...portalFormsZh,
  ...portalDetailZh,
} as const;

export type PortalMessages = typeof portalZh;
export type PortalMessageKey = keyof PortalMessages;

export const portalJa: Record<PortalMessageKey, string> = {
  ...portalCoreJa,
  ...portalIntakeJa,
  ...portalFormsJa,
  ...portalDetailJa,
};

export const portalEn: Record<PortalMessageKey, string> = {
  ...portalCoreEn,
  ...portalIntakeEn,
  ...portalFormsEn,
  ...portalDetailEn,
};

const translatePortal = createScopedTranslator(portalZh, { ja: portalJa, en: portalEn });

export function getPortalTranslator(locale: SupportedLocale) {
  return translatePortal(locale);
}

export function usePortalMessages() {
  const { locale, setLocale } = useLocale();
  const t = translatePortal(locale);
  return { locale, setLocale, t };
}

const SAFE_LANG_HASH_QUERY_RE = /^\?lang=[a-zA-Z0-9_-]{2,16}$/;

/**
 * Strips a sole `?lang=<locale>` hash query suffix before strict short or legacy token parsing,
 * leaving arbitrary query parameters untouched so malformed/injected hashes continue to be rejected.
 */
export function stripPortalLangQuery(hash: string): string {
  if (typeof hash !== 'string') return '';
  const query = hash.indexOf('?');
  return query >= 0 && SAFE_LANG_HASH_QUERY_RE.test(hash.slice(query)) ? hash.slice(0, query) : hash;
}

const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const dateFormatByLocale: Record<SupportedLocale, Intl.DateTimeFormat> = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo' }),
  ja: new Intl.DateTimeFormat('ja-JP', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo' }),
  en: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'Asia/Tokyo' }),
};
const timeFormatByLocale: Record<SupportedLocale, Intl.DateTimeFormat> = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }),
  ja: new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }),
  en: new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }),
};

const PRIORITY_KEYS: Record<DemandPriority, PortalMessageKey> = {
  must: 'priorityMust',
  high: 'priorityHigh',
  normal: 'priorityNormal',
  low: 'priorityLow',
  casual: 'priorityCasual',
};

const PRIORITY_SHORT_KEYS: Record<DemandPriority, PortalMessageKey> = {
  must: 'priorityShortMust',
  high: 'priorityShortHigh',
  normal: 'priorityShortNormal',
  low: 'priorityShortLow',
  casual: 'priorityShortCasual',
};

const LOCK_REASON_KEYS: Record<CustomerPortalLockReason, PortalMessageKey> = {
  event_closed: 'lockEventClosed',
  event_finalized: 'lockEventFinalized',
  cutoff_locked: 'lockCutoffLocked',
  realtime_import_disabled: 'lockRealtimeDisabled',
  day_frozen: 'lockDayFrozen',
  task_done: 'lockTaskDone',
  purchase_recorded: 'lockPurchaseRecorded',
  provisional_marked: 'lockProvisionalMarked',
  pending_allocation: 'lockPendingAllocation',
  settlement_transfer_locked: 'lockSettlementTransfer',
  out_of_portal_scope: 'lockOutOfPortalScope',
};

export type PortalStatusFilter = 'all' | 'pending' | 'pending_allocation' | 'purchased' | 'partial' | 'unavailable' | 'cancelled';
export type PortalTaskStatus = Exclude<PortalStatusFilter, 'all'>;
export type PortalEditableFieldKey = 'itemName' | 'quantity' | 'reference' | 'max' | 'priority' | 'note' | 'demandImages';

export function portalPriorityLabel(priority: DemandPriority, locale: SupportedLocale): string {
  return translatePortal(locale)(PRIORITY_KEYS[priority]);
}

export function portalPriorityShortLabel(priority: DemandPriority, locale: SupportedLocale): string {
  return translatePortal(locale)(PRIORITY_SHORT_KEYS[priority]);
}

export function portalLockReasonText(reason: CustomerPortalLockReason | null, locale: SupportedLocale): string {
  const t = translatePortal(locale);
  return reason ? t(LOCK_REASON_KEYS[reason]) : '';
}

export function portalStatusLabels(locale: SupportedLocale): Record<PortalTaskStatus, string> {
  const t = translatePortal(locale);
  return {
    pending: t('statusPending'),
    pending_allocation: t('statusPendingAllocation'),
    purchased: t('statusPurchased'),
    partial: t('statusPartial'),
    unavailable: t('statusUnavailable'),
    cancelled: t('statusCancelled'),
  };
}

export function portalStatusFilters(
  locale: SupportedLocale,
  withAllocation: boolean,
): readonly [PortalStatusFilter, string][] {
  const t = translatePortal(locale);
  const labels = portalStatusLabels(locale);
  if (withAllocation) {
    return [
      ['all', t('statusAll')],
      ['pending', labels.pending],
      ['pending_allocation', labels.pending_allocation],
      ['purchased', labels.purchased],
      ['partial', labels.partial],
      ['unavailable', labels.unavailable],
      ['cancelled', labels.cancelled],
    ];
  }
  return [
    ['all', t('statusAll')],
    ['pending', labels.pending],
    ['purchased', labels.purchased],
    ['partial', labels.partial],
    ['unavailable', labels.unavailable],
    ['cancelled', labels.cancelled],
  ];
}

export function portalExecutionLabels(locale: SupportedLocale): Record<CustomerPortalTask['executionStatus'], string> {
  const t = translatePortal(locale);
  return {
    assigned: t('execAssigned'),
    en_route: t('execEnRoute'),
    queuing: t('execQueuing'),
    buying: t('execBuying'),
    done: t('execDone'),
  };
}

export function portalFieldLabels(locale: SupportedLocale): Record<PortalEditableFieldKey, string> {
  const t = translatePortal(locale);
  return {
    itemName: t('fieldItemName'),
    quantity: t('fieldQuantity'),
    reference: t('fieldReference'),
    max: t('fieldMax'),
    priority: t('fieldPriority'),
    note: t('fieldNote'),
    demandImages: t('fieldDemandImages'),
  };
}

export function portalDayLabel(
  day: string | null | undefined,
  days: readonly string[],
  locale: SupportedLocale,
): string {
  const t = translatePortal(locale);
  if (!day) return t('undatedDay');
  const index = days.indexOf(day);
  if (index < 0) return day;
  return t('dayNumbered', { index: index + 1, date: dateFormatByLocale[locale].format(new Date(`${day}T12:00:00+09:00`)) });
}

export function portalFormatTime(value: string | null | undefined, locale: SupportedLocale): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? timeFormatByLocale[locale].format(parsed) : '—';
}

export function portalCompactSummary(summary: CustomerPortalTaskSummary, locale: SupportedLocale) {
  const t = translatePortal(locale);
  const amount = (minor: bigint | null) => (minor === null ? '—' : yen.format(minor));
  return {
    count: t('mobileSummaryCount', { total: summary.total, booths: summary.boothCount }),
    progress: summary.total ? Math.round((100 * summary.recorded) / summary.total) : 0,
    planned: t('mobileSummaryPlanned', { amount: amount(summary.plannedMinor) }),
    actual: t('mobileSummaryActual', { amount: amount(summary.actualMinor) }),
  };
}

const CALENDAR_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function portalChatRoomDateLabel(
  eventDay: string | null,
  days: readonly string[],
  locale: SupportedLocale,
): string {
  if (!eventDay || !CALENDAR_DAY_RE.test(eventDay)) return '';
  const mmdd = `${eventDay.slice(5, 7)}/${eventDay.slice(8, 10)}`;
  const index = days.indexOf(eventDay);
  if (index < 0) return mmdd;
  return translatePortal(locale)('dayNumbered', { index: index + 1, date: mmdd });
}

export function portalChatRoomDisplay(
  room: Pick<CustomerPortalAuthorizedChatRoom, 'kind' | 'eventDay' | 'label' | 'permission'>,
  days: readonly string[],
  locale: SupportedLocale,
): { dateLabel: string; heading: string; ariaLabel: string } {
  const t = translatePortal(locale);
  const dateLabel = portalChatRoomDateLabel(room.eventDay, days, locale);
  const heading = dateLabel && !room.label.includes(dateLabel)
    ? (locale === 'en' ? `${room.label} (${dateLabel})` : `${room.label}（${dateLabel}）`)
    : room.label;
  const permLabel = room.permission === 'write' ? t('chatPermWrite') : t('chatPermRead');
  const ariaLabel = [room.label, dateLabel, permLabel].filter(Boolean).join(' · ');
  return { dateLabel, heading, ariaLabel };
}

export function portalRoomKindLabel(
  kind: CustomerPortalAuthorizedChatRoom['kind'],
  locale: SupportedLocale,
): string {
  const t = translatePortal(locale);
  if (kind === 'main') return t('chatRoomKindMain');
  if (kind === 'day') return t('chatRoomKindDay');
  if (kind === 'custom') return t('chatRoomKindCustom');
  return t('chatRoomKindVenue');
}

export function localizePortalIntakeError(
  err: unknown,
  locale: SupportedLocale,
  fallbackKey: PortalMessageKey,
): string {
  const t = translatePortal(locale);
  if (!(err instanceof Error)) return t(fallbackKey);
  const msg = err.message.trim();
  if (!msg) return t(fallbackKey);
  if (locale === 'zh-CN') return msg;
  if (err instanceof CustomerPortalConflictError || msg.includes('已被其他成员更新')) {
    return t('intakeErrConflict');
  }
  if (msg.includes('无效、已过期') || msg.includes('已被主办团队停用')) {
    return t('intakeErrLinkUnavailable');
  }
  if (msg.includes('活动已结束') || msg.includes('最终结算')) {
    return t('intakeErrEventClosed');
  }
  if (msg.includes('名额上限')) {
    return t('intakeErrClaimLimit');
  }
  if (msg.includes('访问人数上限')) {
    return t('intakeErrVisitLimit');
  }
  if (msg.includes('尾码')) {
    return t('intakeErrDuplicateSuffix');
  }
  if (msg.includes('重复记录')) {
    return t('intakeErrDuplicateRecord');
  }
  if (err instanceof CustomerPortalAccessError) {
    return msg.includes('暂无权限') ? t('intakeErrPermissionDenied') : t('intakeErrLinkUnavailable');
  }
  if (err instanceof CustomerPortalLockedError) {
    return t('intakeErrEventClosed');
  }
  return t(fallbackKey);
}
