import type { SupportedLocale } from './index.ts';
import { getWorkspaceTranslator, type WorkspaceMessageKey } from './workspace-core.ts';
import type { EventPriorityMode, ResolvedPriorityDisplayStyle } from '../domain/priority.ts';
import {
  STANDARD_PRIORITY_DISPLAY_LABELS,
  resolveEffectivePortalPriorities,
  resolvePriorityDisplayTier,
} from '../domain/priority.ts';
import type { CustomerPortalFieldPolicy } from '../lib/customer-portal/types.ts';
import type { CellShape } from '../domain/map-batch.ts';
import type { SplitNumbering } from '../domain/types.ts';
import type { ActivityFolderIconKind, ActivityFolderTone } from '../lib/activity-folder-meta.ts';
import type { ActivityInitialPortalDefaults, ActivityRecordCounts, ActivityStatus } from '../lib/activity-lifecycle.ts';
import type { ActivityCreateStepId } from '../lib/activity-create-wizard.ts';
import type { AppearanceMode, AppearanceScene, AppearanceTheme } from '../lib/appearance.ts';
import type { DirectoryView } from '../lib/directory-view-prefs.ts';
import type { PassphraseInviteOptions, PassphraseInviteScope, PassphraseJoinRole } from '../lib/access-passphrase-ux.ts';
import { resolveInviteSiteUrl } from '../lib/access-passphrase-ux.ts';
import type { TeamBannerMotif, TeamPalette } from '../lib/team-profile.ts';
import type { TeamEditorTabId } from '../lib/team-editor-flow.ts';
import { isEventManager, type EventRole, type EventRow, type TeamRole } from '../lib/workspace-selection.ts';
import type { TeamActivityEntry, TeamDirectoryActivityStatus } from '../lib/workspace-directory.ts';

const tokyoDateByLocale: Record<SupportedLocale, Intl.DateTimeFormat> = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' }),
  ja: new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' }),
  en: new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'short', day: 'numeric' }),
};
const tokyoDateTimeByLocale: Record<SupportedLocale, Intl.DateTimeFormat> = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }),
  ja: new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }),
  en: new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }),
};

const TEAM_ROLE_KEYS: Record<TeamRole, WorkspaceMessageKey> = {
  owner: 'roleOwner', admin: 'roleAdmin', member: 'roleMember', guest: 'roleMember',
};
const EVENT_ROLE_KEYS: Record<EventRole, WorkspaceMessageKey> = {
  owner: 'roleOwner', lead: 'roleAdmin', runner: 'roleMember', viewer: 'roleMember',
};
const PASS_ROLE_KEYS: Record<PassphraseJoinRole, WorkspaceMessageKey> = {
  member: 'roleMember', admin: 'roleAdmin', guest: 'roleGuest',
};
const STATUS_KEYS: Record<ActivityStatus, WorkspaceMessageKey> = {
  draft: 'statusDraft', prepared: 'statusPrepared', active: 'statusActive',
  settling: 'statusSettling', closed: 'statusClosed', archived: 'statusArchived',
};
const STATUS_SHORT_KEYS: Record<ActivityStatus, WorkspaceMessageKey> = {
  draft: 'statusDraftShort', prepared: 'statusPreparedShort', active: 'statusActiveShort',
  settling: 'statusSettlingShort', closed: 'statusClosedShort', archived: 'statusArchivedShort',
};
const STATUS_DESC_KEYS: Record<ActivityStatus, WorkspaceMessageKey> = {
  draft: 'statusDraftDesc', prepared: 'statusPreparedDesc', active: 'statusActiveDesc',
  settling: 'statusSettlingDesc', closed: 'statusClosedDesc', archived: 'statusArchivedDesc',
};
const FOLDER_TONE_KEYS: Record<ActivityFolderTone, WorkspaceMessageKey> = {
  pine: 'dirTonePine', sky: 'dirToneSky', terracotta: 'dirToneTerracotta', indigo: 'dirToneIndigo',
  sakura: 'dirToneSakura', amber: 'dirToneAmber', jade: 'dirToneJade', violet: 'dirToneViolet', slate: 'dirToneSlate',
};
const FOLDER_ICON_KEYS: Record<ActivityFolderIconKind, WorkspaceMessageKey> = {
  music: 'dirIconMusic', artbook: 'dirIconArtbook', circle: 'dirIconCircle', square: 'dirIconSquare',
  triangle: 'dirIconTriangle', folder: 'dirIconFolder', torii: 'dirIconTorii', latin: 'dirIconLatin', kana: 'dirIconKana',
};
const TEAM_PALETTE_KEYS: Record<TeamPalette, WorkspaceMessageKey> = {
  pine: 'teamPalettePine', sky: 'teamPaletteSky', terracotta: 'teamPaletteTerracotta', indigo: 'teamPaletteIndigo',
};
const TEAM_MOTIF_KEYS: Record<TeamBannerMotif, WorkspaceMessageKey> = {
  comiket: 'teamMotifComiket', comitia: 'teamMotifComitia', vocalo: 'teamMotifVocalo',
  music: 'teamMotifMusic', shrine: 'teamMotifShrine', grid: 'teamMotifGrid',
};
const TEAM_TAB_KEYS: Record<TeamEditorTabId, WorkspaceMessageKey> = {
  basic: 'teamTabBasic', bio: 'teamTabBio', gallery: 'teamTabGallery', banner: 'teamTabBanner', passphrase: 'teamTabPassphrase',
};
const APPEARANCE_THEME_KEYS: Record<AppearanceTheme, [WorkspaceMessageKey, WorkspaceMessageKey]> = {
  pine: ['appearanceThemePine', 'appearanceThemePineNote'],
  sky: ['appearanceThemeSky', 'appearanceThemeSkyNote'],
  terracotta: ['appearanceThemeTerracotta', 'appearanceThemeTerracottaNote'],
  indigo: ['appearanceThemeIndigo', 'appearanceThemeIndigoNote'],
};
const APPEARANCE_MODE_KEYS: Record<AppearanceMode, WorkspaceMessageKey> = {
  light: 'appearanceLight', dark: 'appearanceDark', system: 'appearanceSystem',
};
const CELL_SHAPE_KEYS: Record<CellShape, WorkspaceMessageKey> = {
  single: 'grpShapeSingle', vertical: 'grpShapeVertical', 'vertical-reversed': 'grpShapeVerticalRev',
  horizontal: 'grpShapeHorizontal', 'horizontal-reversed': 'grpShapeHorizontalRev',
  diagonal: 'grpShapeDiagonal', 'diagonal-reversed': 'grpShapeDiagonalRev',
  'anti-diagonal': 'grpShapeAntiDiagonal', 'anti-diagonal-reversed': 'grpShapeAntiDiagonalRev',
};
const CREATE_STEP_KEYS: Record<ActivityCreateStepId, [WorkspaceMessageKey, WorkspaceMessageKey, WorkspaceMessageKey]> = {
  basics: ['actStepBasicsLabel', 'actStepBasicsShort', 'actStepBasicsDesc'],
  schedule: ['actStepScheduleLabel', 'actStepScheduleShort', 'actStepScheduleDesc'],
  locations: ['actStepLocationsLabel', 'actStepLocationsShort', 'actStepLocationsDesc'],
  portal: ['actStepPortalLabel', 'actStepPortalShort', 'actStepPortalDesc'],
  members: ['actStepMembersLabel', 'actStepMembersShort', 'actStepMembersDesc'],
  review: ['actStepReviewLabel', 'actStepReviewShort', 'actStepReviewDesc'],
};

export const workspaceTeamRoleLabel = (role: TeamRole, locale: SupportedLocale) => getWorkspaceTranslator(locale)(TEAM_ROLE_KEYS[role]);
export const workspaceEventRoleLabel = (role: EventRole, locale: SupportedLocale) => getWorkspaceTranslator(locale)(EVENT_ROLE_KEYS[role]);
export const workspacePassphraseRoleLabel = (role: PassphraseJoinRole, locale: SupportedLocale) => getWorkspaceTranslator(locale)(PASS_ROLE_KEYS[role]);
export const workspaceFolderToneLabel = (tone: ActivityFolderTone, locale: SupportedLocale) => getWorkspaceTranslator(locale)(FOLDER_TONE_KEYS[tone]);
export const workspaceFolderIconLabel = (kind: ActivityFolderIconKind, locale: SupportedLocale) => getWorkspaceTranslator(locale)(FOLDER_ICON_KEYS[kind]);
export const workspaceTeamPaletteLabel = (p: TeamPalette, locale: SupportedLocale) => getWorkspaceTranslator(locale)(TEAM_PALETTE_KEYS[p]);
export const workspaceTeamMotifLabel = (m: TeamBannerMotif, locale: SupportedLocale) => getWorkspaceTranslator(locale)(TEAM_MOTIF_KEYS[m]);
export const workspaceTeamEditorTabLabel = (id: TeamEditorTabId, locale: SupportedLocale) => getWorkspaceTranslator(locale)(TEAM_TAB_KEYS[id]);

export function workspaceActivityStatusLabel(status: string, locale: SupportedLocale): string {
  const key = STATUS_KEYS[status as ActivityStatus];
  return key ? getWorkspaceTranslator(locale)(key) : status;
}
export function workspaceActivityStatusShortLabel(status: string, locale: SupportedLocale): string {
  const key = STATUS_SHORT_KEYS[status as ActivityStatus];
  return key ? getWorkspaceTranslator(locale)(key) : status;
}
export function workspaceActivityStatusDesc(status: ActivityStatus, locale: SupportedLocale): string {
  return getWorkspaceTranslator(locale)(STATUS_DESC_KEYS[status]);
}
export function workspaceDirectoryViewLabel(view: DirectoryView, locale: SupportedLocale): string {
  return getWorkspaceTranslator(locale)(view === 'grid' ? 'dirViewGridLabel' : 'dirViewListLabel');
}
export function workspaceDirectoryViewShortLabel(view: DirectoryView, locale: SupportedLocale): string {
  return getWorkspaceTranslator(locale)(view === 'grid' ? 'dirViewGridShort' : 'dirViewListShort');
}
export function workspaceAppearanceThemeMeta(theme: AppearanceTheme, locale: SupportedLocale) {
  const t = getWorkspaceTranslator(locale);
  const [labelKey, noteKey] = APPEARANCE_THEME_KEYS[theme];
  return { label: t(labelKey), note: t(noteKey) };
}
export function workspaceAppearanceModeLabel(mode: AppearanceMode, locale: SupportedLocale): string {
  return getWorkspaceTranslator(locale)(APPEARANCE_MODE_KEYS[mode]);
}
export function workspaceAppearanceSceneLabel(scene: AppearanceScene, locale: SupportedLocale): string {
  return getWorkspaceTranslator(locale)(scene === 'crisp' ? 'appearanceSceneCrispLabel' : 'appearanceSceneExpressiveLabel');
}
export function workspacePriorityModeLabel(mode: EventPriorityMode, locale: SupportedLocale): string {
  const t = getWorkspaceTranslator(locale);
  return mode === 'five_tier' ? t('actPriorityFiveTier') : mode === 'three_tier' ? t('actPriorityThreeTier') : t('actPriorityOff');
}
export function workspacePriorityModeDesc(mode: EventPriorityMode, locale: SupportedLocale): string {
  const t = getWorkspaceTranslator(locale);
  return mode === 'five_tier' ? t('actPriorityFiveDesc') : mode === 'three_tier' ? t('actPriorityThreeDesc') : t('actPriorityOffDesc');
}
export function workspaceCreateStepMeta(step: ActivityCreateStepId, locale: SupportedLocale) {
  const t = getWorkspaceTranslator(locale);
  const [labelKey, shortKey, descKey] = CREATE_STEP_KEYS[step];
  return { label: t(labelKey), shortLabel: t(shortKey), description: t(descKey) };
}
export function workspaceCellShapeLabel(shape: CellShape, splitNumbering: SplitNumbering | undefined, locale: SupportedLocale): string {
  const label = getWorkspaceTranslator(locale)(CELL_SHAPE_KEYS[shape]);
  return splitNumbering === 'increment' ? label.replace('a', '1').replace('b', '2') : label;
}
export function workspacePassphraseRoleDesc(scope: PassphraseInviteScope, role: PassphraseJoinRole, locale: SupportedLocale): string {
  const t = getWorkspaceTranslator(locale);
  if (scope === 'team') return t(role === 'admin' ? 'accessRoleDescTeamAdmin' : role === 'guest' ? 'accessRoleDescTeamGuest' : 'accessRoleDescTeamMember');
  if (scope === 'event') return t(role === 'admin' ? 'accessRoleDescEventAdmin' : role === 'guest' ? 'accessRoleDescEventGuest' : 'accessRoleDescEventMember');
  return t(role === 'guest' ? 'accessRoleDescDayGuest' : 'accessRoleDescDayMember');
}

const CONTROL_CHARS_G = /[\u0000-\u001f\u007f-\u009f]/gu;
const singleLine = (v?: string | null) => (typeof v === 'string' ? v.replace(CONTROL_CHARS_G, ' ').replace(/\s+/gu, ' ').trim() : '');

export function workspaceBuildPassphraseInviteText(options: PassphraseInviteOptions, locale: SupportedLocale): string {
  const t = getWorkspaceTranslator(locale);
  const { scope } = options;
  const target = singleLine(options.targetName), day = singleLine(options.dayLabel), role = singleLine(options.joinRoleLabel);
  const directUrl = singleLine(options.directJoinUrl);
  const passphrase = (options.passphrase ?? '').replace(CONTROL_CHARS_G, '').trim();
  const headerKey: WorkspaceMessageKey = scope === 'team' ? 'inviteHeaderTeam' : scope === 'event' ? 'inviteHeaderEvent' : 'inviteHeaderDay';
  const choiceKey: WorkspaceMessageKey = scope === 'team' ? 'inviteChoiceTeam' : scope === 'event' ? 'inviteChoiceEvent' : 'inviteChoiceDay';
  const lines = [t(headerKey)];
  if (target) lines.push(t(scope === 'team' ? 'inviteLineTeam' : 'inviteLineEvent', { target }));
  if (scope === 'day' && day) lines.push(t('inviteLineDay', { day }));
  if (role && (scope !== 'day' || Boolean(directUrl))) lines.push(t('inviteLineRole', { role }));
  if (directUrl) {
    lines.push(t('inviteLineDirectUrl', { url: directUrl }));
    lines.push(t('inviteLinePassphrase', { passphrase }));
    lines.push(t('inviteLineHowDirect', { choice: t(choiceKey) }));
  } else {
    lines.push(t('inviteLineEntryUrl', { url: resolveInviteSiteUrl(options.siteUrl) }));
    lines.push(t('inviteLineHowManual', { choice: t(choiceKey) }));
    lines.push(t('inviteLinePassphrase', { passphrase }));
  }
  return lines.join('\n');
}

export function workspaceFormatDirectoryDateRange(startsAt: string | null, days: readonly string[] | undefined, locale: SupportedLocale): string {
  const t = getWorkspaceTranslator(locale);
  if (days && days.length > 0) {
    const first = days[0].replaceAll('-', '/');
    return days.length === 1 ? first : t('dirDateRangeMulti', { first, count: days.length });
  }
  const ms = startsAt ? Date.parse(startsAt) : Number.NaN;
  return Number.isFinite(ms) ? tokyoDateByLocale[locale].format(new Date(ms)) : t('commonUndated');
}

export function workspaceFormatTokyoDateTime(iso: string | null | undefined, locale: SupportedLocale): string {
  const unset = locale === 'zh-CN' ? '未设定' : getWorkspaceTranslator(locale)('commonNotSetDate');
  if (!iso) return unset;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? tokyoDateTimeByLocale[locale].format(new Date(ms)) : unset;
}

export function workspaceSummarizePortalPriority(
  priorityMode: EventPriorityMode,
  policy: CustomerPortalFieldPolicy,
  style: ResolvedPriorityDisplayStyle | null | undefined,
  locale: SupportedLocale,
): string {
  const t = getWorkspaceTranslator(locale);
  if (priorityMode === 'off') return t('actSumPriorityOff');
  if (policy.priority === 'hidden') {
    const fallback = resolvePriorityDisplayTier('normal', priorityMode, style, locale).label;
    return t('actSumPriorityHidden', { fallback });
  }
  const tiers = resolveEffectivePortalPriorities(priorityMode, policy.allowedPriorities)
    .map(p => resolvePriorityDisplayTier(p, priorityMode, style, locale).label)
    .join('／');
  return t(policy.priority === 'required' ? 'actSumPriorityRequired' : 'actSumPriorityOptional', { tiers });
}

export function workspaceFormatRecordCountsSummary(counts: ActivityRecordCounts | undefined, locale: SupportedLocale): string {
  const t = getWorkspaceTranslator(locale);
  if (!counts) return t('mgmtRecordsUnreadLong');
  if (!counts.hasRecords) return t('mgmtRecordsEmptyLong');
  const parts: string[] = [];
  if (counts.tasks > 0) parts.push(t('mgmtRecordsTasksCount', { count: counts.tasks }));
  if (counts.purchases > 0) parts.push(t('mgmtRecordsPurchasesCount', { count: counts.purchases }));
  if (counts.settlements > 0) parts.push(t('mgmtRecordsSettlementsCount', { count: counts.settlements }));
  return parts.join(' · ');
}

export function workspaceDescribeTeamDirectoryActivity(
  entry: TeamActivityEntry,
  teamRole: TeamRole,
  authorized: EventRow | undefined,
  locale: SupportedLocale,
): TeamDirectoryActivityStatus {
  const t = getWorkspaceTranslator(locale);
  const joinRoleLabel = entry.joinRole ? t('roleEventPrefix', { role: workspaceEventRoleLabel(entry.joinRole, locale) }) : undefined;
  const joinActionLabel = joinRoleLabel ? t('dirJoinAsRole', { roleLabel: joinRoleLabel }) : t('dirJoinEventBtn');
  if (entry.hasFullAccess === false && (authorized || entry.canEnter) && !entry.canJoin) {
    return { statusLabel: t('dirStatusPartialDayOnly'), tone: 'neutral', joinRoleLabel, joinActionLabel, openActionLabel: authorized ? t('dirOpenJoinedDays') : t('dirOpenPreview') };
  }
  if (authorized && !entry.canJoin) {
    const confirmedFull = entry.hasFullAccess === true || isEventManager(authorized.role);
    if (!confirmedFull) {
      return { statusLabel: t('dirStatusJoined'), tone: 'ok', joinRoleLabel, joinActionLabel, openActionLabel: t('dirOpenEvent') };
    }
    const roleLabel = authorized.role ? t('roleEventPrefix', { role: workspaceEventRoleLabel(authorized.role, locale) }) : t('roleParticipant');
    const mismatch = entry.hasFullAccess === true && (teamRole === 'owner' || teamRole === 'admin') && !isEventManager(authorized.role);
    return {
      statusLabel: t('dirStatusJoinedWithRole', { roleLabel }),
      tone: mismatch ? 'warn' : 'ok',
      joinRoleLabel,
      joinActionLabel,
      openActionLabel: t('dirOpenEvent'),
      ...(mismatch ? { hint: t('dirTeamManagerOrdinaryHint', { teamRole: workspaceTeamRoleLabel(teamRole, locale) }) } : {}),
    };
  }
  if (entry.canJoin) {
    const partialDay = Boolean(authorized || entry.canEnter);
    return {
      statusLabel: partialDay
        ? (joinRoleLabel ? t('dirStatusPartialDayCanRole', { roleLabel: joinRoleLabel }) : t('dirStatusPartialDayCanJoin'))
        : (joinRoleLabel ? t('dirStatusNotJoinedCanRole', { roleLabel: joinRoleLabel }) : t('dirStatusNotJoinedCanJoin')),
      tone: 'info',
      joinRoleLabel,
      joinActionLabel: partialDay ? (joinRoleLabel ? t('dirJoinFullWithRole', { roleLabel: joinRoleLabel }) : t('dirJoinFullNoRole')) : joinActionLabel,
      openActionLabel: authorized ? t('dirOpenJoinedDays') : t('dirOpenPreviewShort'),
    };
  }
  if (entry.canEnter) {
    return { statusLabel: t('dirStatusJoined'), tone: 'ok', joinRoleLabel, joinActionLabel, openActionLabel: t('dirOpenPreview') };
  }
  return {
    statusLabel: entry.status === 'archived' ? t('dirStatusNotJoinedArchived') : t('dirStatusNotJoinedBlocked'),
    tone: 'neutral', joinRoleLabel, joinActionLabel, openActionLabel: t('dirOpenPreview'),
  };
}

export function workspaceSummarizePortalDefaults(
  priorityMode: EventPriorityMode,
  defaults: ActivityInitialPortalDefaults,
  locale: SupportedLocale,
) {
  const t = getWorkspaceTranslator(locale);
  const policy = defaults.fieldPolicy;
  const modeText = (m: 'hidden' | 'optional' | 'required') =>
    t(m === 'hidden' ? 'actFieldModeHidden' : m === 'required' ? 'actFieldModeRequired' : 'actFieldModeOptional');
  const actions = [policy.allowAdd ? t('actSumAllowAddOn') : t('actSumAllowAddOff'), policy.allowRemove ? t('actSumAllowRemoveOn') : t('actSumAllowRemoveOff')];
  const fields = [
    t('actSumFieldModePair', { field: t('actFieldRefPrice'), mode: modeText(policy.referenceUnitPriceMinor) }),
    t('actSumFieldModePair', { field: t('actFieldMaxPrice'), mode: modeText(policy.maxUnitPriceMinor) }),
    t('actSumFieldModePair', { field: t('actSumNoteShort'), mode: modeText(policy.note) }),
  ];
  const labels = STANDARD_PRIORITY_DISPLAY_LABELS[locale];
  const tiers = resolveEffectivePortalPriorities(priorityMode, policy.allowedPriorities).map(p => labels[p]).join('／');
  let priorityPolicySummary: string;
  if (priorityMode === 'off') priorityPolicySummary = t('actSumPriorityOff');
  else if (policy.priority === 'hidden') priorityPolicySummary = t('actSumPriorityHidden', { fallback: labels.normal });
  else priorityPolicySummary = t(policy.priority === 'required' ? 'actSumPriorityRequired' : 'actSumPriorityOptional', { tiers });
  return {
    priorityModeLabel: workspacePriorityModeLabel(priorityMode, locale),
    accessModeLabel: defaults.defaultAccessMode === 'editable' ? t('actPortalAccessEditable') : t('actPortalAccessReadOnly'),
    expiryLabel: defaults.defaultExpiryDays === null ? t('actPortalExpiryNone') : t('actSumExpiryDays', { days: defaults.defaultExpiryDays }),
    realtimeImportLabel: defaults.allowRealtimeImport ? t('commonEnabled') : t('actSumRealtimeOff'),
    cutoffLockedLabel: defaults.cutoffLocked ? t('actSumCutoffOn') : t('actSumCutoffOff'),
    priorityPolicySummary,
    fieldPolicySummary: `${actions.join('／')} · ${fields.join(' · ')}`,
  };
}
