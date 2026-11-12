import Dexie, { type Table } from 'dexie';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCloudMapDrafts, saveCloudMapDraft } from './cloud-map-drafts.ts';
import { loadEventMaps } from './event-maps.ts';
import { loadFixtureRehearsal } from './fixture-rehearsal.ts';
import { operationId } from './id.ts';
import { applyMapTemplateRevision, loadEventMapConfiguration, loadMapHalls, saveMapHall } from './map-management.ts';
import { createVenue, loadVenues } from './venues.ts';

export const cloudFixtureName = '【测试】StallRun v2 云端清单';

export interface CloudFixtureScope { projectRef: string; userId: string; teamId: string }
type FixtureMapAttempt = { name: string; hallId: string; operationId: string; templateId?: string; mapId?: string };
export interface CloudFixtureAttempt {
  key: string;
  operationId: string;
  venueCandidateId: string;
  venueId?: string;
  eventId?: string;
  maps: readonly FixtureMapAttempt[];
}

const database = new Dexie('stallrun-cloud-fixture-setup');
database.version(1).stores({ attempts: 'key' });
const attempts = database.table('attempts') as Table<CloudFixtureAttempt, string>;

function attemptKey(scope: CloudFixtureScope) {
  return `v2:${scope.projectRef}:${scope.userId}:${scope.teamId}`;
}

export async function readCloudFixtureSetup(scope: CloudFixtureScope): Promise<CloudFixtureAttempt | null> {
  return (await attempts.get(attemptKey(scope))) ?? null;
}

export function readyCloudFixtureEvent(attempt: CloudFixtureAttempt | null | undefined): string | undefined {
  return attempt?.maps.length && attempt.maps.every(map => map.mapId) ? attempt.eventId : undefined;
}

async function setupId(name: string): Promise<string> {
  // Hosted HTTPS installs can replay across devices. The local preview still
  // persists random UUIDs, so retries and other tabs reuse the same attempt.
  if (!crypto.subtle) return operationId();
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name)));
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function reserveSetup(scope: CloudFixtureScope, hallNames: readonly string[]): Promise<CloudFixtureAttempt> {
  const key = attemptKey(scope);
  const previous = await attempts.get(key);
  if (previous) return previous;
  const teamScope = `${scope.projectRef}:${scope.teamId}`;
  const [eventOperationId, venueCandidateId, maps] = await Promise.all([
    setupId(`stallrun.cloud-fixture.event:${key}`),
    setupId(`stallrun.cloud-fixture.venue:${teamScope}`),
    Promise.all(hallNames.map(async name => ({
      name,
      hallId: await setupId(`stallrun.cloud-fixture.hall:${teamScope}:${name}`),
      operationId: await setupId(`stallrun.cloud-fixture.apply:${key}:${name}`),
    }))),
  ]);
  return database.transaction('rw', attempts, async () => {
    const existing = await attempts.get(key);
    if (existing) return existing;
    const started = { key, operationId: eventOperationId, venueCandidateId, maps };
    await attempts.add(started);
    return started;
  });
}

function saveProgress(key: string, update: (current: CloudFixtureAttempt) => CloudFixtureAttempt): Promise<CloudFixtureAttempt> {
  return database.transaction('rw', attempts, async () => {
    const current = await attempts.get(key);
    if (!current) throw new Error('测试活动的准备记录无法读取，请刷新页面后重试。');
    const next = update(current);
    await attempts.put(next);
    return next;
  });
}

async function checkAccount(client: SupabaseClient, userId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal.throwIfAborted();
  if (error || data.session?.user.id !== userId) throw new Error('登录账号已变化，请回到工作区核对后重试。');
}

export async function prepareCloudFixture(
  client: SupabaseClient, scope: CloudFixtureScope, signal: AbortSignal, progress: (message: string) => void,
): Promise<string> {
  const { halls } = await loadFixtureRehearsal();
  if (halls.length !== 2) throw new Error('内置测试地图的展厅资料无效。');
  const venueName = halls[0].venueName;
  if (halls.some(hall => hall.venueName !== venueName)) throw new Error('内置测试地图的会场资料无效。');
  await checkAccount(client, scope.userId, signal);
  let attempt = await reserveSetup(scope, halls.map(hall => hall.hallName));
  const ready = readyCloudFixtureEvent(attempt);
  if (ready) return ready;

  progress('正在确认会场…');
  const venues = await loadVenues(client, scope.teamId, signal);
  const matches = venues.filter(venue => venue.name.trim().normalize('NFC') === venueName);
  if (matches.length > 1) throw new Error(`团队内有多条「${venueName}」会场资料。请先核对同名会场。`);
  const matchedVenueId = matches[0]?.id;
  attempt = await saveProgress(attempt.key, current => ({
    ...current, venueId: current.venueId ?? matchedVenueId ?? current.venueCandidateId,
  }));
  const venueId = attempt.venueId!;
  if (matchedVenueId && matchedVenueId !== venueId) throw new Error('会场资料在准备期间有变化，请先核对同名会场。');
  if (!matchedVenueId) {
    if (venueId !== attempt.venueCandidateId) throw new Error('原先选定的会场已无法读取，请先核对会场资料。');
    await checkAccount(client, scope.userId, signal);
    await createVenue(client, scope.teamId, { id: venueId, name: venueName, address: '', description: '' });
  }

  progress(attempt.eventId ? '正在核对独立测试活动…' : '正在建立独立测试活动…');
  await checkAccount(client, scope.userId, signal);
  const { data, error } = await client.rpc('create_team_event', {
    p_operation_id: attempt.operationId, p_team_id: scope.teamId, p_event_name: cloudFixtureName,
  });
  if (error?.code === '42501') throw new Error('当前账号没有建立测试活动的权限。');
  if (error || data?.teamId !== scope.teamId || typeof data?.eventId !== 'string') {
    throw new Error('测试活动的建立结果暂未确认，请重试核对。');
  }
  const eventId: string = data.eventId;
  attempt = await saveProgress(attempt.key, current => {
    if (current.eventId && current.eventId !== eventId) throw new Error('保存的测试活动与服务器创建结果不一致。');
    return { ...current, eventId };
  });
  const templateScope = { ...scope, eventId: null, localScope: `${attempt.key}:templates` };
  const activityScope = { ...scope, eventId, localScope: `${attempt.key}:${eventId}` };
  const [catalogueHalls, templates, maps, configurations] = await Promise.all([
    loadMapHalls(client, templateScope, venueId, signal),
    loadCloudMapDrafts(client, templateScope, signal),
    loadEventMaps(client, scope.teamId, eventId, signal),
    loadEventMapConfiguration(client, activityScope, signal),
  ]);
  for (const hall of halls) {
    const map = attempt.maps.find(row => row.name === hall.hallName);
    if (!map) throw new Error('测试地图的准备记录与当前样本不一致。');
    if (map.mapId) continue;
    progress(`正在套用 ${hall.hallName} 测试地图…`);
    await checkAccount(client, scope.userId, signal);
    const name = hall.hallName;
    const matchingHall = catalogueHalls.find(row => row.name === name);
    const savedHall = matchingHall ?? await saveMapHall(client, templateScope, {
      id: map.hallId, venueId, name, expectedRevision: 0, operationId: map.hallId,
    }, signal);
    let mapId = maps.find(row => row.hall?.id === savedHall.id)?.id;
    if (!mapId) {
      let templateId = map.templateId;
      if (!templateId) {
        const candidateId = await setupId(`stallrun.cloud-fixture.template:${attempt.key}:${name}`);
        attempt = await saveProgress(attempt.key, current => ({
          ...current, maps: current.maps.map(row => row.name === name ? { ...row, templateId: row.templateId ?? candidateId } : row),
        }));
        templateId = attempt.maps.find(row => row.name === name)?.templateId;
        if (!templateId) throw new Error('测试地图的来源模板无法核对，请重试。');
      }
      const template = templates.find(row => row.id === templateId) ?? await saveCloudMapDraft(client, templateScope, {
        id: templateId, revision: 0, file: hall.templateFile,
        location: { venueId, venueName, hallId: savedHall.id, hallName: savedHall.name },
      }, signal);
      const configuration = configurations.find(row => row.hall.id === savedHall.id && row.eventDay === null);
      const result = await applyMapTemplateRevision(client, activityScope, { hallId: savedHall.id,
        templateId: template.id, templateRevision: template.revision, eventDay: null,
        expectedConfigurationRevision: configuration?.configurationRevision ?? 0, operationId: map.operationId,
      }, signal);
      mapId = result.publishedMapId;
    }
    if (!mapId) throw new Error('测试地图套用结果暂未确认，请重试核对。');
    attempt = await saveProgress(attempt.key, current => ({
      ...current, maps: current.maps.map(row => row.name === name ? { ...row, mapId } : row),
    }));
  }
  return eventId;
}
