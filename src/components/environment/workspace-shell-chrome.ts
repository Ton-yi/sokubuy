import { CalendarDays, FolderTree, LayoutDashboard, MapPin, Palette, Smartphone, UserRound, Users, Zap } from 'lucide-react';
import type { AppearanceTheme } from '../../lib/appearance.ts';
import type { EventRow, TeamRow, WorkspaceSelection } from '../../lib/workspace-selection.ts';
import { getLocale, type SupportedLocale } from '../../i18n/index.ts';
import {
  getWorkspaceTranslator,
  workspaceActivityStatusLabel,
  workspaceAppearanceThemeMeta,
  workspaceTeamRoleLabel,
} from '../../i18n/workspace.ts';
import type { EventMapLocation } from '../../lib/event-maps.ts';
import {
  formatShellDayShortDate,
  selectSidebarSwitcherEvents,
  selectSidebarSwitcherTeams,
  shouldShowEventTopbarDays,
  type EventFieldEntryResolution,
  type EventWorkspaceSection,
  type PersonalWorkspaceSection,
  type TeamWorkspaceSection,
  type WorkspaceScope,
} from '../../lib/workspace-shell.ts';
import type {
  WorkspaceShellBreadcrumbItem,
  WorkspaceShellContextFooterAction,
  WorkspaceShellContextGroup,
  WorkspaceShellDayOption,
  WorkspaceShellNavItem,
  WorkspaceShellPrimaryCta,
} from '../WorkspaceShell.tsx';
import { workspaceTeamLabel } from './environment-helpers.ts';

/** Event sections rendered by the account / workspace page itself (tasks and reconciliation have their own page). */
export type EnvironmentEventSection = Exclude<EventWorkspaceSection, 'tasks' | 'reconciliation'>;

export type ScopeNavigation = {
  sectionLabel: string;
  items: WorkspaceShellNavItem[];
  secondaryLabel?: string;
  secondaryItems?: WorkspaceShellNavItem[];
};

export type WorkspaceTopbarDays = { label?: string; options: readonly WorkspaceShellDayOption[]; undatedLabel?: string };

/** Where the sidebar switcher's 查看全部目录 footer leads: the personal profile directory or the team activity directory. */
export type ContextDirectoryTarget = 'personal' | 'team';

export const VIEW_ALL_DIRECTORY_LABEL = '查看全部目录';

/**
 * Context entity picker options (Base UI Menu in left sidebar). Lists are capped to
 * `SIDEBAR_CONTEXT_LIMIT` and archived activities are omitted; whenever anything was left out a
 * 查看全部目录 footer action points to the full directory.
 */
export function buildContextGroups({ activeScope, teams, events, userFormalTeams, selectedTeam, selectedEvent, selectedEvents, onOpenWorkspace, onViewAllDirectory, locale = getLocale() }: {
  activeScope: WorkspaceScope;
  teams: readonly TeamRow[];
  events: readonly EventRow[];
  userFormalTeams: readonly TeamRow[];
  selectedTeam: TeamRow | undefined;
  selectedEvent: EventRow | undefined;
  selectedEvents: readonly EventRow[];
  onOpenWorkspace: (location: WorkspaceSelection) => void;
  onViewAllDirectory?: (target: ContextDirectoryTarget) => void;
  locale?: SupportedLocale;
}): { groups: WorkspaceShellContextGroup[]; footerAction?: WorkspaceShellContextFooterAction } {
  const t = getWorkspaceTranslator(locale);
  const contextGroups: WorkspaceShellContextGroup[] = [];
  let eventsTruncated = false;
  let teamsTruncated = false;
  const switcherEvents = (rows: readonly EventRow[]) => {
    const result = selectSidebarSwitcherEvents(rows, { selectedEventId: selectedEvent?.id });
    if (result.hasMore) eventsTruncated = true;
    return result.items;
  };
  const switcherTeams = (rows: readonly TeamRow[], selectedTeamId?: string) => {
    const result = selectSidebarSwitcherTeams(rows, { selectedTeamId });
    if (result.hasMore) teamsTruncated = true;
    return result.items;
  };
  if (activeScope === 'event') {
    contextGroups.push({
      label: t('shellContextGroupJoinedEvents'),
      options: switcherEvents(events).map(activity => {
        const hostTeam = teams.find(team => team.id === activity.team_id);
        return {
          id: `event:${activity.id}`,
          label: activity.name,
          meta: hostTeam?.name,
          badge: workspaceActivityStatusLabel(activity.status, locale),
          badgeTone: activity.status === 'active' ? 'ok' : 'info',
          selected: activity.id === selectedEvent?.id,
          onSelect: () => onOpenWorkspace({ teamId: activity.team_id, eventId: activity.id }),
        };
      }),
    });
    if (userFormalTeams.length > 0) {
      contextGroups.push({
        label: t('shellContextGroupSwitchTeam'),
        options: switcherTeams(userFormalTeams).map(team => ({
          id: `team:${team.id}`,
          label: team.name,
          badge: workspaceTeamRoleLabel(team.role, locale),
          badgeTone: 'neutral',
          selected: false,
          onSelect: () => onOpenWorkspace({ teamId: team.id, eventId: null }),
        })),
      });
    }
  } else if (activeScope === 'team') {
    contextGroups.push({
      label: t('shellContextGroupMyTeams'),
      options: switcherTeams(userFormalTeams, selectedTeam?.id).map(team => ({
        id: `team:${team.id}`,
        label: team.name,
        badge: workspaceTeamRoleLabel(team.role, locale),
        badgeTone: 'neutral',
        selected: team.id === selectedTeam?.id,
        onSelect: () => onOpenWorkspace({ teamId: team.id, eventId: null }),
      })),
    });
    if (selectedEvents.length > 0) {
      contextGroups.push({
        label: t('shellContextGroupCurrentTeamEvents'),
        options: switcherEvents(selectedEvents).map(activity => ({
          id: `event:${activity.id}`,
          label: activity.name,
          badge: workspaceActivityStatusLabel(activity.status, locale),
          badgeTone: activity.status === 'active' ? 'ok' : 'info',
          selected: false,
          onSelect: () => onOpenWorkspace({ teamId: activity.team_id, eventId: activity.id }),
        })),
      });
    }
  } else {
    if (userFormalTeams.length > 0) {
      contextGroups.push({
        label: t('shellContextGroupMyTeams'),
        options: switcherTeams(userFormalTeams).map(team => ({
          id: `team:${team.id}`,
          label: team.name,
          badge: workspaceTeamRoleLabel(team.role, locale),
          badgeTone: 'neutral',
          onSelect: () => onOpenWorkspace({ teamId: team.id, eventId: null }),
        })),
      });
    }
    if (events.length > 0) {
      contextGroups.push({
        label: t('shellContextGroupJoinedEvents'),
        options: switcherEvents(events).map(activity => ({
          id: `event:${activity.id}`,
          label: activity.name,
          meta: teams.find(team => team.id === activity.team_id)?.name,
          badge: workspaceActivityStatusLabel(activity.status, locale),
          badgeTone: activity.status === 'active' ? 'ok' : 'info',
          onSelect: () => onOpenWorkspace({ teamId: activity.team_id, eventId: activity.id }),
        })),
      });
    }
  }
  if (!onViewAllDirectory || (!eventsTruncated && !teamsTruncated)) return { groups: contextGroups };
  // Team scope: overflowing team activities open the team directory; a long team list opens the profile directory.
  const target: ContextDirectoryTarget = activeScope === 'team' && selectedTeam && eventsTruncated ? 'team' : 'personal';
  return {
    groups: contextGroups,
    footerAction: { label: t('shellViewAllDirectory'), onSelect: () => onViewAllDirectory(target) },
  };
}

/** Eyebrow and title of the sidebar context picker. */
export function resolveContextHeading({ managementOnly, activeScope, selectedTeam, selectedEvent, userDisplayName, locale = getLocale() }: {
  managementOnly: boolean;
  activeScope: WorkspaceScope;
  selectedTeam: TeamRow | undefined;
  selectedEvent: EventRow | undefined;
  userDisplayName: string;
  locale?: SupportedLocale;
}) {
  const t = getWorkspaceTranslator(locale);
  const eyebrow = managementOnly
    ? t('shellEyebrowMapTools')
    : activeScope === 'event'
      ? selectedTeam && selectedEvent
        ? `${selectedTeam.name} · ${workspaceActivityStatusLabel(selectedEvent.status, locale)}`
        : selectedTeam
          ? t('shellEyebrowEventPreview', { teamName: selectedTeam.name })
          : t('shellEyebrowEventWorkspace')
      : activeScope === 'team'
        ? selectedTeam
          ? t('shellEyebrowTeamWorkspaceNamed', { roleLabel: workspaceTeamLabel(selectedTeam, locale) })
          : t('shellEyebrowTeamWorkspace')
        : t('shellEyebrowPersonalHome');

  const title = managementOnly
    ? selectedEvent?.name ?? selectedTeam?.name ?? t('shellTitleMapTemplates')
    : activeScope === 'event'
      ? selectedEvent?.name ?? t('shellTitleEventPreview')
      : activeScope === 'team'
        ? selectedTeam?.name ?? t('shellTitleSelectTeam')
        : userDisplayName;

  return { eyebrow, title };
}

/** Prominent sidebar primary CTA: "进入现场" in event scope. */
export function buildFieldEntryCta({ managementOnly, activeScope, selectedTeam, selectedEvent, shellMaps, fieldEntry, fieldDayNumber, busy, onEventField, onOpenMaps, locale = getLocale() }: {
  managementOnly: boolean;
  activeScope: WorkspaceScope;
  selectedTeam: TeamRow | undefined;
  selectedEvent: EventRow | undefined;
  shellMaps: { status: 'loading' | 'ready' | 'error' } | null;
  fieldEntry: EventFieldEntryResolution;
  fieldDayNumber: number | undefined;
  busy: boolean;
  onEventField: (location: EventMapLocation) => void;
  onOpenMaps: () => void;
  locale?: SupportedLocale;
}): WorkspaceShellPrimaryCta | undefined {
  if (managementOnly || !selectedTeam || !selectedEvent || activeScope !== 'event') return undefined;
  const t = getWorkspaceTranslator(locale);
  const mapsLoading = !shellMaps || shellMaps.status === 'loading';
  if (mapsLoading) {
    return {
      title: t('shellCtaEnterField'),
      subtitle: t('shellCtaLoadingDayMap'),
      icon: Zap,
      live: false,
      disabled: true,
      onClick: () => {},
    };
  }
  if (fieldEntry.map) {
    const targetMap = fieldEntry.map;
    const dayPrefix = fieldDayNumber ? t('shellCtaDayPrefix', { number: fieldDayNumber }) : '';
    const hallLabel = targetMap.hall?.name || targetMap.name;
    return {
      title: t('shellCtaEnterField'),
      subtitle: `${dayPrefix}${hallLabel}`,
      icon: Zap,
      live: true,
      disabled: busy,
      onClick: () => onEventField({ teamId: selectedTeam.id, eventId: selectedEvent.id, mapId: targetMap.id }),
    };
  }
  return {
    title: t('shellCtaEnterField'),
    subtitle: fieldDayNumber ? t('shellCtaDayUnmapped', { number: fieldDayNumber }) : t('shellCtaApplyMapTemplate'),
    icon: Zap,
    live: false,
    disabled: busy,
    onClick: onOpenMaps,
  };
}

/**
 * Primary navigation for every scope except a fully opened activity (whose section list stays in
 * `EnvironmentPage` next to the section renderers it drives).
 */
export function buildScopeNavigation({
  managementOnly, activeScope, selectedTeam, selectedEvents, events, teamMapsTeamId, teamSection, personalSection,
  appearanceTheme, canSwitchSection, onProfile, onOpenWorkspace, openTeamSection, setPersonalSection, onDemo, onNavigateOverview,
  locale = getLocale(),
}: {
  managementOnly: boolean;
  activeScope: WorkspaceScope;
  selectedTeam: TeamRow | undefined;
  selectedEvents: readonly EventRow[];
  events: readonly EventRow[];
  teamMapsTeamId: string | undefined;
  teamSection: Exclude<TeamWorkspaceSection, 'maps'>;
  personalSection: PersonalWorkspaceSection;
  appearanceTheme: AppearanceTheme;
  canSwitchSection: boolean;
  onProfile: () => void;
  onOpenWorkspace: (location: WorkspaceSelection) => void;
  openTeamSection: (section: TeamWorkspaceSection) => void;
  setPersonalSection: (section: PersonalWorkspaceSection) => void;
  onDemo: () => void;
  onNavigateOverview: () => void;
  locale?: SupportedLocale;
}): ScopeNavigation {
  const t = getWorkspaceTranslator(locale);
  if (managementOnly) {
    return {
      sectionLabel: t('shellNavSectionMapTools'),
      items: [
        {
          id: 'legacy-maps',
          label: t('shellTitleMapTemplates'),
          icon: MapPin,
          active: true,
          onSelect: () => {},
        },
        {
          id: 'back-profile',
          label: t('shellNavBackToProfile'),
          icon: UserRound,
          active: false,
          disabled: !canSwitchSection,
          onSelect: onProfile,
        },
      ],
    };
  }
  if (activeScope === 'event') {
    return {
      sectionLabel: t('shellNavSectionEventPreview'),
      items: [
        {
          id: 'event-preview',
          label: t('shellNavEventPreviewInfo'),
          icon: CalendarDays,
          active: true,
          onSelect: () => {},
        },
        ...(selectedTeam && selectedTeam.membershipKind === 'member'
          ? [
            {
              id: 'back-team',
              label: t('shellNavBackToTeamDirectory'),
              icon: Users,
              active: false,
              disabled: !canSwitchSection,
              onSelect: () => onOpenWorkspace({ teamId: selectedTeam.id, eventId: null }),
            },
          ]
          : []),
      ],
    };
  }
  if (activeScope === 'team' && selectedTeam) {
    return {
      sectionLabel: t('shellNavSectionTeamManage'),
      items: [
        {
          id: 'team-events',
          label: t('shellNavTeamEvents'),
          icon: CalendarDays,
          badge: selectedEvents.length > 0 ? String(selectedEvents.length) : undefined,
          active: !teamMapsTeamId && teamSection === 'events',
          disabled: !canSwitchSection,
          onSelect: () => openTeamSection('events'),
        },
        {
          id: 'team-maps',
          label: t('shellNavTeamMaps'),
          icon: MapPin,
          active: Boolean(teamMapsTeamId),
          disabled: !canSwitchSection,
          onSelect: () => openTeamSection('maps'),
        },
        {
          id: 'team-members',
          label: t('shellNavTeamMembers'),
          icon: Users,
          active: !teamMapsTeamId && teamSection === 'members',
          disabled: !canSwitchSection,
          onSelect: () => openTeamSection('members'),
        },
      ],
    };
  }
  return {
    sectionLabel: t('shellNavSectionPersonal'),
    items: [
      {
        id: 'personal-home',
        label: t('shellNavPersonalProfile'),
        icon: UserRound,
        active: personalSection === 'home',
        disabled: !canSwitchSection,
        onSelect: () => setPersonalSection('home'),
      },
      {
        id: 'personal-events',
        label: t('shellNavPersonalEvents'),
        icon: FolderTree,
        badge: events.length > 0 ? t('shellNavEventCountBadge', { count: events.length }) : undefined,
        active: personalSection === 'events',
        disabled: !canSwitchSection,
        onSelect: () => setPersonalSection('events'),
      },
      {
        id: 'personal-appearance',
        label: t('shellNavAppearance'),
        icon: Palette,
        badge: workspaceAppearanceThemeMeta(appearanceTheme, locale).label,
        badgeTone: 'accent',
        active: personalSection === 'appearance',
        disabled: !canSwitchSection,
        onSelect: () => setPersonalSection('appearance'),
      },
    ],
    secondaryLabel: t('shellNavSectionPractice'),
    secondaryItems: [
      {
        id: 'quick-demo',
        label: t('shellNavFieldRehearsal'),
        icon: Smartphone,
        active: false,
        disabled: !canSwitchSection,
        onSelect: onDemo,
      },
      {
        id: 'quick-overview',
        label: t('shellNavSystemOverview'),
        icon: LayoutDashboard,
        active: false,
        disabled: !canSwitchSection,
        onSelect: onNavigateOverview,
      },
    ],
  };
}

/** Topbar breadcrumbs. */
export function buildBreadcrumbs({
  showingSuperAdmin, managementOnly, activeScope, selectedTeam, selectedEvent, taskManagement, eventSection, activeNavLabel,
  onLeaveSuperAdmin, onProfile, onOpenWorkspace, onOpenEventMaps, locale = getLocale(),
}: {
  showingSuperAdmin: boolean;
  managementOnly: boolean;
  activeScope: WorkspaceScope;
  selectedTeam: TeamRow | undefined;
  selectedEvent: EventRow | undefined;
  taskManagement: boolean;
  eventSection: EnvironmentEventSection;
  activeNavLabel: string;
  onLeaveSuperAdmin: () => void;
  onProfile: () => void;
  onOpenWorkspace: (location: WorkspaceSelection) => void;
  onOpenEventMaps: () => void;
  locale?: SupportedLocale;
}): WorkspaceShellBreadcrumbItem[] {
  const t = getWorkspaceTranslator(locale);
  const breadcrumbs: WorkspaceShellBreadcrumbItem[] = [];
  if (showingSuperAdmin) {
    breadcrumbs.push({ label: 'ソクバイ', onClick: onLeaveSuperAdmin });
    breadcrumbs.push({ label: t('shellNavSuperAdmin') });
  } else if (managementOnly) {
    breadcrumbs.push({ label: 'ソクバイ', onClick: onProfile });
    breadcrumbs.push({ label: t('shellTitleMapTemplates') });
  } else if (activeScope === 'event') {
    if (selectedTeam) {
      breadcrumbs.push({
        label: selectedTeam.name,
        onClick:
          selectedTeam.membershipKind === 'member'
            ? () => onOpenWorkspace({ teamId: selectedTeam.id, eventId: null })
            : undefined,
      });
    }
    if (selectedEvent) {
      breadcrumbs.push({
        label: selectedEvent.name,
        onClick: taskManagement || eventSection === 'portal' ? onOpenEventMaps : undefined,
      });
    }
    breadcrumbs.push({ label: activeNavLabel });
  } else if (activeScope === 'team') {
    breadcrumbs.push({ label: t('shellBreadcrumbProfile'), onClick: onProfile });
    if (selectedTeam) breadcrumbs.push({ label: selectedTeam.name });
    breadcrumbs.push({ label: activeNavLabel });
  } else {
    breadcrumbs.push({ label: 'ソクバイ' });
    breadcrumbs.push({ label: activeNavLabel });
  }
  return breadcrumbs;
}

/** Global multi-day linked switcher in the topbar (event scope). */
export function buildTopbarDays({
  showingSuperAdmin, managementOnly, hasSelectedEvent, activeScope, taskManagement, eventSection, numberedDays,
  taskDayFilter, activeEventDay, busy, calendarDisabled, undated, onSelectDay, locale = getLocale(),
}: {
  showingSuperAdmin: boolean;
  managementOnly: boolean;
  hasSelectedEvent: boolean;
  activeScope: WorkspaceScope;
  taskManagement: boolean;
  eventSection: EnvironmentEventSection;
  numberedDays: readonly { date: string; number: number }[];
  taskDayFilter: string;
  activeEventDay: string | null;
  busy: boolean;
  calendarDisabled: boolean;
  undated: boolean;
  onSelectDay: (date: string) => void;
  locale?: SupportedLocale;
}): WorkspaceTopbarDays | undefined {
  if (showingSuperAdmin || !shouldShowEventTopbarDays({ managementOnly, hasSelectedEvent, activeScope, taskManagement, eventSection })) {
    return undefined;
  }
  const t = getWorkspaceTranslator(locale);
  if (taskManagement && numberedDays.length > 0) {
    return {
      label: t('shellDaysSwitcherAria'),
      options: [
        {
          id: 'all',
          label: t('commonAll'),
          active: !taskDayFilter,
          disabled: busy,
          onSelect: () => onSelectDay('all'),
        },
        ...numberedDays.map(option => ({
          id: option.date,
          label: t('shellDayNumbered', { number: option.number }),
          dateLabel: formatShellDayShortDate(option.date),
          active: taskDayFilter === option.date,
          disabled: busy,
          onSelect: () => onSelectDay(option.date),
        })),
      ],
    };
  }
  if (!taskManagement && numberedDays.length > 0) {
    return {
      label: t('shellDaysSwitcherAria'),
      options: numberedDays.map(option => ({
        id: option.date,
        label: t('shellDayNumbered', { number: option.number }),
        dateLabel: formatShellDayShortDate(option.date),
        active: activeEventDay === option.date,
        disabled: busy || calendarDisabled,
        onSelect: () => onSelectDay(option.date),
      })),
    };
  }
  if (undated) {
    return {
      options: [],
      undatedLabel: t('shellDayUndatedLabel'),
    };
  }
  return undefined;
}

/** While the platform admin console is open, sidebar entries first close it and nothing reads as selected. */
export function leaveSuperAdminOnSelect(items: readonly WorkspaceShellNavItem[], close: () => void): WorkspaceShellNavItem[] {
  return items.map(item => ({
    ...item,
    active: false,
    onSelect: () => {
      close();
      item.onSelect();
    },
  }));
}

export function leaveSuperAdminOnContextSelect(groups: readonly WorkspaceShellContextGroup[], close: () => void): WorkspaceShellContextGroup[] {
  return groups.map(group => ({
    ...group,
    options: group.options.map(option => ({
      ...option,
      selected: false,
      onSelect: () => {
        close();
        option.onSelect();
      },
    })),
  }));
}
