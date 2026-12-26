import {
  EVENT_PRIORITY_MODE_LABELS,
  type EventPriorityMode,
} from '../domain/priority.ts';
import { normalizeAccessPassphrase } from './access-passphrases.ts';
import {
  activityStatusLabel,
  computeEffectiveEventStatus,
  computeScheduleBounds,
  hasCustomInitialPortalDefaults,
  type ActivityInitialPortalDefaults,
  type ActivityScheduleBounds,
  type ActivityStatus,
} from './activity-lifecycle.ts';
import {
  normalizeActivityLocations,
  type ActivityLocationsInput,
} from './activity-locations.ts';
import type { CustomerPortalFieldMode } from './customer-portal.ts';
import { summarizePortalPriority } from './customer-portal-settings.ts';
import type { EventAttempt, InitialEventStatus } from './event-attempt.ts';
import { normalizeEventOfficialUrl } from './event-official-url.ts';
import { isValidEventSearchKeywordsInput } from './event-search-keywords.ts';
import {
  draftDayHours,
  isDayHours,
  resolveEventHours,
  validEventDates,
  type DayHours,
} from './event-calendar.ts';
import type { MapCatalog } from './map-management.ts';
import type { TeamMember } from './team-members.ts';

export const ACTIVITY_CREATE_STEPS = [
  'basics',
  'schedule',
  'locations',
  'portal',
  'members',
  'review',
] as const;

export type ActivityCreateStepId = (typeof ACTIVITY_CREATE_STEPS)[number];

export interface ActivityCreateStepMeta {
  id: ActivityCreateStepId;
  index: number;
  label: string;
  shortLabel: string;
  description: string;
}

export const ACTIVITY_CREATE_STEP_METAS: readonly ActivityCreateStepMeta[] = [
  {
    id: 'basics',
    index: 1,
    label: '基本信息',
    shortLabel: '基本信息',
    description: '设置活动名称、展示横幅与初始状态',
  },
  {
    id: 'schedule',
    index: 2,
    label: '举办日程',
    shortLabel: '举办日程',
    description: '配置举办日期、开闭场时段与自动流转时间',
  },
  {
    id: 'locations',
    index: 3,
    label: '会场与展厅',
    shortLabel: '会场与展厅',
    description: '按日选择团队会场展厅，或现场新增会场与展厅',
  },
  {
    id: 'portal',
    index: 4,
    label: '门户与优先级',
    shortLabel: '门户规则',
    description: '选择优先级分档与默认客户分享、截单规则',
  },
  {
    id: 'members',
    index: 5,
    label: '成员与合言葉',
    shortLabel: '成员合言葉',
    description: '勾选初始参会成员并按需设置活动合言葉',
  },
  {
    id: 'review',
    index: 6,
    label: '总览确认',
    shortLabel: '总览确认',
    description: '逐项核对活动配置，确认无误后提交建立',
  },
] as const;

export function activityCreateStepMeta(step: ActivityCreateStepId): ActivityCreateStepMeta {
  return ACTIVITY_CREATE_STEP_METAS[ACTIVITY_CREATE_STEPS.indexOf(step)]!;
}

export function activityCreateStepIndex(step: ActivityCreateStepId): number {
  return ACTIVITY_CREATE_STEPS.indexOf(step);
}

export function previousActivityCreateStep(step: ActivityCreateStepId): ActivityCreateStepId | null {
  const idx = ACTIVITY_CREATE_STEPS.indexOf(step);
  return idx > 0 ? ACTIVITY_CREATE_STEPS[idx - 1]! : null;
}

export function nextActivityCreateStep(step: ActivityCreateStepId): ActivityCreateStepId | null {
  const idx = ACTIVITY_CREATE_STEPS.indexOf(step);
  return idx >= 0 && idx < ACTIVITY_CREATE_STEPS.length - 1 ? ACTIVITY_CREATE_STEPS[idx + 1]! : null;
}

export const MAX_INITIAL_EVENT_MEMBERS = 200;

export function nextIsoDateString(value: string | undefined): string {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value) : null;
  if (!match) return '';
  const next = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1));
  return Number.isNaN(next.getTime()) ? '' : next.toISOString().slice(0, 10);
}

function pinAndRemoveDayHours(
  length: number,
  source: readonly (DayHours | undefined)[],
  index: number,
): (DayHours | undefined)[] {
  const dayOneHasTime = Boolean(source[0]?.openTime || source[0]?.closeTime);
  const next = Array.from({ length }, (_, dayIndex) => {
    const own = source[dayIndex];
    if (own !== undefined || index !== 0 || !dayOneHasTime) return own;
    return { ...draftDayHours(source, dayIndex) };
  });
  next.splice(index, 1);
  return next;
}

export function appendWizardScheduleDay(
  dates: readonly string[],
  hours: readonly (DayHours | undefined)[],
  stashedHours: readonly (DayHours | undefined)[] | null,
): {
  dates: string[];
  hours: (DayHours | undefined)[];
  stashedHours: (DayHours | undefined)[] | null;
} {
  const nextDates = [...dates, nextIsoDateString(dates[dates.length - 1])];
  // Leave untouched added days as `undefined` so day-1 time inheritance still works
  // even when days are added before toggling custom open/close times ON.
  const nextHours = Array.from({ length: dates.length }, (_, index) => hours[index]);
  nextHours.push(undefined);
  const nextStash = stashedHours
    ? [...Array.from({ length: dates.length }, (_, index) => stashedHours[index]), undefined]
    : null;
  return { dates: nextDates, hours: nextHours, stashedHours: nextStash };
}

export function removeWizardScheduleDay(
  dates: readonly string[],
  hours: readonly (DayHours | undefined)[],
  index: number,
  stashedHours: readonly (DayHours | undefined)[] | null,
): {
  dates: string[];
  hours: (DayHours | undefined)[];
  stashedHours: (DayHours | undefined)[] | null;
} {
  if (dates.length <= 1 || index < 0 || index >= dates.length) {
    return {
      dates: [...dates],
      hours: [...hours],
      stashedHours: stashedHours ? [...stashedHours] : null,
    };
  }
  return {
    dates: dates.filter((_, dayIndex) => dayIndex !== index),
    hours: pinAndRemoveDayHours(dates.length, hours, index),
    stashedHours: stashedHours ? pinAndRemoveDayHours(dates.length, stashedHours, index) : null,
  };
}

export type WizardStepStatus = 'complete' | 'incomplete' | 'error';

export interface ActivityCreateValidationIssue {
  step: Exclude<ActivityCreateStepId, 'review'>;
  message: string;
}

export interface ActivityCreateWizardStateInput {
  eventName: string;
  searchKeywords?: string;
  officialUrl?: string;
  initialStatus: InitialEventStatus;
  bannerFile: File | null;
  dates: readonly string[];
  hours: readonly (DayHours | undefined)[];
  locations: ActivityLocationsInput;
  priorityMode: EventPriorityMode;
  portalDefaults: ActivityInitialPortalDefaults;
  portalExpiryInvalid?: boolean;
  passphrase: string;
  memberIds: readonly string[];
  rosterLoaded: boolean;
  rosterError?: string | undefined;
  pendingEvent: EventAttempt | null;
}

export interface ActivityCreateWizardEvaluation {
  stepStatuses: Record<ActivityCreateStepId, WizardStepStatus>;
  stepIssues: Record<Exclude<ActivityCreateStepId, 'review'>, string[]>;
  issues: ActivityCreateValidationIssue[];
  canSubmit: boolean;
  completedEditableSteps: number;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/u;

export function evaluateActivityCreateWizard(
  input: ActivityCreateWizardStateInput,
): ActivityCreateWizardEvaluation {
  const stepIssues: Record<Exclude<ActivityCreateStepId, 'review'>, string[]> = {
    basics: [],
    schedule: [],
    locations: [],
    portal: [],
    members: [],
  };

  if (input.pendingEvent) {
    // Pending attempt payload is immutable and already validated before sessionStorage persistence.
    // Only a newly typed non-empty passphrase (when passphrase retry is active) needs format validation.
    if (input.pendingEvent.input.configurePassphrase && input.passphrase.trim()) {
      try {
        normalizeAccessPassphrase(input.passphrase);
      } catch (cause) {
        stepIssues.members.push(cause instanceof Error ? cause.message : '请核对活动合言葉格式。');
      }
    }
    const issues: ActivityCreateValidationIssue[] = stepIssues.members.map(message => ({
      step: 'members',
      message,
    }));
    const membersStatus: WizardStepStatus = stepIssues.members.length > 0 ? 'error' : 'complete';
    return {
      stepStatuses: {
        basics: 'complete',
        schedule: 'complete',
        locations: 'complete',
        portal: 'complete',
        members: membersStatus,
        review: issues.length > 0 ? 'error' : 'complete',
      },
      stepIssues,
      issues,
      canSubmit: issues.length === 0,
      completedEditableSteps: membersStatus === 'complete' ? 5 : 4,
    };
  }

  // Step 1: basics
  const trimmedName = input.eventName.trim();
  let basicsStatus: WizardStepStatus = 'complete';
  if (!trimmedName) {
    stepIssues.basics.push('请填写活动名称。');
    basicsStatus = 'incomplete';
  } else if (trimmedName.length > 200 || CONTROL_CHARS.test(trimmedName)) {
    stepIssues.basics.push('请填写 1–200 字的活动名称，不含控制字符。');
    basicsStatus = 'error';
  }
  const trimmedOfficialUrl = input.officialUrl?.trim() ?? '';
  if (trimmedOfficialUrl && !normalizeEventOfficialUrl(trimmedOfficialUrl)) {
    stepIssues.basics.push('官方网址请填写以 http:// 或 https:// 开头的有效网址（不含空格与账号密码，最多 1000 字符）。');
    basicsStatus = 'error';
  }
  if (input.searchKeywords && !isValidEventSearchKeywordsInput(input.searchKeywords)) {
    stepIssues.basics.push('搜索关键词最多 300 字符，且不可包含控制字符。');
    basicsStatus = 'error';
  }

  // Step 2: schedule
  let scheduleStatus: WizardStepStatus = 'complete';
  const hasEmptyDate = input.dates.length === 0 || input.dates.some(day => !day.trim());
  if (hasEmptyDate) {
    stepIssues.schedule.push('请为每个举办日选择日期。');
    scheduleStatus = 'incomplete';
  } else if (!validEventDates(input.dates)) {
    stepIssues.schedule.push('请按先后顺序填写有效且不重复的举办日期。');
    scheduleStatus = 'error';
  }
  try {
    resolveEventHours(input.hours, input.dates.length);
  } catch (cause) {
    stepIssues.schedule.push(cause instanceof Error ? cause.message : '请填写完整的开始和结束时间，或全部留空。');
    scheduleStatus = 'error';
  }

  // Step 3: locations
  let locationsStatus: WizardStepStatus = 'complete';
  if (!validEventDates(input.dates)) {
    stepIssues.locations.push('请先在「举办日程」填写有效的举办日期。');
    locationsStatus = 'incomplete';
  } else {
    try {
      normalizeActivityLocations(input.locations, input.dates);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '请至少选择一个举办展厅并补全新增名称。';
      stepIssues.locations.push(message);
      locationsStatus = message.includes('至少一个') ? 'incomplete' : 'error';
    }
  }

  // Step 4: portal & priority
  let portalStatus: WizardStepStatus = 'complete';
  if (input.portalExpiryInvalid) {
    stepIssues.portal.push('自定义默认链接有效期请填写 1–365 之间的整数天数。');
    portalStatus = 'error';
  }

  // Step 5: members & passphrase
  let membersStatus: WizardStepStatus = 'complete';
  if (input.rosterError) {
    stepIssues.members.push(input.rosterError);
    membersStatus = 'error';
  } else if (!input.rosterLoaded) {
    stepIssues.members.push('正在读取团队成员名单，请稍候或点击刷新名单。');
    membersStatus = 'incomplete';
  }
  if (input.memberIds.length > MAX_INITIAL_EVENT_MEMBERS) {
    stepIssues.members.push(
      `初始参会成员一次最多勾选 ${MAX_INITIAL_EVENT_MEMBERS} 位（当前已选 ${input.memberIds.length} 位，请减少 ${input.memberIds.length - MAX_INITIAL_EVENT_MEMBERS} 位）。`,
    );
    membersStatus = 'error';
  }
  if (input.passphrase.trim()) {
    try {
      normalizeAccessPassphrase(input.passphrase);
    } catch (cause) {
      stepIssues.members.push(cause instanceof Error ? cause.message : '请核对活动合言葉格式。');
      membersStatus = 'error';
    }
  }

  const issues: ActivityCreateValidationIssue[] = [];
  for (const step of ['basics', 'schedule', 'locations', 'portal', 'members'] as const) {
    for (const message of stepIssues[step]) {
      issues.push({ step, message });
    }
  }

  const stepStatuses: Record<ActivityCreateStepId, WizardStepStatus> = {
    basics: basicsStatus,
    schedule: scheduleStatus,
    locations: locationsStatus,
    portal: portalStatus,
    members: membersStatus,
    review: issues.length === 0
      ? 'complete'
      : Object.values({ basicsStatus, scheduleStatus, locationsStatus, portalStatus, membersStatus }).includes('error')
        ? 'error'
        : 'incomplete',
  };

  const completedEditableSteps = (['basics', 'schedule', 'locations', 'portal', 'members'] as const)
    .filter(step => stepStatuses[step] === 'complete').length;

  return {
    stepStatuses,
    stepIssues,
    issues,
    canSubmit: issues.length === 0,
    completedEditableSteps,
  };
}

export function hasActivityCreateDraft(input: {
  eventName: string;
  searchKeywords?: string;
  officialUrl?: string;
  bannerFile: File | null;
  initialStatus: InitialEventStatus;
  dates: readonly string[];
  hours: readonly (DayHours | undefined)[];
  locations: ActivityLocationsInput;
  priorityMode: EventPriorityMode;
  portalDefaults: ActivityInitialPortalDefaults;
  passphrase: string;
  memberIds: readonly string[];
}): boolean {
  if (input.eventName.trim().length > 0) return true;
  if ((input.searchKeywords?.trim().length ?? 0) > 0) return true;
  if ((input.officialUrl?.trim().length ?? 0) > 0) return true;
  if (input.bannerFile !== null) return true;
  if (input.initialStatus !== 'draft') return true;
  if (input.dates.length !== 1 || input.dates[0] !== '') return true;
  if (input.hours.some(item => Boolean(item?.openTime || item?.closeTime))) return true;
  if (
    input.locations.dayHalls.some(row => row.hallIds.length > 0)
    || input.locations.newVenues.length > 0
    || input.locations.newHalls.length > 0
  ) {
    return true;
  }
  if (input.priorityMode !== 'three_tier') return true;
  if (hasCustomInitialPortalDefaults(input.portalDefaults)) return true;
  if (input.passphrase.trim().length > 0) return true;
  if (input.memberIds.length > 0) return true;
  return false;
}

// ---------- Review Summary Builders ----------

export interface ScheduleSummaryDay {
  dayNumber: number;
  date: string;
  timeLabel: string;
  overnight: boolean;
}

export interface ActivityScheduleSummary {
  dayCount: number;
  validDateCount: number;
  hasCustomTimes: boolean;
  bounds: ActivityScheduleBounds;
  effectiveStatus: ActivityStatus;
  effectiveStatusLabel: string;
  days: ScheduleSummaryDay[];
}

export function summarizeActivitySchedule(
  dates: readonly string[],
  hours: readonly (DayHours | undefined)[],
  initialStatus: InitialEventStatus,
  nowMs?: number,
): ActivityScheduleSummary {
  const normalizedHours = dates.map((_, index) => {
    const candidate = draftDayHours(hours, index);
    return isDayHours(candidate) ? candidate : null;
  });
  const bounds = computeScheduleBounds(dates, normalizedHours);
  const effectiveStatus = computeEffectiveEventStatus(initialStatus, bounds.startsAt, bounds.endsAt, nowMs);

  const days: ScheduleSummaryDay[] = dates.map((date, index) => {
    const resolved = normalizedHours[index];
    const overnight = Boolean(resolved && resolved.closeTime < resolved.openTime);
    const timeLabel = resolved
      ? `${resolved.openTime}–${overnight ? '次日 ' : ''}${resolved.closeTime}`
      : '全天（未指定时段）';
    return {
      dayNumber: index + 1,
      date: date.trim() || '未选日期',
      timeLabel,
      overnight,
    };
  });

  return {
    dayCount: dates.length,
    validDateCount: dates.filter(day => validEventDates([day])).length,
    hasCustomTimes: normalizedHours.some(Boolean),
    bounds,
    effectiveStatus,
    effectiveStatusLabel: activityStatusLabel(effectiveStatus),
    days,
  };
}

export interface ResolvedSummaryHall {
  id: string;
  hallName: string;
  venueName: string;
  isNew: boolean;
}

export interface ActivityLocationsSummary {
  totalUniqueHalls: number;
  newVenueCount: number;
  newHallCount: number;
  allDaysSame: boolean;
  sharedHalls: ResolvedSummaryHall[];
  byDay: { dayNumber: number; date: string; halls: ResolvedSummaryHall[] }[];
}

export function summarizeActivityLocations(
  dates: readonly string[],
  locations: ActivityLocationsInput,
  catalog?: MapCatalog,
): ActivityLocationsSummary {
  const existingVenues = new Map(catalog?.venues.map(venue => [venue.id.toLowerCase(), venue.name]) ?? []);
  const existingHalls = new Map(catalog?.halls.map(hall => [hall.id.toLowerCase(), hall]) ?? []);
  const newVenues = new Map(locations.newVenues.map(venue => [venue.id.toLowerCase(), venue.name.trim() || '未命名新会场']));
  const newHalls = new Map(locations.newHalls.map(hall => [hall.id.toLowerCase(), hall]));

  const resolveHall = (rawId: string): ResolvedSummaryHall => {
    const id = rawId.toLowerCase();
    const draftHall = newHalls.get(id);
    if (draftHall) {
      const venueId = draftHall.venueId.toLowerCase();
      const venueName = newVenues.get(venueId) ?? existingVenues.get(venueId) ?? '会场';
      return {
        id,
        hallName: draftHall.name.trim() || '未命名新展厅',
        venueName,
        isNew: true,
      };
    }
    const existing = existingHalls.get(id);
    if (existing) {
      return {
        id,
        hallName: existing.name,
        venueName: existingVenues.get(existing.venue_id.toLowerCase()) ?? '会场',
        isNew: false,
      };
    }
    return {
      id,
      hallName: '已选展厅',
      venueName: '团队目录',
      isNew: false,
    };
  };

  const dayMap = new Map(locations.dayHalls.map(row => [row.day, row.hallIds]));
  const byDay = dates.map((date, index) => {
    const ids = dayMap.get(date) ?? [];
    return {
      dayNumber: index + 1,
      date: date.trim() || `第 ${index + 1} 天`,
      halls: ids.map(resolveHall),
    };
  });

  const uniqueHallIds = new Set<string>();
  const uniqueResolved: ResolvedSummaryHall[] = [];
  for (const row of byDay) {
    for (const hall of row.halls) {
      if (!uniqueHallIds.has(hall.id)) {
        uniqueHallIds.add(hall.id);
        uniqueResolved.push(hall);
      }
    }
  }

  const usedNewHalls = locations.newHalls.filter(hall => uniqueHallIds.has(hall.id.toLowerCase()));
  const usedNewVenueIds = new Set(usedNewHalls.map(hall => hall.venueId.toLowerCase()));
  const usedNewVenues = locations.newVenues.filter(venue => usedNewVenueIds.has(venue.id.toLowerCase()));

  const firstKey = byDay[0]?.halls.map(h => h.id).sort().join(',') ?? '';
  const allDaysSame = byDay.length <= 1
    || byDay.every(row => row.halls.map(h => h.id).sort().join(',') === firstKey);

  return {
    totalUniqueHalls: uniqueHallIds.size,
    newVenueCount: usedNewVenues.length,
    newHallCount: usedNewHalls.length,
    allDaysSame,
    sharedHalls: allDaysSame ? (byDay[0]?.halls ?? []) : uniqueResolved,
    byDay,
  };
}

const PORTAL_FIELD_MODE_SHORT: Record<CustomerPortalFieldMode, string> = {
  hidden: '隐藏',
  optional: '选填',
  required: '必填',
};

export interface ActivityPortalSummary {
  priorityModeLabel: string;
  accessModeLabel: string;
  expiryLabel: string;
  realtimeImportLabel: string;
  cutoffLockedLabel: string;
  priorityPolicySummary: string;
  fieldPolicySummary: string;
  isCustomized: boolean;
}

export function summarizeActivityPortalDefaults(
  priorityMode: EventPriorityMode,
  defaults: ActivityInitialPortalDefaults,
): ActivityPortalSummary {
  const policy = defaults.fieldPolicy;
  const actions: string[] = [];
  actions.push(policy.allowAdd ? '可新增' : '禁新增');
  actions.push(policy.allowRemove ? '可移除' : '禁移除');
  const fields = [
    `参考单价${PORTAL_FIELD_MODE_SHORT[policy.referenceUnitPriceMinor]}`,
    `单价上限${PORTAL_FIELD_MODE_SHORT[policy.maxUnitPriceMinor]}`,
    `备注${PORTAL_FIELD_MODE_SHORT[policy.note]}`,
  ];

  return {
    priorityModeLabel: EVENT_PRIORITY_MODE_LABELS[priorityMode],
    accessModeLabel: defaults.defaultAccessMode === 'editable' ? '允许客户自助编辑' : '仅查看清单',
    expiryLabel: defaults.defaultExpiryDays === null ? '永不过期' : `${defaults.defaultExpiryDays} 天`,
    realtimeImportLabel: defaults.allowRealtimeImport ? '已开启' : '未开启',
    cutoffLockedLabel: defaults.cutoffLocked ? '已开启截单锁定' : '未锁定',
    priorityPolicySummary: summarizePortalPriority(priorityMode, policy),
    fieldPolicySummary: `${actions.join('／')} · ${fields.join(' · ')}`,
    isCustomized: hasCustomInitialPortalDefaults(defaults),
  };
}

export interface ActivityMembersSummary {
  selectedCount: number;
  selectedNames: string[];
  headline: string;
  passphraseLabel: string;
  passphraseConfigured: boolean;
}

export function summarizeActivityMembers(input: {
  memberIds: readonly string[];
  rosterMembers?: readonly TeamMember[] | undefined;
  passphrase: string;
  pendingEvent: EventAttempt | null;
}): ActivityMembersSummary {
  const idSet = new Set(input.memberIds.map(id => id.toLowerCase()));
  const nameMap = new Map(input.rosterMembers?.map(member => [member.userId.toLowerCase(), member.displayName]) ?? []);
  const selectedNames = [...idSet]
    .map(id => nameMap.get(id))
    .filter((name): name is string => Boolean(name));

  let headline: string;
  if (idSet.size === 0) {
    headline = '仅创建者本人（稍后可再邀请）';
  } else if (selectedNames.length > 0) {
    const preview = selectedNames.slice(0, 4).join('、');
    headline = selectedNames.length < idSet.size || selectedNames.length > 4
      ? `${preview} 等 ${idSet.size} 位成员`
      : `${preview}（共 ${idSet.size} 位）`;
  } else {
    headline = `已选 ${idSet.size} 位团队成员`;
  }

  let passphraseLabel: string;
  let passphraseConfigured: boolean;
  if (input.pendingEvent) {
    if (input.pendingEvent.input.configurePassphrase) {
      passphraseConfigured = true;
      passphraseLabel = input.passphrase.trim()
        ? '已补填活动合言葉（用于同一次操作重试）'
        : '留空仅核对上次是否已创建';
    } else {
      passphraseConfigured = false;
      passphraseLabel = '未设置活动合言葉';
    }
  } else if (input.passphrase.trim()) {
    passphraseConfigured = true;
    passphraseLabel = '已设置活动合言葉（创建时同步启用）';
  } else {
    passphraseConfigured = false;
    passphraseLabel = '暂不设置（创建后可在活动设置随时开启）';
  }

  return {
    selectedCount: idSet.size,
    selectedNames,
    headline,
    passphraseLabel,
    passphraseConfigured,
  };
}
