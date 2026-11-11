import type { SupabaseClient } from '@supabase/supabase-js';
import { serializeMapTemplateFile, validMapImageSize, type MapTemplateBackground, type MapTemplateFile } from '../domain/map-template-file.ts';
import type { BoothHitArea, BoothUnit, EventMapSnapshot, NumberingRule } from '../domain/types.ts';
import { readCloudRows } from './cloud-rows.ts';
import type { TemplateImage } from './map-template-package.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type EventMapRow = {
  id: string;
  name: string;
  event_day?: string | null;
  hall: { id: string; name: string; venue: { id: string; name: string } | null } | null;
  template: { version: number } | null;
};

export type EventBoothRow = { id: string; code: string; geometry: BoothHitArea & { rotation?: number } };
export type HallRow = { id: string; name: string; venue_id: string };
export type EventMapLocation = { teamId: string; eventId: string; mapId: string; taskId?: string; view?: 'deferred' | 'chat'; chatRoomId?: string };
type Background = MapTemplateBackground & { path?: string };
type PublishMapInput = Omit<EventMapLocation, 'mapId'> & {
  operationId: string;
  eventDay?: string | null;
  location: { venueId: string; hallId: string; hallName: string };
  file: MapTemplateFile;
  image?: TemplateImage;
  expectedUserId?: string;
};
export type PublishedMap = { id: string; hall_id: string; booth_count: number; revision: string };
export type MapReplacementPreview = {
  template_version_id: string;
  blocked: string[];
  matched_count: number;
  booth_count: number;
};
type MapReplacementTarget = {
  teamId: string; eventId: string; mapId: string; templateId: string; templateRevision: number; expectedUserId: string;
};

const imageBucket = 'stallrun-event-maps';
const uuidPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const fieldPattern = new RegExp(`^#field/(${uuidPattern})/(${uuidPattern})/(${uuidPattern})(?:\\?([^#]+))?$`, 'i');
const uuid = new RegExp(`^${uuidPattern}$`, 'i');

export function eventFieldLocation(hash: string): EventMapLocation | null {
  const match = fieldPattern.exec(hash);
  if (!match) return null;
  const params = new URLSearchParams(match[4]);
  if ([...params.keys()].some(key => !['task', 'view', 'room'].includes(key) || params.getAll(key).length !== 1)) return null;
  const task = params.get('task');
  const view = params.get('view');
  const room = params.get('room');
  if ((task !== null && !uuid.test(task)) || (view !== null && view !== 'deferred' && view !== 'chat') ||
    (room !== null && (view !== 'chat' || !uuid.test(room)))) return null;
  return { teamId: match[1].toLowerCase(), eventId: match[2].toLowerCase(), mapId: match[3].toLowerCase(),
    ...(task ? { taskId: task.toLowerCase() } : {}), ...(view ? { view } : {}), ...(room ? { chatRoomId: room.toLowerCase() } : {}) };
}

export function eventFieldHash({ teamId, eventId, mapId, taskId, view, chatRoomId }: EventMapLocation): string {
  const params = new URLSearchParams();
  if (view) params.set('view', view);
  if (taskId) params.set('task', taskId);
  if (view === 'chat' && chatRoomId) params.set('room', chatRoomId);
  return `#field/${teamId}/${eventId}/${mapId}${params.size ? `?${params}` : ''}`;
}

const mapReadErrors = ['地图暂时无法读取。', '地图清单有变化，请重新读取。'] as const;
const tokyoDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });
export class FieldMapUnavailableError extends Error {
  constructor() { super('此地图不可用，请回到活动工作区核对访问权限。'); }
}

export function defaultEventMap(maps: readonly EventMapRow[], today = tokyoDay.format(new Date())) {
  const days = [...new Set(maps.flatMap(map => map.event_day ? [map.event_day] : []))].sort();
  const day = days.find(date => date >= today) ?? days.at(-1);
  return maps.find(map => map.event_day === day) ?? maps[0];
}

export function loadEventMaps(client: SupabaseClient, teamId: string, eventId: string, signal: AbortSignal): Promise<EventMapRow[]> {
  return readCloudRows(async (from, to) => {
    const result = await client.from('event_maps')
      .select('id,name,event_day,hall:halls(id,name,venue:venues(id,name)),template:template_versions(version)', { count: 'exact' })
      .eq('team_id', teamId).eq('event_id', eventId)
      .order('name').order('id').range(from, to).abortSignal(signal)
      .overrideTypes<EventMapRow[], { merge: false }>();
    if (result.error?.code === '42501') throw new FieldMapUnavailableError();
    return result;
  }, ...mapReadErrors);
}

export function loadTemplateHalls(client: SupabaseClient, teamId: string, signal: AbortSignal) {
  return readCloudRows((from, to) => client.from('halls').select('id,name,venue_id', { count: 'exact' }).eq('team_id', teamId)
    .order('name').order('id').range(from, to).abortSignal(signal).overrideTypes<HallRow[], { merge: false }>(), '展厅暂时无法读取。');
}

export function loadEventBooths(client: SupabaseClient, teamId: string, eventId: string, eventMapId: string, signal: AbortSignal): Promise<EventBoothRow[]> {
  return readCloudRows((from, to) => client.from('event_booths')
    .select('id,code:normalized_booth_code,geometry', { count: 'exact' })
    .eq('team_id', teamId).eq('event_id', eventId).eq('event_map_id', eventMapId)
    .order('normalized_booth_code').order('id').range(from, to).abortSignal(signal)
    .overrideTypes<EventBoothRow[], { merge: false }>(), ...mapReadErrors);
}

async function uploadEventMapImage(client: SupabaseClient, path: string, image: TemplateImage, bearer?: string) {
  const bucket = client.storage.from(imageBucket);
  if (bearer) bucket.setHeader('Authorization', bearer);
  const { error } = await bucket.upload(path, image.blob, { contentType: image.blob.type, upsert: false });
  const code = error && 'code' in error ? error.code : undefined;
  if (error && error.status !== 409 && error.statusCode !== '409' && code !== 'Duplicate' && code !== 'ResourceAlreadyExists') {
    throw new Error('底图上传结果暂未确认。请重试同一份地图。');
  }
}

function isPublishedMap(value: unknown): value is PublishedMap {
  if (!value || typeof value !== 'object') return false;
  const map = value as Partial<PublishedMap>;
  return typeof map.id === 'string' && typeof map.hall_id === 'string' && Number.isSafeInteger(map.booth_count) && typeof map.revision === 'string';
}

export async function publishEventMap(client: SupabaseClient, input: PublishMapInput, signal?: AbortSignal): Promise<PublishedMap> {
  signal?.throwIfAborted();
  const { teamId, eventId, operationId, expectedUserId } = input;
  const location = { ...input.location };
  const file = JSON.parse(serializeMapTemplateFile(input.file)) as MapTemplateFile;
  const image = input.image && { ...input.image };
  if (!file.cells.length) throw new Error('地图至少需要一个摊位。');
  const bearer = expectedUserId ? await mapRequestBearer(client, expectedUserId, signal) : undefined;
  async function checkOwner() {
    signal?.throwIfAborted();
    if (expectedUserId) await mapRequestBearer(client, expectedUserId, signal);
  }
  let background: Background | undefined = file.background;
  if (image) {
    if (!background || background.width !== image.width || background.height !== image.height) throw new Error('底图尺寸与草稿不符，请重新上传底图。');
    const path = `${teamId}/${eventId}/${operationId}`;
    await uploadEventMapImage(client, path, image, bearer);
    background = { ...background, path };
  }
  await checkOwner();
  const request = client.rpc(input.eventDay === undefined ? 'publish_event_map' : 'publish_event_map_for_day', {
    p_team_id: teamId, p_event_id: eventId, p_operation_id: operationId,
    ...(input.eventDay === undefined ? {} : { p_event_day: input.eventDay }),
    p_venue_id: location.venueId, p_hall_id: location.hallId, p_hall_name: location.hallName,
    p_name: file.name, p_cells: file.cells, p_rules: file.numbering, p_background: background ?? {}, p_groups: file.groups ?? [],
  });
  if (bearer) request.setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await checkOwner();
  if (error?.code === '42501') throw new Error('当前账号无权发布这场活动的地图。');
  if (error?.code === '23505') throw new Error('这个展厅在所选日期已有已发布地图。请在「活动地图」里查看。');
  if (error?.code === '23503') throw new Error('云端会场或底图暂不可用，请核对所选会场后重试。');
  if (error?.code === '22023') throw new Error('地图内容不符合发布要求。请核对展厅、摊位和底图后重新保存。');
  if (error || !isPublishedMap(data)) {
    throw new Error('发布结果暂未确认。请重试发布同一份草稿。');
  }
  return data;
}

function replacementArgs({ teamId, eventId, mapId, templateId, templateRevision }: MapReplacementTarget) {
  return { p_team_id: teamId, p_event_id: eventId, p_map_id: mapId, p_template_id: templateId, p_template_revision: templateRevision };
}

export async function previewEventMapReplacement(client: SupabaseClient, input: MapReplacementTarget, signal: AbortSignal): Promise<MapReplacementPreview> {
  const bearer = await mapRequestBearer(client, input.expectedUserId, signal);
  const { data, error } = await client.rpc('preview_event_map_replacement', replacementArgs(input))
    .setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, input.expectedUserId, signal);
  if (error?.code === '42501') throw new Error('当前账号无权更换这场活动的地图。');
  if (error?.code === '22023') throw new Error('模板内容不符合发布要求，请检查摊位和编号。');
  if (error || !data || !uuid.test(data.template_version_id ?? '') || !Array.isArray(data.blocked) ||
    !data.blocked.every((code: unknown) => typeof code === 'string') ||
    !Number.isSafeInteger(data.matched_count) || !Number.isSafeInteger(data.booth_count)) {
    throw new Error('暂时无法核对地图匹配，请重新预览。');
  }
  return data;
}

export async function replaceEventMap(client: SupabaseClient, input: MapReplacementTarget & {
  operationId: string; expectedVersionId: string; image?: TemplateImage;
}, signal: AbortSignal): Promise<PublishedMap> {
  const bearer = await mapRequestBearer(client, input.expectedUserId, signal);
  if (input.image) {
    await uploadEventMapImage(client, `${input.teamId}/${input.eventId}/${input.operationId}`, input.image, bearer);
    await mapRequestBearer(client, input.expectedUserId, signal);
  }
  const { data, error } = await client.rpc('replace_event_map', { ...replacementArgs(input),
    p_expected_version_id: input.expectedVersionId, p_operation_id: input.operationId,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, input.expectedUserId, signal);
  if (error?.code === '42501') throw new Error('当前账号或活动状态无法更换地图。');
  if (error?.code === '40001' || error?.code === '23514') throw new Error('地图或摊位匹配已变化，请重新核对匹配。');
  if (error?.code === '23503') throw new Error('地图模板或底图暂不可用，请重新预览。');
  if (error || !isPublishedMap(data)) throw new Error('更换结果暂未确认。请重试同一份地图。');
  return data;
}

type MapDetailRow = {
  id: string; hall_id: string; name: string; created_at: string; template_version_id: string;
  event_day: string | null;
  hall: { name: string; venue: { name: string } | null } | null;
  event: { name: string } | null;
  template: { template_id: string } | null;
  schema_version: number;
  rules: NumberingRule;
  units: BoothUnit[];
  background: Background | Record<string, never>;
};

export async function loadEventMapVersionId(client: SupabaseClient, { teamId, eventId, mapId }: EventMapLocation, signal: AbortSignal) {
  const { data, error } = await client.from('event_maps').select('template_version_id')
    .eq('team_id', teamId).eq('event_id', eventId).eq('id', mapId).abortSignal(signal).maybeSingle()
    .overrideTypes<{ template_version_id: string }, { merge: false }>();
  if (error?.code === '42501') return null;
  if (error) throw new Error('地图版本暂时无法确认。');
  return data?.template_version_id ?? null;
}

async function readEventFieldMap(client: SupabaseClient, { teamId, eventId, mapId }: EventMapLocation, signal: AbortSignal) {
  const result = await client.from('event_maps')
    .select('id,hall_id,name,event_day,created_at,template_version_id,schema_version:template_snapshot->schemaVersion,rules:template_snapshot->rules,units:template_snapshot->units,background:template_snapshot->background,hall:halls(name,venue:venues(name)),event:events(name),template:template_versions(template_id)')
    .eq('team_id', teamId).eq('event_id', eventId).eq('id', mapId).abortSignal(signal).maybeSingle()
    .overrideTypes<MapDetailRow, { merge: false }>();
  if (result.error?.code === '42501') throw new FieldMapUnavailableError();
  if (result.error) throw new Error('活动地图暂时无法读取，请重试。');
  const row = result.data;
  if (!row?.event || !row.hall || !row.template) throw new FieldMapUnavailableError();

  const { path, ...metadata } = row.background;
  const background = Object.keys(metadata).length ? metadata as MapTemplateBackground : undefined;
  const [imageTeam, imageEvent, imageId, ...rest] = path?.split('/') ?? [];
  if (row.schema_version !== 1 || !Array.isArray(row.units) || !row.units.length || !row.rules ||
    (background && (!validMapImageSize(background.width, background.height) || typeof background.opacity !== 'number' || background.opacity < 0 || background.opacity > 1)) ||
    (path && (!background || imageTeam !== teamId || imageEvent !== eventId || !uuid.test(imageId ?? '') || rest.length))) {
    throw new Error('无法识别已发布地图的格式。');
  }

  const rows = await loadEventBooths(client, teamId, eventId, mapId, signal);
  const versionId = await loadEventMapVersionId(client, { teamId, eventId, mapId }, signal);
  if (!versionId) throw new FieldMapUnavailableError();
  if (versionId !== row.template_version_id) return undefined;
  const booths = new Map(rows.map(booth => [booth.code, booth]));
  const expected = row.units;
  if (booths.size !== expected.length || expected.some(unit => !booths.has(unit.code))) throw new Error('发布地图的摊位编号不完整，请重试读取。');
  const map: EventMapSnapshot = {
    id: row.id, eventId, hallId: row.hall_id, name: row.name, createdAt: new Date(row.created_at).toISOString(),
    templateId: row.template.template_id, templateVersionId: row.template_version_id, numbering: row.rules,
    units: expected.map(unit => {
      const booth = booths.get(unit.code)!;
      return { ...unit, id: booth.id, hitArea: booth.geometry };
    }),
  };
  let image: Blob | undefined;
  if (path) {
    const result = await client.storage.from(imageBucket).download(path, {}, { signal, cache: 'no-store' });
    if (result.error || !result.data) throw new Error('已发布底图暂时无法读取，请重试。');
    image = result.data;
  }
  return { map, eventDay: row.event_day ?? null, eventName: row.event.name, venueName: row.hall.venue?.name, hallName: row.hall.name, background, image };
}

export async function loadEventFieldMap(client: SupabaseClient, location: EventMapLocation, signal: AbortSignal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const map = await readEventFieldMap(client, location, signal);
    if (map) return map;
  }
  throw new Error('活动地图正在更新，请稍候重试。');
}
