import type { SupabaseClient } from '@supabase/supabase-js';
export type TeamRole = 'owner' | 'admin' | 'member';
export type EventRole = 'lead' | 'runner' | 'viewer';
export interface TeamRow { id: string; name: string; role: TeamRole }
export interface EventRow { id: string; team_id: string; name: string; status: string; starts_at: string | null; role: EventRole | null }
export interface WorkspaceSelection { teamId: string; eventId: string | null }
interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown; count: number | null }>): Promise<T[]> {
  const rows: T[] = [];
  while (true) {
    const result = await page(rows.length, rows.length + 499);
    if (result.error || result.count === null || !result.data) throw new Error('活动暂时无法完整读取。');
    rows.push(...result.data as T[]);
    if (rows.length >= result.count) return rows;
    if (!result.data.length) throw new Error('活动清单有变化，请重新刷新。');
  }
}
export async function loadAuthorizedWorkspace(client: SupabaseClient, userId: string): Promise<{ teams: TeamRow[]; events: EventRow[] }> {
  type Membership = { team_id: string; role: TeamRole };
  type EventMembership = { team_id: string; event_id: string; role: EventRole };
  const [teams, events, memberships, eventMemberships] = await Promise.all([
    readAll<Omit<TeamRow, 'role'>>((from, to) => client.from('teams').select('id,name', { count: 'exact' }).order('id').range(from, to)),
    readAll<Omit<EventRow, 'role'>>((from, to) => client.from('events').select('id,team_id,name,status,starts_at', { count: 'exact' }).order('id').range(from, to)),
    readAll<Membership>((from, to) => client.from('team_members').select('team_id,role', { count: 'exact' }).eq('user_id', userId).eq('status', 'active').order('team_id').range(from, to)),
    readAll<EventMembership>((from, to) => client.from('event_members').select('team_id,event_id,role', { count: 'exact' }).eq('user_id', userId).eq('status', 'active').order('team_id').order('event_id').range(from, to)),
  ]);
  const authorizedTeams = teams.flatMap(team => {
    const membership = memberships.find(row => row.team_id === team.id);
    return membership ? [{ ...team, role: membership.role }] : [];
  });
  const authorizedEvents = events.flatMap(event => {
    const team = authorizedTeams.find(row => row.id === event.team_id);
    const membership = eventMemberships.find(row => row.event_id === event.id && row.team_id === event.team_id);
    return team && (membership || team.role === 'owner' || team.role === 'admin') ? [{ ...event, role: membership?.role ?? null }] : [];
  });
  return { teams: authorizedTeams, events: authorizedEvents };
}
