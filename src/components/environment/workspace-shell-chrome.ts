import { CalendarDays, FolderTree, LayoutDashboard, MapPin, Palette, Smartphone, UserRound, Users, Zap } from 'lucide-react';
import { activityStatusLabel } from '../../lib/activity-lifecycle.ts';
import { APPEARANCE_THEME_META, type AppearanceTheme } from '../../lib/appearance.ts';
import { teamRoleLabels, type EventRow, type TeamRow, type WorkspaceSelection } from '../../lib/workspace-selection.ts';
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
export function buildContextGroups({ activeScope, teams, events, userFormalTeams, selectedTeam, selectedEvent, selectedEvents, onOpenWorkspace, onViewAllDirectory }: {
  activeScope: WorkspaceScope;
  teams: readonly TeamRow[];
  events: readonly EventRow[];
  userFormalTeams: readonly TeamRow[];
  selectedTeam: TeamRow | undefined;
  selectedEvent: EventRow | undefined;
  selectedEvents: readonly EventRow[];
  onOpenWorkspace: (location: WorkspaceSelection) => void;
  onViewAllDirectory?: (target: ContextDirectoryTarget) => void;
}): { groups: WorkspaceShellContextGroup[]; footerAction?: WorkspaceShellContextFooterAction } {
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
      label: '已加入的活动',
      options: switcherEvents(events).map(activity => {
        const hostTeam = teams.find(team => team.id === activity.team_id);
        return {
          id: `event:${activity.id}`,
          label: activity.name,
          meta: hostTeam?.name,
          badge: activityStatusLabel(activity.status),
          badgeTone: activity.status === 'active' ? 'ok' : 'info',
          selected: activity.id === selectedEvent?.id,
          onSelect: () => onOpenWorkspace({ teamId: activity.team_id, eventId: activity.id }),
        };
      }),
    });
    if (userFormalTeams.length > 0) {
      contextGroups.push({
        label: '切换团队',
        options: switcherTeams(userFormalTeams).map(team => ({
          id: `team:${team.id}`,
          label: team.name,
          badge: teamRoleLabels[team.role],
          badgeTone: 'neutral',
          selected: false,
          onSelect: () => onOpenWorkspace({ teamId: team.id, eventId: null }),
        })),
      });
    }
  } else if (activeScope === 'team') {
    contextGroups.push({
      label: '我的团队',
      options: switcherTeams(userFormalTeams, selectedTeam?.id).map(team => ({
        id: `team:${team.id}`,
        label: team.name,
        badge: teamRoleLabels[team.role],
        badgeTone: 'neutral',
        selected: team.id === selectedTeam?.id,
        onSelect: () => onOpenWorkspace({ teamId: team.id, eventId: null }),
      })),
    });
    if (selectedEvents.length > 0) {
      contextGroups.push({
        label: '当前团队活动',
        options: switcherEvents(selectedEvents).map(activity => ({
          id: `event:${activity.id}`,
          label: activity.name,
          badge: activityStatusLabel(activity.status),
          badgeTone: activity.status === 'active' ? 'ok' : 'info',
          selected: false,
          onSelect: () => onOpenWorkspace({ teamId: activity.team_id, eventId: activity.id }),
        })),
      });
    }
  } else {
    if (userFormalTeams.length > 0) {
      contextGroups.push({
        label: '我的团队',
        options: switcherTeams(userFormalTeams).map(team => ({
          id: `team:${team.id}`,
          label: team.name,
          badge: teamRoleLabels[team.role],
          badgeTone: 'neutral',
          onSelect: () => onOpenWorkspace({ teamId: team.id, eventId: null }),
        })),
      });
    }
    if (events.length > 0) {
      contextGroups.push({
        label: '已加入的活动',
        options: switcherEvents(events).map(activity => ({
          id: `event:${activity.id}`,
          label: activity.name,
          meta: teams.find(team => team.id === activity.team_id)?.name,
          badge: activityStatusLabel(activity.status),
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
    footerAction: { label: VIEW_ALL_DIRECTORY_LABEL, onSelect: () => onViewAllDirectory(target) },
  };
}

/** Eyebrow and title of the sidebar context picker. */
export function resolveContextHeading({ managementOnly, activeScope, selectedTeam, selectedEvent, userDisplayName }: {
  managementOnly: boolean;
  activeScope: WorkspaceScope;
  selectedTeam: TeamRow | undefined;
  selectedEvent: EventRow | undefined;
  userDisplayName: string;
}) {
  const eyebrow = managementOnly
    ? '跨活动地图工具'
    : activeScope === 'event'
      ? selectedTeam && selectedEvent
        ? `${selectedTeam.name} · ${activityStatusLabel(selectedEvent.status)}`
        : selectedTeam
          ? `${selectedTeam.name} · 活动预览`
          : '活动工作区'
      : activeScope === 'team'
        ? selectedTeam
          ? `团队工作区 · ${workspaceTeamLabel(selectedTeam)}`
          : '团队工作区'
        : '个人工作台 · 跨团队视角';

  const title = managementOnly
    ? selectedEvent?.name ?? selectedTeam?.name ?? '地图与模板'
    : activeScope === 'event'
      ? selectedEvent?.name ?? '活动预览'
      : activeScope === 'team'
        ? selectedTeam?.name ?? '选择团队'
        : userDisplayName;

  return { eyebrow, title };
}

/** Prominent sidebar primary CTA: "进入现场" in event scope. */
export function buildFieldEntryCta({ managementOnly, activeScope, selectedTeam, selectedEvent, shellMaps, fieldEntry, fieldDayNumber, busy, onEventField, onOpenMaps }: {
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
}): WorkspaceShellPrimaryCta | undefined {
  if (managementOnly || !selectedTeam || !selectedEvent || activeScope !== 'event') return undefined;
  const mapsLoading = !shellMaps || shellMaps.status === 'loading';
  if (mapsLoading) {
    return {
      title: '进入现场',
      subtitle: '正在读取当天地图…',
      icon: Zap,
      live: false,
      disabled: true,
      onClick: () => {},
    };
  }
  if (fieldEntry.map) {
    const targetMap = fieldEntry.map;
    const dayPrefix = fieldDayNumber ? `第 ${fieldDayNumber} 天 · ` : '';
    const hallLabel = targetMap.hall?.name || targetMap.name;
    return {
      title: '进入现场',
      subtitle: `${dayPrefix}${hallLabel}`,
      icon: Zap,
      live: true,
      disabled: busy,
      onClick: () => onEventField({ teamId: selectedTeam.id, eventId: selectedEvent.id, mapId: targetMap.id }),
    };
  }
  return {
    title: '进入现场',
    subtitle: fieldDayNumber ? `第 ${fieldDayNumber} 天未套用地图` : '前往活动地图套用模板',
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
}): ScopeNavigation {
  if (managementOnly) {
    return {
      sectionLabel: '地图工具',
      items: [
        {
          id: 'legacy-maps',
          label: '地图与模板',
          icon: MapPin,
          active: true,
          onSelect: () => {},
        },
        {
          id: 'back-profile',
          label: '返回个人档案',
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
      sectionLabel: '活动预览',
      items: [
        {
          id: 'event-preview',
          label: '活动信息预览',
          icon: CalendarDays,
          active: true,
          onSelect: () => {},
        },
        ...(selectedTeam && selectedTeam.membershipKind === 'member'
          ? [
            {
              id: 'back-team',
              label: '返回团队目录',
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
      sectionLabel: '团队管理',
      items: [
        {
          id: 'team-events',
          label: '团队活动目录',
          icon: CalendarDays,
          badge: selectedEvents.length > 0 ? String(selectedEvents.length) : undefined,
          active: !teamMapsTeamId && teamSection === 'events',
          disabled: !canSwitchSection,
          onSelect: () => openTeamSection('events'),
        },
        {
          id: 'team-maps',
          label: '可复用地图模板库',
          icon: MapPin,
          active: Boolean(teamMapsTeamId),
          disabled: !canSwitchSection,
          onSelect: () => openTeamSection('maps'),
        },
        {
          id: 'team-members',
          label: '正式成员与合言葉',
          icon: Users,
          active: !teamMapsTeamId && teamSection === 'members',
          disabled: !canSwitchSection,
          onSelect: () => openTeamSection('members'),
        },
      ],
    };
  }
  return {
    sectionLabel: '个人区',
    items: [
      {
        id: 'personal-home',
        label: '个人档案与主页',
        icon: UserRound,
        active: personalSection === 'home',
        disabled: !canSwitchSection,
        onSelect: () => setPersonalSection('home'),
      },
      {
        id: 'personal-events',
        label: '全部活动与文件夹',
        icon: FolderTree,
        badge: events.length > 0 ? `${events.length}场` : undefined,
        active: personalSection === 'events',
        disabled: !canSwitchSection,
        onSelect: () => setPersonalSection('events'),
      },
      {
        id: 'personal-appearance',
        label: '外观与本机偏好',
        icon: Palette,
        badge: APPEARANCE_THEME_META[appearanceTheme].label,
        badgeTone: 'accent',
        active: personalSection === 'appearance',
        disabled: !canSwitchSection,
        onSelect: () => setPersonalSection('appearance'),
      },
    ],
    secondaryLabel: '演练与说明',
    secondaryItems: [
      {
        id: 'quick-demo',
        label: '手机现场演练',
        icon: Smartphone,
        active: false,
        disabled: !canSwitchSection,
        onSelect: onDemo,
      },
      {
        id: 'quick-overview',
        label: '系统说明与工具',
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
  onLeaveSuperAdmin, onProfile, onOpenWorkspace, onOpenEventMaps,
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
}): WorkspaceShellBreadcrumbItem[] {
  const breadcrumbs: WorkspaceShellBreadcrumbItem[] = [];
  if (showingSuperAdmin) {
    breadcrumbs.push({ label: 'ソクバイ', onClick: onLeaveSuperAdmin });
    breadcrumbs.push({ label: '平台超管' });
  } else if (managementOnly) {
    breadcrumbs.push({ label: 'ソクバイ', onClick: onProfile });
    breadcrumbs.push({ label: '地图与模板' });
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
    breadcrumbs.push({ label: '个人档案', onClick: onProfile });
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
  taskDayFilter, activeEventDay, busy, calendarDisabled, undated, onSelectDay,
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
}): WorkspaceTopbarDays | undefined {
  if (showingSuperAdmin || !shouldShowEventTopbarDays({ managementOnly, hasSelectedEvent, activeScope, taskManagement, eventSection })) {
    return undefined;
  }
  if (taskManagement && numberedDays.length > 0) {
    return {
      label: '全域活动日程切换',
      options: [
        {
          id: 'all',
          label: '全部',
          active: !taskDayFilter,
          disabled: busy,
          onSelect: () => onSelectDay('all'),
        },
        ...numberedDays.map(option => ({
          id: option.date,
          label: `第 ${option.number} 天`,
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
      label: '全域活动日程切换',
      options: numberedDays.map(option => ({
        id: option.date,
        label: `第 ${option.number} 天`,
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
      undatedLabel: '第 1 天 · 日期待定',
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
