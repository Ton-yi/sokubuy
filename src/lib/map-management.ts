import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { decodeCloudMapDraftRow, decodeCloudMapDraftSummaryRow, saveCloudMapDraft, validateCloudMapScope, type CloudMapDraft, type CloudMapScope, type CloudMapTemplateSource } from './cloud-map-drafts.ts';
import { readCloudRows, readCloudRowsUncounted } from './cloud-rows.ts';
import type { HallRow } from './event-maps.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { ApplyActivityMapDayPlan } from './map-lifecycle-preferences.ts';
import type { Venue } from './venues.ts';
import { fieldTokyoTimestamp } from './field-deferrals.ts';
import { isDayHours, sameEventDates, validEventDates, validEventHours, type DayHours, type EventDayHours } from './event-calendar.ts';

type CatalogueMetadata = { team_id: string; revision: number; created_by: string | null; saved_by: string | null; created_at: string; updated_at: string };
export type MapCatalogVenue = Venue & CatalogueMetadata;
export type MapCatalogHall = HallRow & CatalogueMetadata;
export type MapCatalog = { venues: MapCatalogVenue[]; halls: MapCatalogHall[] };
export type MapAssetCapabilities = {
  canReadTemplates: boolean; canEditTemplates: boolean; canManageCatalogue: boolean;
  canReadActivity: boolean; canEditActivity: boolean; canPublishActivity: boolean;
};
export type EventMapConfigurationRow = {
  team_id: string; event_id: string; venue_id: string; venue_name: string; hall_id: string; hall_name: string;
  event_day?: string | null;
  configuration_revision: number; draft_id: string | null; draft_revision: number | null; draft_name: string | null;
  source_template_id: string | null; source_template_revision: number | null; source_template_name: string | null; source_applied_at: string | null;
  published_map_id: string | null; published_draft_revision?: number | null; updated_at: string; updated_by: string | null; draft: unknown;
};
export type EventMapHallConfiguration = {
  teamId: string; eventId: string; venue: Pick<Venue, 'id' | 'name'>; hall: HallRow;
  eventDay: string | null;
  configurationRevision: number; draft?: CloudMapDraft; publishedMapId?: string;
  publishedDraftRevision?: number;
  source?: CloudMapTemplateSource & { templateName: string }; updatedAt: string; updatedBy?: string;
};
export type SaveMapHallInput = { id: string; venueId: string; name: string; expectedRevision: number; operationId: string };
export type SaveMapVenueInput = { id: string; name: string; address: string; description: string; expectedRevision: number; operationId: string };
export type ApplyMapTemplateInput = { hallId: string; eventDay?: string | null; templateId: string; templateRevision: number; expectedConfigurationRevision: number; operationId: string };
type ApplySavedActivityMapInput = { hallId: string; eventDay?: string | null; draftId: string; draftRevision: number; expectedConfigurationRevision: number; operationId: string };
export type CancelMapTemplateInput = { hallId: string; eventDay: string | null; draftId: string; expectedConfigurationRevision: number; operationId: string };
export type UnapplyExpectedTarget = {
  eventDay: string | null;
  expectedConfigurationRevision?: number;
  expectedMapId?: string | null;
  expectedVersionId?: string | null;
};
export type UnapplyActivityMapInput = {
  hallId: string;
  eventDays: readonly (string | null)[];
  operationId: string;
  confirmUnmapTasks?: boolean;
  expectedTaskCount?: number;
  expectedTargets?: readonly UnapplyExpectedTarget[];
};
export type UnapplyActivityMapResult =
  | {
      unapplied: true;
      unappliedMapCount: number;
      unmappedTaskCount: number;
      activeTaskCount: number;
      configurations: EventMapHallConfiguration[];
      revision: string;
    }
  | {
      unapplied: false;
      reason: 'active_tasks';
      activeTaskCount: number;
    };
export type ApplyActivityMapWithPreferencesInput = {
  hallId: string;
  sourceId: string;
  sourceRevision: number;
  dayPlans: readonly ApplyActivityMapDayPlan[];
  operationId: string;
};
export type ApplyActivityMapDayResult = {
  eventDay: string | null;
  action: 'apply' | 'replace';
  mapId: string;
  mapName: string;
  boothHyphenated: boolean;
  boothCount: number;
  configuration: EventMapHallConfiguration;
};
export type ApplyActivityMapWithPreferencesResult = {
  hallId: string;
  results: ApplyActivityMapDayResult[];
  revision: string;
};
export type EventDays = { days: string[]; revision: string; schedules?: EventDayHours[] };

const isEventDay = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(fieldTokyoTimestamp(value, '12:00'));

function decodeEventDayHours(value: unknown): EventDayHours {
  const row = record(value);
  const { date, revision, openTime, closeTime } = row;
  if (!isEventDay(date) || typeof revision !== 'string' || !/^\d+$/.test(revision) ||
    (!(openTime === null && closeTime === null) && !isDayHours(row))) {
    throw new Error('举办日时间资料无法核对，请重新读取。');
  }
  return { date, revision, openTime: openTime as string | null, closeTime: closeTime as string | null };
}

function decodeEventDays(value: unknown): EventDays {
  const row = record(value);
  if (!Array.isArray(row.days) || !row.days.every(isEventDay) || new Set(row.days).size !== row.days.length ||
    typeof row.revision !== 'string' || !/^\d+$/.test(row.revision)) throw new Error('活动日期资料无法核对，请重新读取。');
  const days = [...row.days].sort();
  if (row.schedules === undefined) return { days, revision: row.revision };
  if (!Array.isArray(row.schedules)) throw new Error('举办日时间资料无法核对，请重新读取。');
  const schedules = row.schedules.map(decodeEventDayHours).sort((a, b) => a.date.localeCompare(b.date));
  if (schedules.length !== days.length || schedules.some((hours, index) => hours.date !== days[index])) {
    throw new Error('举办日时间资料无法核对，请重新读取。');
  }
  return { days, revision: row.revision, schedules };
}

export async function loadEventDays(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal) {
  const selected = eventScope(scope);
  return decodeEventDays(await rpc(client, selected, 'get_event_days', { p_team_id: selected.teamId, p_event_id: selected.eventId }, signal));
}

export async function saveEventDays(client: SupabaseClient, scope: CloudMapScope, dates: readonly string[], revision: string, signal?: AbortSignal) {
  const selected = eventScope(scope);
  if (!dates.every(isEventDay) || new Set(dates).size !== dates.length) throw new Error('请填写有效且不重复的活动日期。');
  return decodeEventDays(await rpc(client, selected, 'set_event_days', { p_team_id: selected.teamId,
    p_event_id: selected.eventId, p_days: [...dates], p_expected_revision: revision }, signal));
}

export async function saveEventSchedule(client: SupabaseClient, scope: CloudMapScope, calendar: EventDays,
  dates: readonly string[], hours: readonly (DayHours | null)[], signal?: AbortSignal) {
  const selected = eventScope(scope);
  if (!validEventDates(dates) || !validEventHours(hours, dates)) throw new Error('请核对举办日期和各天的时间。');
  const revisions = new Map(calendar.schedules?.map(day => [day.date, day.revision]));
  const result = decodeEventDays(await rpc(client, selected, 'set_event_schedule', {
    p_team_id: selected.teamId, p_event_id: selected.eventId, p_days: dates, p_hours: hours,
    p_expected_revision: calendar.revision,
    p_expected_hour_revisions: Object.fromEntries(calendar.days.map(date => [date, revisions.get(date) ?? '0'])),
  }, signal, error => {
    if (!error) return;
    if (error.code === '42501') throw new Error('当前账号无权编辑举办日期与时间。');
    if (isConflictCode(error.code)) throw new Error('举办日期或时间已在其他页面更新，请重新读取后再编辑。');
    if (error.code === '23503') throw new Error('待移除的举办日仍关联活动资料，请保留该日后再保存。');
    if (error.code === '22023') throw new Error('请核对举办日期和各天的时间。');
    throw new Error('举办日期与时间的保存结果尚未确认，请重试。');
  }));
  if (!sameEventDates(result.days, dates) || !result.schedules?.every((day, index) =>
    day.openTime === (hours[index]?.openTime ?? null) && day.closeTime === (hours[index]?.closeTime ?? null))) {
    throw new Error('保存结果与提交的举办日设置不符，请重新读取。');
  }
  return result;
}

export async function saveEventDayHours(client: SupabaseClient, scope: CloudMapScope, day: string, hours: DayHours | null,
  revision: string, signal?: AbortSignal) {
  const selected = eventScope(scope);
  const result = decodeEventDayHours(await rpc(client, selected, 'set_event_day_hours', {
    p_team_id: selected.teamId, p_event_id: selected.eventId, p_day: day,
    p_open_time: hours?.openTime ?? null, p_close_time: hours?.closeTime ?? null, p_expected_revision: revision,
  }, signal, error => {
    if (!error) return;
    if (error.code === '42501') throw new Error('当前账号无权编辑举办日时间。');
    if (isConflictCode(error.code)) throw new Error('当天时间已在其他页面更新，请重新读取举办日后再编辑。');
    if (error.code === '22023') throw new Error('请核对当天的开始和结束时间。');
    throw new Error('当天时间的保存结果尚未确认，请重试。');
  }));
  if (result.date !== day) throw new Error('保存结果与选中的举办日不符，请重新读取。');
  return result;
}

export async function listEventMapTemplates(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<CloudMapDraft[]> {
  const selected = eventScope(scope);
  const rows = await rpc(client, selected, 'list_event_map_templates', { p_team_id: selected.teamId, p_event_id: selected.eventId }, signal);
  if (!Array.isArray(rows)) throw new Error('活动地图模板暂时无法核对，请重新读取。');
  const templates = rows.map(row => decodeCloudMapDraftRow(row, { ...selected, eventId: null }));
  if (new Set(templates.map(template => `${template.id}:${template.revision}`)).size !== templates.length) {
    throw new Error('活动地图模板中包含重复版本，请重新读取。');
  }
  return templates;
}

export async function addEventMapTemplate(client: SupabaseClient, scope: CloudMapScope, template: CloudMapDraft, signal?: AbortSignal): Promise<CloudMapDraft> {
  const selected = eventScope(scope);
  requireIds(template.id);
  validateRevision(template.revision);
  if (template.eventId || template.teamId !== selected.teamId || !template.hallId) throw new Error('请先将团队模板关联到展厅。');
  const result = await rpc(client, selected, 'add_event_map_template', { p_team_id: selected.teamId, p_event_id: selected.eventId,
    p_template_id: template.id, p_template_revision: template.revision }, signal);
  const added = decodeCloudMapDraftRow(result, { ...selected, eventId: null });
  if (added.id !== template.id || added.revision !== template.revision || added.hallId !== template.hallId) {
    throw new Error('加入活动地图模板的结果无法核对，请重新读取。');
  }
  return added;
}

/** Only persisted cloud bindings decide where a template can be applied; old labels are historical text. */
export function activityMapTemplateChoices(templates: readonly CloudMapDraft[], halls: readonly Pick<HallRow, 'id'>[], targetHallId: string) {
  const knownHalls = new Set(halls.map(hall => hall.id));
  const shared = templates.filter(template => !template.eventId && !('localOnly' in template && template.localOnly) && template.revision > 0);
  return {
    matching: shared.filter(template => template.hallId === targetHallId),
    unassigned: shared.filter(template => !template.hallId || !knownHalls.has(template.hallId)),
    otherHalls: shared.filter(template => Boolean(template.hallId && knownHalls.has(template.hallId) && template.hallId !== targetHallId)),
  };
}

/** Explicitly archives an unassigned team template, preserving its file and immutable private image reference. */
export async function assignMapTemplateHall(client: SupabaseClient, scope: CloudMapScope, template: CloudMapDraft,
  hall: HallRow, venue: Pick<Venue, 'id' | 'name'>, operationId: string, signal?: AbortSignal): Promise<CloudMapDraft> {
  validateCloudMapScope(scope);
  requireIds(template.id, hall.id, hall.venue_id, venue.id, operationId);
  if (template.fileSummaryOnly) {
    throw new Error('请先读取完整模板内容后再分配展厅。');
  }
  if (scope.eventId || template.eventId || template.teamId !== scope.teamId || hall.venue_id !== venue.id ||
    (template.hallId && template.hallId !== hall.id) || ('localOnly' in template && template.localOnly)) {
    throw new Error('只能将未分配的团队模板归档到当前团队展厅。');
  }
  validateRevision(template.revision);
  const saved = await saveCloudMapDraft(client, { ...scope, eventId: null }, {
    id: template.id, revision: template.revision, file: template.file,
    location: { venueId: venue.id, venueName: venue.name, hallId: hall.id, hallName: hall.name },
    image: template.image, imageHash: template.imageHash, imagePath: template.imagePath, operationId,
  }, signal);
  if (saved.hallId !== hall.id || saved.venueId !== venue.id) throw new Error('模板归档结果无法核对，请重新读取。');
  return saved;
}

/** Explicitly reassigns a team library template (unassigned or currently bound to another hall) to a target cloud hall. */
export async function reassignMapTemplateHall(client: SupabaseClient, scope: CloudMapScope, template: CloudMapDraft,
  hall: HallRow, venue: Pick<Venue, 'id' | 'name'>, operationId: string, signal?: AbortSignal): Promise<CloudMapDraft> {
  validateCloudMapScope(scope);
  requireIds(template.id, hall.id, hall.venue_id, venue.id, operationId);
  if (template.fileSummaryOnly) {
    throw new Error('请先读取完整模板内容后再更改展厅。');
  }
  if (scope.eventId || template.eventId || template.teamId !== scope.teamId || hall.venue_id !== venue.id ||
    ('localOnly' in template && template.localOnly)) {
    throw new Error('只能更改当前团队模板库中已保存模板的归属展厅。');
  }
  validateRevision(template.revision);
  const saved = await saveCloudMapDraft(client, { ...scope, eventId: null }, {
    id: template.id, revision: template.revision, file: template.file,
    location: { venueId: venue.id, venueName: venue.name, hallId: hall.id, hallName: hall.name },
    image: template.image, imageHash: template.imageHash, imagePath: template.imagePath, operationId,
  }, signal);
  if (saved.hallId !== hall.id || saved.venueId !== venue.id) throw new Error('更改展厅结果无法核对，请重新读取。');
  return saved;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const isDate = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isName = (value: unknown, max = 200): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无法识别云端地图管理资料。');
  return value as Record<string, unknown>;
};

function validateRevision(value: number, zero = false): void {
  if (!Number.isSafeInteger(value) || value < (zero ? 0 : 1)) throw new Error('地图资料版本无效，请重新读取。');
}

function requireIds(...values: string[]): void {
  if (!values.every(isId)) throw new Error('地图管理资料编号无效。');
}

function eventScope(scope: CloudMapScope): CloudMapScope & { eventId: string } {
  validateCloudMapScope(scope);
  if (!scope.eventId) throw new Error('请先选择活动再配置地图。');
  return { ...scope, eventId: scope.eventId };
}

function checkError(error: { code?: string } | null, fallback: string): void {
  if (!error) return;
  if (error.code === '42501') throw new Error('当前账号无权操作这份地图管理资料。');
  if (isConflictCode(error.code)) throw new Error('地图配置已在其他页面更新，请重新读取后操作。');
  if (error.code === '23505') throw new Error('展厅或地图配置已存在。更换活动地图时请先核对摊位匹配。');
  if (error.code === '23503') throw new Error('所选会场、展厅或模板版本已不可用，请重新读取。');
  if (error.code === '22023') throw new Error('地图管理资料不符合保存要求，请核对后重试。');
  if (error.code === '57014') throw new Error('云端地图操作超时，请稍后重试。');
  throw new Error(fallback);
}

async function rpc(client: SupabaseClient, scope: CloudMapScope, name: string, parameters: Record<string, unknown>, signal?: AbortSignal,
  translateError = checkError): Promise<unknown> {
  const selected = { ...scope }, args = structuredClone(parameters);
  validateCloudMapScope(selected);
  const bearer = await mapRequestBearer(client, selected.userId, signal);
  const request = client.rpc(name, args).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, selected.userId, signal);
  translateError(error, '云端地图管理操作结果尚未确认，请重试本次操作。');
  return data;
}

function decodeMetadata(value: Record<string, unknown>, scope: CloudMapScope): CatalogueMetadata {
  if (value.team_id !== scope.teamId.toLowerCase() || !positive(value.revision) ||
    (value.created_by !== null && !isId(value.created_by)) || (value.saved_by !== null && !isId(value.saved_by)) ||
    !isDate(value.created_at) || !isDate(value.updated_at)) throw new Error('云端目录的团队或版本信息无效。');
  return { team_id: value.team_id as string, revision: value.revision, created_by: value.created_by as string | null,
    saved_by: value.saved_by as string | null, created_at: value.created_at, updated_at: value.updated_at };
}

function decodeVenue(value: unknown, scope: CloudMapScope): MapCatalogVenue {
  const row = record(value), metadata = decodeMetadata(row, scope);
  if (!isId(row.id) || !isName(row.name) || (row.address !== null && typeof row.address !== 'string') ||
    (row.description !== null && typeof row.description !== 'string')) throw new Error('云端会场资料无效。');
  return { id: row.id, name: row.name, address: row.address as string | null, description: row.description as string | null, ...metadata };
}

function decodeHall(value: unknown, scope: CloudMapScope): MapCatalogHall {
  const row = record(value), metadata = decodeMetadata(row, scope);
  if (!isId(row.id) || !isId(row.venue_id) || !isName(row.name, 120)) throw new Error('云端展厅资料无效。');
  return { id: row.id, venue_id: row.venue_id, name: row.name, ...metadata };
}

export async function loadMapAssetCapabilities(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<MapAssetCapabilities> {
  const selected = { ...scope };
  const row = record(await rpc(client, selected, 'get_map_asset_capabilities', { p_team_id: selected.teamId, p_event_id: selected.eventId ?? null }, signal));
  const keys = ['canReadTemplates', 'canEditTemplates', 'canManageCatalogue', 'canReadActivity', 'canEditActivity', 'canPublishActivity'] as const;
  if (keys.some(key => typeof row[key] !== 'boolean')) throw new Error('无法识别地图管理权限，请重新读取。');
  return Object.fromEntries(keys.map(key => [key, row[key]])) as MapAssetCapabilities;
}

export async function loadMapHalls(client: SupabaseClient, scope: CloudMapScope, venueId?: string, signal?: AbortSignal): Promise<MapCatalogHall[]> {
  const selected = { ...scope };
  validateCloudMapScope(selected);
  if (venueId !== undefined) requireIds(venueId);
  const bearer = await mapRequestBearer(client, selected.userId, signal);
  const rows = await readCloudRows<unknown>(async (from, to) => {
    await mapRequestBearer(client, selected.userId, signal);
    const request = client.rpc('list_map_halls', { p_team_id: selected.teamId, p_venue_id: venueId ?? null }, { count: 'exact' })
      .setHeader('Authorization', bearer).order('name').order('id').range(from, to);
    const result = await (signal ? request.abortSignal(signal) : request);
    await mapRequestBearer(client, selected.userId, signal);
    return result;
  }, '云端展厅目录暂时无法读取，请重试。');
  const halls = rows.map(row => decodeHall(row, selected));
  if (new Set(halls.map(hall => hall.id)).size !== halls.length || venueId && halls.some(hall => hall.venue_id !== venueId)) throw new Error('云端展厅目录范围不一致。');
  return halls;
}

export async function loadMapCatalog(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<MapCatalog> {
  const selected = { ...scope };
  validateCloudMapScope(selected);
  const bearer = await mapRequestBearer(client, selected.userId, signal);
  const venuesPromise = readCloudRows<unknown>(async (from, to) => {
    await mapRequestBearer(client, selected.userId, signal);
    const request = client.from('venues').select('id,team_id,name,address,description,revision,created_by,saved_by,created_at,updated_at', { count: 'exact' })
      .eq('team_id', selected.teamId).is('archived_at', null).setHeader('Authorization', bearer).order('name').order('id').range(from, to);
    const result = await (signal ? request.abortSignal(signal) : request);
    await mapRequestBearer(client, selected.userId, signal);
    return result;
  }, '云端会场目录暂时无法读取，请重试。');
  const [rawVenues, halls] = await Promise.all([venuesPromise, loadMapHalls(client, selected, undefined, signal)]);
  await mapRequestBearer(client, selected.userId, signal);
  const venues = rawVenues.map(row => decodeVenue(row, selected));
  const venueIds = new Set(venues.map(venue => venue.id));
  if (venueIds.size !== venues.length || halls.some(hall => !venueIds.has(hall.venue_id))) throw new Error('云端会场与展厅目录不一致，请重新读取。');
  return { venues, halls };
}

export async function loadActivityMapAssets(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<{ catalog: MapCatalog; templates: CloudMapDraft[] }> {
  const selected = { ...scope };
  if (!selected.eventId) throw new Error('请先选择活动。');
  const result = record(await rpc(client, selected, 'list_activity_map_assets', { p_team_id: selected.teamId, p_event_id: selected.eventId }, signal));
  if (!Array.isArray(result.venues) || !Array.isArray(result.halls) || !Array.isArray(result.templates)) throw new Error('活动可用地图资料无法核对。');
  const venues = result.venues.map(row => decodeVenue(row, selected));
  const halls = result.halls.map(row => decodeHall(row, selected));
  const templates = result.templates.map(row => decodeCloudMapDraftRow(row, { ...selected, eventId: undefined }));
  return { catalog: { venues, halls }, templates };
}

class MissingActivitySummaryRpcError extends Error {}

export async function loadActivityMapAssetSummaries(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<{ catalog: MapCatalog; templates: CloudMapDraft[] }> {
  const selected = { ...scope };
  if (!selected.eventId) throw new Error('请先选择活动。');
  try {
    const result = record(await rpc(client, selected, 'list_activity_map_asset_summaries', { p_team_id: selected.teamId, p_event_id: selected.eventId }, signal, (error, fallback) => {
      if (error?.code === 'PGRST202' || error?.code === '42883') throw new MissingActivitySummaryRpcError();
      checkError(error, fallback);
    }));
    if (!Array.isArray(result.venues) || !Array.isArray(result.halls) || !Array.isArray(result.templates)) throw new Error('活动可用地图资料无法核对。');
    const venues = result.venues.map(row => decodeVenue(row, selected));
    const halls = result.halls.map(row => decodeHall(row, selected));
    const templates = result.templates.map(row => decodeCloudMapDraftSummaryRow(row, { ...selected, eventId: undefined }));
    return { catalog: { venues, halls }, templates };
  } catch (cause) {
    if (cause instanceof MissingActivitySummaryRpcError) return loadActivityMapAssets(client, selected, signal);
    throw cause;
  }
}

export async function saveMapVenue(client: SupabaseClient, scope: CloudMapScope, input: SaveMapVenueInput, signal?: AbortSignal): Promise<MapCatalogVenue> {
  const selected = { ...scope }, snapshot = { ...input };
  requireIds(snapshot.id, snapshot.operationId);
  validateRevision(snapshot.expectedRevision, true);
  if (!isName(snapshot.name) || typeof snapshot.address !== 'string' || typeof snapshot.description !== 'string') throw new Error('请填写有效的会场名称和说明。');
  const row = decodeVenue(await rpc(client, selected, 'save_map_venue', { p_team_id: selected.teamId, p_venue_id: snapshot.id,
    p_expected_revision: snapshot.expectedRevision, p_name: snapshot.name.trim(), p_address: snapshot.address,
    p_description: snapshot.description, p_operation_id: snapshot.operationId }, signal), selected);
  if (row.id !== snapshot.id || row.revision !== snapshot.expectedRevision + 1) throw new Error('云端会场保存版本无法核对，请重新读取。');
  return row;
}

export async function saveMapHall(client: SupabaseClient, scope: CloudMapScope, input: SaveMapHallInput, signal?: AbortSignal): Promise<MapCatalogHall> {
  const selected = { ...scope }, snapshot = { ...input };
  requireIds(snapshot.id, snapshot.venueId, snapshot.operationId);
  validateRevision(snapshot.expectedRevision, true);
  if (!isName(snapshot.name, 120)) throw new Error('请填写有效的展厅名称。');
  const row = decodeHall(await rpc(client, selected, 'save_map_hall', { p_team_id: selected.teamId, p_venue_id: snapshot.venueId,
    p_hall_id: snapshot.id, p_expected_revision: snapshot.expectedRevision, p_name: snapshot.name.trim(), p_operation_id: snapshot.operationId }, signal), selected);
  if (row.id !== snapshot.id || row.venue_id !== snapshot.venueId || row.revision !== snapshot.expectedRevision + 1) throw new Error('云端展厅保存版本无法核对，请重新读取。');
  return row;
}

export type TeamMapAssetKind = 'venue' | 'hall' | 'template';

export async function deleteTeamMapAsset(client: SupabaseClient, scope: CloudMapScope, input: {
  kind: TeamMapAssetKind; id: string; expectedRevision: number; operationId: string;
}, signal?: AbortSignal): Promise<void> {
  const snapshot = { ...input };
  if (scope.eventId || !['venue', 'hall', 'template'].includes(snapshot.kind)) throw new Error('请在当前团队删除地图资料。');
  requireIds(snapshot.id, snapshot.operationId);
  validateRevision(snapshot.expectedRevision);
  const row = record(await rpc(client, scope, 'delete_team_map_asset', { p_team_id: scope.teamId,
    p_kind: snapshot.kind, p_asset_id: snapshot.id, p_expected_revision: snapshot.expectedRevision, p_operation_id: snapshot.operationId }, signal));
  if (row.kind !== snapshot.kind || row.id !== snapshot.id) throw new Error('无法核对删除结果，请重新读取目录。');
  if (row.removed === true) return;
  if (row.removed === false) {
    if (row.reason === 'venue_has_halls') throw new Error('这个会场还有展厅。请先处理其下的展厅。');
    if (row.reason === 'hall_has_templates') throw new Error('这个展厅还有地图模板。请先处理其下的模板。');
    if (row.reason === 'hall_used_by_activity') throw new Error('这个展厅仍被进行中的活动使用，无法删除。');
    if (row.reason === 'venue_used_by_activity') throw new Error('这个会场仍被进行中的活动使用，无法删除。');
  }
  throw new Error('无法核对删除结果，请重新读取目录。');
}

export function decodeEventMapConfigurationRow(value: unknown, scope: CloudMapScope, summaryOnly = false): EventMapHallConfiguration {
  const selected = eventScope(scope), row = record(value) as unknown as EventMapConfigurationRow;
  if (row.team_id !== selected.teamId.toLowerCase() || row.event_id !== selected.eventId.toLowerCase() ||
    !isId(row.venue_id) || !isId(row.hall_id) || !isName(row.venue_name) || !isName(row.hall_name, 120) || !positive(row.configuration_revision) ||
    row.event_day != null && !isEventDay(row.event_day) ||
    row.published_draft_revision != null && !positive(row.published_draft_revision) ||
    !isDate(row.updated_at) || row.updated_by !== null && !isId(row.updated_by) || row.published_map_id !== null && !isId(row.published_map_id)) throw new Error('云端活动地图配置范围或版本无效。');
  const draft = row.draft === null ? undefined : decodeCloudMapDraftRow(row.draft, selected, summaryOnly);
  if (draft ? draft.id !== row.draft_id || draft.revision !== row.draft_revision || draft.file.name !== row.draft_name || draft.location?.hallId !== row.hall_id ||
    draft.location.venueId !== row.venue_id : row.draft_id !== null || row.draft_revision !== null || row.draft_name !== null) throw new Error('云端活动地图的草稿引用不一致。');
  let source: EventMapHallConfiguration['source'];
  if (row.source_template_id !== null || row.source_template_revision !== null || row.source_applied_at !== null || row.source_template_name !== null) {
    if (!isId(row.source_template_id) || !positive(row.source_template_revision) || !isDate(row.source_applied_at) || !isName(row.source_template_name)) throw new Error('云端活动地图的来源版本无效。');
    source = { templateId: row.source_template_id, templateRevision: row.source_template_revision, appliedAt: row.source_applied_at, templateName: row.source_template_name };
  }
  if (draft && (source?.templateId !== draft.source?.templateId || source?.templateRevision !== draft.source?.templateRevision || source?.appliedAt !== draft.source?.appliedAt)) throw new Error('云端活动地图与来源模板版本不一致。');
  return { teamId: row.team_id, eventId: row.event_id, venue: { id: row.venue_id, name: row.venue_name },
    hall: { id: row.hall_id, name: row.hall_name, venue_id: row.venue_id }, configurationRevision: row.configuration_revision,
    eventDay: row.event_day ?? null, draft, publishedMapId: row.published_map_id ?? undefined,
    publishedDraftRevision: row.published_draft_revision ?? undefined,
    source, updatedAt: row.updated_at, updatedBy: row.updated_by ?? undefined };
}

export async function loadEventMapConfiguration(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<EventMapHallConfiguration[]> {
  const selected = eventScope({ ...scope });
  const bearer = await mapRequestBearer(client, selected.userId, signal);
  const rows = await readCloudRowsUncounted<unknown>(async (from, to) => {
    await mapRequestBearer(client, selected.userId, signal);
    const request = client.rpc('list_event_map_configuration_for_days', { p_team_id: selected.teamId, p_event_id: selected.eventId })
      .setHeader('Authorization', bearer).range(from, to);
    const result = await (signal ? request.abortSignal(signal) : request);
    await mapRequestBearer(client, selected.userId, signal);
    return result;
  }, '活动地图配置暂时无法读取，请重试。');
  const configurations = rows.map(row => decodeEventMapConfigurationRow(row, selected));
  if (new Set(configurations.map(row => `${row.eventDay ?? ''}:${row.hall.id}`)).size !== configurations.length) throw new Error('同一天包含重复展厅配置，请重新读取。');
  return configurations;
}

export async function loadEventMapConfigurationSummaries(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<EventMapHallConfiguration[]> {
  const selected = eventScope({ ...scope });
  const bearer = await mapRequestBearer(client, selected.userId, signal);
  try {
    const rows = await readCloudRowsUncounted<unknown>(async (from, to) => {
      await mapRequestBearer(client, selected.userId, signal);
      const request = client.rpc('list_event_map_configuration_summaries', { p_team_id: selected.teamId, p_event_id: selected.eventId })
        .setHeader('Authorization', bearer).range(from, to);
      const result = await (signal ? request.abortSignal(signal) : request);
      await mapRequestBearer(client, selected.userId, signal);
      if (result.error?.code === 'PGRST202' || result.error?.code === '42883') {
        throw new MissingActivitySummaryRpcError();
      }
      return result;
    }, '活动地图配置暂时无法读取，请重试。');
    const configurations = rows.map(row => decodeEventMapConfigurationRow(row, selected, true));
    if (new Set(configurations.map(row => `${row.eventDay ?? ''}:${row.hall.id}`)).size !== configurations.length) throw new Error('同一天包含重复展厅配置，请重新读取。');
    return configurations;
  } catch (cause) {
    if (cause instanceof MissingActivitySummaryRpcError) return loadEventMapConfiguration(client, selected, signal);
    throw cause;
  }
}

export async function attachEventMapHall(client: SupabaseClient, scope: CloudMapScope, input: { hallId: string; eventDay?: string | null; operationId: string }, signal?: AbortSignal): Promise<EventMapHallConfiguration> {
  const selected = eventScope({ ...scope }), snapshot = { ...input };
  requireIds(snapshot.hallId, snapshot.operationId);
  const row = decodeEventMapConfigurationRow(await rpc(client, selected, 'attach_event_map_hall_for_day', { p_team_id: selected.teamId,
    p_event_id: selected.eventId, p_hall_id: snapshot.hallId, p_operation_id: snapshot.operationId, p_event_day: snapshot.eventDay ?? null }, signal), selected);
  if (row.hall.id !== snapshot.hallId || snapshot.eventDay && row.eventDay !== snapshot.eventDay) throw new Error('活动新增展厅的结果无法核对，请重新读取。');
  return row;
}

export async function attachEventMapHallAllDays(client: SupabaseClient, scope: CloudMapScope,
  hallId: string, operationId: string, signal?: AbortSignal): Promise<EventMapHallConfiguration[]> {
  const selected = eventScope({ ...scope });
  requireIds(hallId, operationId);
  const data = await rpc(client, selected, 'attach_event_map_hall_all_days', {
    p_team_id: selected.teamId, p_event_id: selected.eventId, p_hall_id: hallId, p_operation_id: operationId,
  }, signal);
  if (!Array.isArray(data) || !data.length) throw new Error('无法核对各日展厅配置。');
  const rows = data.map(raw => decodeEventMapConfigurationRow(raw, selected));
  if (rows.some(row => row.hall.id !== hallId) || new Set(rows.map(row => row.eventDay)).size !== rows.length) {
    throw new Error('无法核对各日展厅配置。');
  }
  return rows;
}

class MissingApplyCopyRpcError extends Error {}

async function applyActivityMap(client: SupabaseClient, scope: CloudMapScope,
  snapshot: { hallId: string; eventDay?: string | null; sourceId: string; sourceRevision: number; expectedConfigurationRevision: number; operationId: string },
  signal?: AbortSignal,
  rpcName: 'apply_activity_map_for_day' | 'apply_activity_map_copy_for_day' | 'copy_activity_draft_to_day' = 'apply_activity_map_for_day'): Promise<EventMapHallConfiguration> {
  const selected = eventScope({ ...scope });
  requireIds(snapshot.hallId, snapshot.sourceId, snapshot.operationId);
  validateRevision(snapshot.sourceRevision);
  validateRevision(snapshot.expectedConfigurationRevision, true);
  if (snapshot.eventDay != null && !isEventDay(snapshot.eventDay)) throw new Error('请选择有效的活动日期。');
  const row = decodeEventMapConfigurationRow(await rpc(client, selected, rpcName, { p_team_id: selected.teamId,
    p_event_id: selected.eventId, p_hall_id: snapshot.hallId, p_source_id: snapshot.sourceId, p_source_revision: snapshot.sourceRevision,
    p_expected_configuration_revision: snapshot.expectedConfigurationRevision, p_operation_id: snapshot.operationId, p_event_day: snapshot.eventDay ?? null }, signal, error => {
    if (!error) return;
    if (rpcName === 'apply_activity_map_copy_for_day' && (error.code === 'PGRST202' || error.code === '42883')) {
      throw new MissingApplyCopyRpcError();
    }
    if (error.code === '42501') throw new Error('当前账号或活动状态无法套用地图。');
    if (isConflictCode(error.code)) throw new Error('地图或展厅配置已更新，请重新读取后套用。');
    if (error.code === '23505') throw new Error('这个展厅当天已有活动地图，请先核对替换匹配。');
    if (error.code === '23503') throw new Error('地图、底图或展厅暂不可用，请重新读取后套用。');
    if (error.code === '22023' || error.code === '23514') throw new Error('地图内容或活动日期不符合套用要求，请核对摊位、展厅和底图。');
    if (error.code === '57014') throw new Error('套用大型地图超时，服务器未能及时完成处理，请稍后重试同一份地图。');
    throw new Error('套用结果暂未确认，请重试同一份地图。');
  }), selected);
  const expectedResultRevision = Math.max(1, snapshot.expectedConfigurationRevision) + 1;
  if (row.hall.id !== snapshot.hallId || snapshot.eventDay && row.eventDay !== snapshot.eventDay ||
    !row.publishedMapId || row.configurationRevision !== expectedResultRevision) throw new Error('套用的活动地图或配置版本无法核对，请重新读取。');
  return row;
}

export async function copyActivityDraftToDay(client: SupabaseClient, scope: CloudMapScope, input: ApplySavedActivityMapInput, signal?: AbortSignal) {
  return applyActivityMap(client, scope, { ...input, sourceId: input.draftId, sourceRevision: input.draftRevision }, signal, 'copy_activity_draft_to_day');
}

export async function applyMapTemplateRevision(client: SupabaseClient, scope: CloudMapScope, input: ApplyMapTemplateInput, signal?: AbortSignal): Promise<EventMapHallConfiguration> {
  const snapshot = { ...input };
  const payload = { ...snapshot, sourceId: snapshot.templateId, sourceRevision: snapshot.templateRevision };
  let row: EventMapHallConfiguration;
  try {
    row = await applyActivityMap(client, scope, payload, signal, 'apply_activity_map_copy_for_day');
  } catch (error) {
    if (!(error instanceof MissingApplyCopyRpcError)) throw error;
    row = await applyActivityMap(client, scope, payload, signal, 'apply_activity_map_for_day');
  }
  const detachedCopy = Boolean(
    row.draft && row.draft.id !== snapshot.templateId.toLowerCase() && row.draft.revision === 1 &&
    row.draft.eventId === scope.eventId?.toLowerCase() && !row.draft.source && !row.source &&
    (row.publishedDraftRevision === undefined || row.publishedDraftRevision === 1),
  );
  const legacySnapshot = Boolean(
    !row.draft && row.source?.templateId === snapshot.templateId.toLowerCase() && row.source.templateRevision === snapshot.templateRevision,
  );
  if (!detachedCopy && !legacySnapshot) {
    throw new Error('套用模板的来源或活动独立副本无法核对，请重新读取。');
  }
  return row;
}

export async function applySavedActivityMap(client: SupabaseClient, scope: CloudMapScope, input: ApplySavedActivityMapInput, signal?: AbortSignal): Promise<EventMapHallConfiguration> {
  const snapshot = { ...input };
  const row = await applyActivityMap(client, scope, { ...snapshot, sourceId: snapshot.draftId, sourceRevision: snapshot.draftRevision }, signal);
  if (row.draft && (row.draft.id !== snapshot.draftId.toLowerCase() || row.draft.revision !== snapshot.draftRevision ||
    (row.publishedDraftRevision !== undefined && row.publishedDraftRevision !== snapshot.draftRevision))) {
    throw new Error('套用的活动草稿版本无法核对，请重新读取。');
  }
  return row;
}

export async function cancelMapTemplateApplication(client: SupabaseClient, scope: CloudMapScope, input: CancelMapTemplateInput, signal?: AbortSignal): Promise<EventMapHallConfiguration> {
  const selected = eventScope({ ...scope }), snapshot = { ...input };
  requireIds(snapshot.hallId, snapshot.draftId, snapshot.operationId);
  validateRevision(snapshot.expectedConfigurationRevision);
  if (snapshot.eventDay !== null && !isEventDay(snapshot.eventDay)) throw new Error('请选择有效的活动日期。');
  const row = decodeEventMapConfigurationRow(await rpc(client, selected, 'cancel_event_map_template_for_day', { p_team_id: selected.teamId,
    p_event_id: selected.eventId, p_hall_id: snapshot.hallId, p_draft_id: snapshot.draftId,
    p_expected_configuration_revision: snapshot.expectedConfigurationRevision, p_operation_id: snapshot.operationId, p_event_day: snapshot.eventDay }, signal), selected);
  if (row.hall.id !== snapshot.hallId || row.eventDay !== snapshot.eventDay || row.draft || row.source || row.publishedMapId ||
    row.configurationRevision !== snapshot.expectedConfigurationRevision + 1) throw new Error('取消套用的活动地图配置无法核对，请重新读取。');
  return row;
}

export async function unapplyActivityMap(
  client: SupabaseClient,
  scope: CloudMapScope,
  input: UnapplyActivityMapInput,
  signal?: AbortSignal,
): Promise<UnapplyActivityMapResult> {
  const selected = eventScope({ ...scope });
  requireIds(input.hallId, input.operationId);
  if (input.expectedTaskCount !== undefined && (!Number.isSafeInteger(input.expectedTaskCount) || input.expectedTaskCount < 0)) {
    throw new Error('待办任务数量参数无效，请重新确认。');
  }
  const hasNullOnly = input.eventDays.length === 0 || (input.eventDays.length === 1 && input.eventDays[0] === null);
  const days = hasNullOnly ? null : input.eventDays.map(day => {
    if (!isEventDay(day)) throw new Error('请选择有效的活动日期。');
    return day;
  });
  if (days && new Set(days).size !== days.length) throw new Error('请勿重复选择相同活动日期。');
  const expectedTargetsPayload = input.expectedTargets?.length
    ? input.expectedTargets.map(target => {
      if (target.eventDay !== null && !isEventDay(target.eventDay)) throw new Error('请选择有效的活动日期。');
      if (target.expectedConfigurationRevision !== undefined) validateRevision(target.expectedConfigurationRevision, true);
      if (target.expectedMapId !== undefined && target.expectedMapId !== null) requireIds(target.expectedMapId);
      if (target.expectedVersionId !== undefined && target.expectedVersionId !== null) requireIds(target.expectedVersionId);
      return {
        eventDay: target.eventDay,
        ...(target.expectedConfigurationRevision !== undefined
          ? { expectedConfigurationRevision: target.expectedConfigurationRevision } : {}),
        ...(target.expectedMapId !== undefined ? { expectedMapId: target.expectedMapId } : {}),
        ...(target.expectedVersionId !== undefined ? { expectedVersionId: target.expectedVersionId } : {}),
      };
    })
    : undefined;
  const data = record(await rpc(client, selected, 'unapply_activity_map', {
    p_team_id: selected.teamId,
    p_event_id: selected.eventId,
    p_hall_id: input.hallId,
    p_event_days: days,
    p_operation_id: input.operationId,
    p_confirm_unmap_tasks: Boolean(input.confirmUnmapTasks),
    p_expected_task_count: input.expectedTaskCount ?? null,
    ...(expectedTargetsPayload ? { p_expected_targets: expectedTargetsPayload } : {}),
  }, signal, error => {
    if (!error) return;
    if (error.code === '42501') throw new Error('当前账号或活动状态无权取消套用活动地图。');
    if (isConflictCode(error.code)) throw new Error('活动地图配置已在其他页面更新，请重新读取后再操作。');
    if (error.code === '23503') throw new Error('展厅或活动地图已不可用，请重新读取。');
    if (error.code === '22023') throw new Error('取消套用参数无效，请核对举办日期后重试。');
    throw new Error('取消套用活动地图的结果尚未确认，请重试。');
  }));
  if (data.teamId !== selected.teamId.toLowerCase() || data.eventId !== selected.eventId.toLowerCase() || data.hallId !== input.hallId.toLowerCase()) {
    throw new Error('无法核对取消套用的展厅范围，请重新读取。');
  }
  if (data.unapplied === false) {
    if (data.reason === 'settled_day') throw new Error('该日程已正式结算冻结，无法取消套用活动地图。');
    if (data.reason === 'purchased_tasks') throw new Error('该展厅当天已有实购或采购记录，无法取消套用活动地图。');
    if (data.reason === 'active_tasks' && typeof data.activeTaskCount === 'number' && Number.isSafeInteger(data.activeTaskCount) && data.activeTaskCount > 0) {
      return { unapplied: false, reason: 'active_tasks', activeTaskCount: data.activeTaskCount };
    }
    throw new Error('当前无法取消套用该活动地图，请刷新核对。');
  }
  if (data.unapplied !== true || !Array.isArray(data.configurations)) {
    throw new Error('取消套用活动地图的结果无法核对，请重新读取。');
  }
  return {
    unapplied: true,
    unappliedMapCount: typeof data.unappliedMapCount === 'number' ? data.unappliedMapCount : 0,
    unmappedTaskCount: typeof data.unmappedTaskCount === 'number' ? data.unmappedTaskCount : 0,
    activeTaskCount: typeof data.activeTaskCount === 'number' ? data.activeTaskCount : 0,
    configurations: data.configurations.map(row => decodeEventMapConfigurationRow(row, selected)),
    revision: typeof data.revision === 'string' ? data.revision : '0',
  };
}

export async function applyActivityMapWithPreferences(
  client: SupabaseClient,
  scope: CloudMapScope,
  input: ApplyActivityMapWithPreferencesInput,
  signal?: AbortSignal,
): Promise<ApplyActivityMapWithPreferencesResult> {
  const selected = eventScope({ ...scope });
  requireIds(input.hallId, input.sourceId, input.operationId);
  validateRevision(input.sourceRevision);
  if (!input.dayPlans.length) throw new Error('请至少选择一个要套用的举办日。');
  const seenDays = new Set<string>();
  const dayPlansPayload = input.dayPlans.map(plan => {
    const key = plan.eventDay ?? '__undated__';
    if (seenDays.has(key)) throw new Error('套用日程包含重复日期，请重新核对。');
    seenDays.add(key);
    if (plan.eventDay !== null && !isEventDay(plan.eventDay)) throw new Error('请选择有效的活动日期。');
    validateRevision(plan.expectedConfigurationRevision, true);
    if (!isName(plan.mapName)) throw new Error('请填写有效的活动地图显示名称（1–200 字）。');
    if (plan.replaceMapId !== undefined) {
      requireIds(plan.replaceMapId, plan.expectedVersionId ?? '');
    }
    return {
      eventDay: plan.eventDay,
      expectedConfigurationRevision: plan.expectedConfigurationRevision,
      mapName: plan.mapName.trim(),
      boothHyphenated: Boolean(plan.boothHyphenated),
      ...(plan.replaceMapId ? { replaceMapId: plan.replaceMapId, expectedVersionId: plan.expectedVersionId } : {}),
    };
  });
  const data = record(await rpc(client, selected, 'apply_activity_map_with_preferences', {
    p_team_id: selected.teamId,
    p_event_id: selected.eventId,
    p_hall_id: input.hallId,
    p_source_id: input.sourceId,
    p_source_revision: input.sourceRevision,
    p_day_plans: dayPlansPayload,
    p_operation_id: input.operationId,
  }, signal, error => {
    if (!error) return;
    if (error.code === '42501') throw new Error('当前账号或活动状态无法套用地图。');
    if (isConflictCode(error.code)) throw new Error('地图或展厅配置已在其他页面更新，请重新读取后套用。');
    if (error.code === '23505') throw new Error('目标日程已有活动地图，请刷新后核对替换匹配。');
    if (error.code === '23503') throw new Error('地图模板、底图或展厅暂不可用，请重新读取后套用。');
    if (error.code === '23514') throw new Error('既有任务摊位无法按新地图编号唯一匹配，本次套用已全部中止。');
    if (error.code === '22023') throw new Error('地图名称、格式或举办日不符合套用要求，请核对后重试。');
    if (error.code === '57014') throw new Error('套用大型地图超时，服务器未能及时完成处理，请稍后重试。');
    throw new Error('套用结果暂未确认，请重试本次操作。');
  }));
  if (data.teamId !== selected.teamId.toLowerCase() || data.eventId !== selected.eventId.toLowerCase()
    || data.hallId !== input.hallId.toLowerCase() || !Array.isArray(data.results)) {
    throw new Error('套用活动地图的结果无法核对，请重新读取。');
  }
  const results: ApplyActivityMapDayResult[] = data.results.map(item => {
    const entry = record(item);
    if (!isId(entry.mapId) || typeof entry.mapName !== 'string' || typeof entry.boothHyphenated !== 'boolean'
      || typeof entry.boothCount !== 'number' || (entry.action !== 'apply' && entry.action !== 'replace')) {
      throw new Error('套用结果条目无法核对，请重新读取。');
    }
    return {
      eventDay: typeof entry.eventDay === 'string' ? entry.eventDay : null,
      action: entry.action,
      mapId: entry.mapId,
      mapName: entry.mapName,
      boothHyphenated: entry.boothHyphenated,
      boothCount: entry.boothCount,
      configuration: decodeEventMapConfigurationRow(entry.configuration, selected),
    };
  });
  return {
    hallId: input.hallId.toLowerCase(),
    results,
    revision: typeof data.revision === 'string' ? data.revision : '0',
  };
}
