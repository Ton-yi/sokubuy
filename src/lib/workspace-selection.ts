import { readEventPreferences, type EventPreferences } from './event-preferences.ts';
import { DEFAULT_EVENT_PRIORITY_MODE, type EventPriorityMode, type ResolvedPriorityDisplayStyle } from '../domain/priority.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadMyAccessSpaces, type MyAccessSpaces } from './access-passphrases.ts';
import type { TeamProfileSummary } from './team-profile.ts';
import { cloneDualAspectBannerCrop, type DualAspectBannerCrop } from './dual-aspect-crop.ts';
export type TeamRole = 'owner' | 'admin' | 'member' | 'guest';
export type EventRole = 'owner' | 'lead' | 'runner' | 'viewer';
export const teamRoleLabels: Record<TeamRole, string> = { owner: '拥有者', admin: '管理者', member: '一般者', guest: '一般者' };
export const eventRoleLabels: Record<EventRole, string> = { owner: '拥有者', lead: '管理者', runner: '一般者', viewer: '一般者' };

export function isEventRole(value: unknown): value is EventRole {
  return value === 'owner' || value === 'lead' || value === 'runner' || value === 'viewer';
}

export function isEventManager(role: EventRole | null | undefined): boolean {
  return role === 'owner' || role === 'lead';
}

export function initialEventRole(teamRole: TeamRole): EventRole {
  return teamRole === 'owner' ? 'owner' : teamRole === 'admin' ? 'lead' : 'runner';
}
export interface TeamRow extends Partial<TeamProfileSummary> { id: string; name: string; role: TeamRole; membershipKind?: 'member' | 'event_guest' }
export interface EventRow extends Partial<EventPreferences> {
  priorityMode?: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  id: string;
  team_id: string;
  name: string;
  slug?: string | null;
  teamSlug?: string | null;
  status: string;
  storedStatus?: string;
  starts_at: string | null;
  effectiveStartsAt?: string | null;
  effectiveEndsAt?: string | null;
  role: EventRole | null;
  isGuest?: boolean;
  privacy?: 'low' | 'high';
  canViewMemberProfiles?: boolean;
  bannerPath?: string | null;
  bannerCrop?: DualAspectBannerCrop | null;
  officialUrl?: string | null;
  searchKeywords?: string | null;
  joinedAt?: string | null;
  days?: string[];
  venueNames?: string[];
  hallCount?: number;
  taskCount?: number;
}
export interface WorkspaceSelection { teamId: string; eventId: string | null }

export type EventSectionScope = {
  userId: string | null; teamId: string | null; eventId: string | null; managementOnly: boolean;
};

/** A reload may temporarily clear both the verified user and the event rows. */
export function eventSectionChanged(previous: EventSectionScope | null, next: EventSectionScope, loading: boolean) {
  if (!previous) return true;
  if (previous.managementOnly !== next.managementOnly) return true;
  if (loading && (!next.userId || !next.eventId) && (!next.userId || previous.userId === next.userId)) return false;
  return previous.userId !== next.userId || previous.teamId !== next.teamId || previous.eventId !== next.eventId;
}
interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const safeLangQuerySuffix = /\?lang=[a-zA-Z0-9_-]{2,16}$/;

export function workspaceRoute(hash: string): WorkspaceSelection | undefined {
  if (!hash.startsWith('#')) return;
  const cleaned = hash.replace(safeLangQuerySuffix, '');
  const [section, teamId, eventId, ...extra] = cleaned.slice(1).split('/');
  if (extra.length || !teamId || !uuid.test(teamId)) return;
  if (section === 'team' && eventId === undefined) return { teamId: teamId.toLowerCase(), eventId: null };
  if (section === 'event' && eventId && uuid.test(eventId)) return { teamId: teamId.toLowerCase(), eventId: eventId.toLowerCase() };
}

export function workspaceHash(selection: WorkspaceSelection): string {
  return selection.eventId ? `#event/${selection.teamId}/${selection.eventId}` : `#team/${selection.teamId}`;
}
export function workspaceSelectionKey(projectRef: string, userId: string): string {
  if (!/^[a-z0-9]{20}$/.test(projectRef) || !uuid.test(userId)) throw new Error('活动选择的账号范围无效。');
  return `stallrun-workspace-selection.v1:${projectRef}:${userId}`;
}
export function readWorkspaceSelection(storage: StorageLike, projectRef: string, userId: string): WorkspaceSelection | null {
  const raw = storage.getItem(workspaceSelectionKey(projectRef, userId));
  if (raw === null) return null;
  const saved = JSON.parse(raw);
  if (saved?.schemaVersion !== 1 || typeof saved.teamId !== 'string' || !uuid.test(saved.teamId) ||
    (saved.eventId !== null && (typeof saved.eventId !== 'string' || !uuid.test(saved.eventId)))) throw new Error('上次活动选择无法恢复。');
  return { teamId: saved.teamId, eventId: saved.eventId };
}
export function saveWorkspaceSelection(storage: StorageLike, projectRef: string, userId: string, value: WorkspaceSelection | null): void {
  const key = workspaceSelectionKey(projectRef, userId);
  if (value === null) { storage.removeItem(key); return; }
  if (!uuid.test(value.teamId) || (value.eventId !== null && !uuid.test(value.eventId))) throw new Error('活动选择无效。');
  storage.setItem(key, JSON.stringify({ schemaVersion: 1, ...value }));
}
// A saved choice is only a hint. Call this after reading the current account's authorized rows.
export function authorizeWorkspaceSelection(value: WorkspaceSelection | null, teams: readonly TeamRow[], events: readonly EventRow[]): WorkspaceSelection | null {
  if (!value || !teams.some(team => team.id === value.teamId)) return null;
  return { teamId: value.teamId, eventId: events.some(event => event.id === value.eventId && event.team_id === value.teamId) ? value.eventId : null };
}
// Event-only participants need a navigation label, not access to the team's assets.
export function workspaceFromAccessSpaces(spaces: MyAccessSpaces): {
  teams: TeamRow[];
  events: EventRow[];
  platformSuspended?: boolean;
  suspendReason?: string;
} {
  if (spaces.platformSuspended) {
    return { teams: [], events: [], platformSuspended: true, suspendReason: spaces.suspendReason ?? '' };
  }
  const teams: TeamRow[] = spaces.teams.map(({ isMine, canManage, ...team }) => ({
    ...team, ...(team.bannerCrop ? { bannerCrop: cloneDualAspectBannerCrop(team.bannerCrop) } : {}),
  }));
  for (const activity of spaces.events) {
    if (!teams.some(team => team.id === activity.teamId)) {
      teams.push({
        id: activity.teamId,
        name: activity.teamName,
        ...(activity.teamSlug !== undefined ? { slug: activity.teamSlug } : {}),
        role: 'member',
        membershipKind: 'event_guest',
      });
    }
  }
  return { teams, events: spaces.events.map(activity => ({ id: activity.id, team_id: activity.teamId, name: activity.name,
    ...(activity.slug !== undefined ? { slug: activity.slug } : {}),
    ...(activity.teamSlug !== undefined ? { teamSlug: activity.teamSlug } : {}),
    ...(activity.bannerPath !== undefined ? { bannerPath: activity.bannerPath } : {}),
    ...(activity.bannerCrop !== undefined ? { bannerCrop: activity.bannerCrop ? cloneDualAspectBannerCrop(activity.bannerCrop) : null } : {}),
    ...(activity.officialUrl !== undefined ? { officialUrl: activity.officialUrl } : {}),
    ...(activity.searchKeywords !== undefined ? { searchKeywords: activity.searchKeywords } : {}),
    ...(activity.joinedAt !== undefined ? { joinedAt: activity.joinedAt } : {}),
    ...(activity.days !== undefined ? { days: [...activity.days] } : {}),
    ...(activity.venueNames !== undefined ? { venueNames: [...activity.venueNames] } : {}),
    ...(activity.hallCount !== undefined ? { hallCount: activity.hallCount } : {}),
    ...(activity.taskCount !== undefined ? { taskCount: activity.taskCount } : {}),
    ...readEventPreferences(activity), priorityMode: activity.priorityMode ?? DEFAULT_EVENT_PRIORITY_MODE,
    ...(activity.priorityDisplayStyle !== undefined ? { priorityDisplayStyle: activity.priorityDisplayStyle } : {}),
    status: activity.status,
    ...(activity.storedStatus !== undefined ? { storedStatus: activity.storedStatus } : {}),
    starts_at: activity.startsAt,
    ...(activity.effectiveStartsAt !== undefined ? { effectiveStartsAt: activity.effectiveStartsAt } : {}),
    ...(activity.effectiveEndsAt !== undefined ? { effectiveEndsAt: activity.effectiveEndsAt } : {}),
    role: activity.role, isGuest: activity.isGuest,
    privacy: activity.privacy, canViewMemberProfiles: activity.canViewMemberProfiles })) };
}
export async function loadAuthorizedWorkspace(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<{
  teams: TeamRow[];
  events: EventRow[];
  platformSuspended?: boolean;
  suspendReason?: string;
}> {
  return workspaceFromAccessSpaces(await loadMyAccessSpaces(client, userId, signal));
}
