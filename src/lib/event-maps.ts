import Dexie, { type Table } from 'dexie';
import { isConflictCode } from './conflict-code.ts';
import { uploadManagedMedia, downloadManagedMediaBlob } from './media-storage.ts';
import { readFieldAttachmentBytes } from './field-media-cache.ts';
import { MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS } from './field-image-bytes.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { validMapCellLabelStyle, validMapLabelStyle, type MapLabelStyle } from '../domain/map-label-style.ts';
import { validMapImageSize, type MapTemplateBackground } from '../domain/map-template-file.ts';
import { validMapZoomRule, type MapZoomRule } from '../domain/map-zoom-rule.ts';
import type { BoothHitArea, BoothUnit, EventMapSnapshot, NumberingRule } from '../domain/types.ts';
import { readCloudRows } from './cloud-rows.ts';
import { orderFieldEventMaps } from './field-event-menu.ts';
import type { TemplateImage } from './map-template-package.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { DictionaryMismatch, loadBoothDictionaries } from './map-booth-dictionary-cache.ts';
import { isAccessLostError, isSessionAccountChangedError } from './field-sync-watermarks.ts';

export type EventMapRow = {
  id: string;
  name: string;
  event_day?: string | null;
  published_booth_count?: number | null;
  template_version_id?: string;
  template_content_hash?: string;
  created_at?: string;
  venue_sort_order?: number | null;
  hall_sort_order?: number | null;
  event?: { name: string } | null;
  hall: { id: string; name: string; sort_order?: number | null; venue: { id: string; name: string; sort_order?: number | null } | null } | null;
  template: { version: number; template_id?: string } | null;
};

export type EventBoothRow = { id: string; code: string; geometry: BoothHitArea & { rotation?: number } };
export type HallRow = { id: string; name: string; venue_id: string };
export type EventMapLocation = { teamId: string; eventId: string; mapId: string; taskId?: string; taskReferenceKind?: 'booth'; view?: 'deferred' | 'chat'; chatRoomId?: string };
type Background = MapTemplateBackground & { path?: string; bucket?: string };
export type PublishedMap = {
  id: string;
  hall_id: string;
  event_day?: string | null;
  booth_count: number;
  revision: string;
  draft_id?: string;
  draft_revision?: number;
};
export type EventMapBackgroundRef = {
  bucket: string;
  path?: string;
  templateVersionId?: string;
  name?: string;
  width?: number;
  height?: number;
  opacity?: number;
};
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
const draftImageBucket = 'stallrun-map-drafts';
const uuidPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const fieldPattern = new RegExp(`^#field/(${uuidPattern})/(${uuidPattern})/(${uuidPattern})(?:\\?([^#]+))?$`, 'i');
const uuid = new RegExp(`^${uuidPattern}$`, 'i');

const safeLangParam = /^[a-zA-Z0-9_-]{2,16}$/;

export function eventFieldLocation(hash: string): EventMapLocation | null {
  const match = fieldPattern.exec(hash);
  if (!match) return null;
  const params = new URLSearchParams(match[4]);
  if ([...params.keys()].some(key => !['task', 'ref', 'view', 'room', 'lang'].includes(key) || params.getAll(key).length !== 1)) return null;
  const lang = params.get('lang');
  if (lang !== null && !safeLangParam.test(lang)) return null;
  const task = params.get('task');
  const reference = params.get('ref');
  const view = params.get('view');
  const room = params.get('room');
  if ((task !== null && !uuid.test(task)) || (reference !== null && (!task || reference !== 'booth')) ||
    (view !== null && view !== 'deferred' && view !== 'chat') ||
    (room !== null && (view !== 'chat' || !uuid.test(room)))) return null;
  return { teamId: match[1].toLowerCase(), eventId: match[2].toLowerCase(), mapId: match[3].toLowerCase(),
    ...(task ? { taskId: task.toLowerCase() } : {}), ...(reference ? { taskReferenceKind: reference } : {}),
    ...(view ? { view } : {}), ...(room ? { chatRoomId: room.toLowerCase() } : {}) };
}

export function eventFieldHash({ teamId, eventId, mapId, taskId, taskReferenceKind, view, chatRoomId }: EventMapLocation): string {
  const params = new URLSearchParams();
  if (view) params.set('view', view);
  if (taskId) params.set('task', taskId);
  if (taskId && taskReferenceKind) params.set('ref', taskReferenceKind);
  if (view === 'chat' && chatRoomId) params.set('room', chatRoomId);
  return `#field/${teamId}/${eventId}/${mapId}${params.size ? `?${params}` : ''}`;
}

const mapReadErrors = ['地图暂时无法读取。', '地图清单有变化，请重新读取。'] as const;
const tokyoDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });
export class FieldMapUnavailableError extends Error {
  readonly code = '42501';
  constructor() {
    super('此地图不可用，请回到活动工作区核对访问权限。');
    this.name = 'FieldMapUnavailableError';
  }
}
export class MapReplacementSourceMissingError extends Error {
  readonly code = '23503';
  constructor(message = '地图模板或底图暂不可用，请重新预览。') {
    super(message);
    this.name = 'MapReplacementSourceMissingError';
  }
}

export function defaultEventMap(maps: readonly EventMapRow[], today = tokyoDay.format(new Date())) {
  const days = [...new Set(maps.flatMap(map => map.event_day ? [map.event_day] : []))].sort();
  const day = days.find(date => date >= today) ?? days.at(-1);
  const ordered = orderFieldEventMaps(maps);
  return ordered.find(map => map.event_day === day) ?? ordered[0];
}

export async function loadEventMaps(
  client: SupabaseClient,
  teamId: string,
  eventId: string,
  signal: AbortSignal,
  includeFieldMetadata = false,
  options?: { includeOrder?: boolean },
): Promise<EventMapRow[]> {
  if (options?.includeOrder) {
    signal.throwIfAborted();
    const { data, error } = await client.rpc('list_event_maps_ordered', {
      p_team_id: teamId, p_event_id: eventId,
    }).abortSignal(signal);
    signal.throwIfAborted();
    if (!error && Array.isArray(data)) {
      return data as EventMapRow[];
    }
    if (error?.code === '42501') throw new FieldMapUnavailableError();
    if (error && !isMissingRpcError(error)) {
      throw new Error(mapReadErrors[0]);
    }
  }
  const columns = includeFieldMetadata
    ? 'id,name,event_day,template_version_id,template_content_hash,created_at,published_booth_count,event:events(name),hall:halls(id,name,venue:venues(id,name)),template:template_versions(version,template_id)'
    : 'id,name,event_day,template_version_id,hall:halls(id,name,venue:venues(id,name)),template:template_versions(version)';
  return readCloudRows(async (from, to) => {
    const result = await client.from('event_maps')
      .select(columns, { count: 'exact' })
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

export async function loadEventBooths(client: SupabaseClient, teamId: string, eventId: string, eventMapId: string, signal: AbortSignal): Promise<EventBoothRow[]> {
  signal.throwIfAborted();
  const { data, error } = await client.rpc('list_event_map_booths', {
    p_team_id: teamId, p_event_id: eventId, p_map_id: eventMapId,
  }).abortSignal(signal);
  signal.throwIfAborted();
  if (error?.code === '42501') throw new FieldMapUnavailableError();
  if (error || !Array.isArray(data)) throw new Error(mapReadErrors[0]);
  return data;
}


function isPublishedMap(value: unknown): value is PublishedMap {
  if (!value || typeof value !== 'object') return false;
  const map = value as Partial<PublishedMap>;
  return typeof map.id === 'string' && typeof map.hall_id === 'string' && Number.isSafeInteger(map.booth_count) && typeof map.revision === 'string';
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
  if (error?.code === '22023') throw new Error('模板内容不符合套用要求，请检查摊位和编号。');
  if (error?.code === '23503') throw new MapReplacementSourceMissingError('地图模板或底图暂不可用，请重新预览。');
  if (error?.code === '57014') throw new Error('核对大型地图匹配超时，请稍后重新预览。');
  if (error || !data || !uuid.test(data.template_version_id ?? '') || !Array.isArray(data.blocked) ||
    !data.blocked.every((code: unknown) => typeof code === 'string') ||
    !Number.isSafeInteger(data.matched_count) || !Number.isSafeInteger(data.booth_count)) {
    throw new Error('暂时无法核对地图匹配，请重新预览。');
  }
  return data;
}

export async function previewEventMapReplacementWithPreferences(
  client: SupabaseClient,
  input: MapReplacementTarget & { boothHyphenated: boolean },
  signal: AbortSignal,
): Promise<MapReplacementPreview> {
  const bearer = await mapRequestBearer(client, input.expectedUserId, signal);
  const { data, error } = await client.rpc('preview_activity_map_replacement_with_preferences', {
    p_team_id: input.teamId,
    p_event_id: input.eventId,
    p_map_id: input.mapId,
    p_source_id: input.templateId,
    p_source_revision: input.templateRevision,
    p_booth_hyphenated: Boolean(input.boothHyphenated),
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, input.expectedUserId, signal);
  if (error && isMissingRpcError(error)) {
    return previewEventMapReplacement(client, input, signal);
  }
  if (error?.code === '42501') throw new Error('当前账号无权更换这场活动的地图。');
  if (error?.code === '22023') throw new Error('模板内容不符合套用要求，请检查摊位和编号。');
  if (error?.code === '23503') throw new MapReplacementSourceMissingError('地图模板或底图暂不可用，请重新预览。');
  if (error?.code === '57014') throw new Error('核对大型地图匹配超时，请稍后重新预览。');
  if (error || !data || !uuid.test(data.template_version_id ?? '') || !Array.isArray(data.blocked) ||
    !data.blocked.every((code: unknown) => typeof code === 'string') ||
    !Number.isSafeInteger(data.matched_count) || !Number.isSafeInteger(data.booth_count)) {
    throw new Error('暂时无法核对地图匹配，请重新预览。');
  }
  return data;
}

export async function replaceEventMap(client: SupabaseClient, input: MapReplacementTarget & {
  operationId: string; expectedVersionId: string; image?: TemplateImage; reuseDraftBackground?: boolean;
}, signal: AbortSignal): Promise<PublishedMap> {
  const bearer = await mapRequestBearer(client, input.expectedUserId, signal);
  if (input.image && !input.reuseDraftBackground) {
    await uploadManagedMedia(client, imageBucket, `${input.teamId}/${input.eventId}/${input.operationId}`, input.image.blob, signal, { headers: { Authorization: bearer } });
    await mapRequestBearer(client, input.expectedUserId, signal);
  }
  const { data, error } = await client.rpc('replace_event_map', { ...replacementArgs(input),
    p_expected_version_id: input.expectedVersionId, p_operation_id: input.operationId,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, input.expectedUserId, signal);
  if (error?.code === '42501') throw new Error('当前账号或活动状态无法更换地图。');
  if (isConflictCode(error?.code) || error?.code === '23514') throw new Error('地图或摊位匹配已变化，请重新核对匹配。');
  if (error?.code === '23503') throw new MapReplacementSourceMissingError('地图模板或底图暂不可用，请重新预览。');
  if (error?.code === '57014') throw new Error('更换大型地图超时，服务器未能及时完成处理，请稍后重试同一份地图。');
  if (error || !isPublishedMap(data)) throw new Error('更换结果暂未确认。请重试同一份地图。');
  return data;
}

/** Reads the background object reference from a published event map snapshot without downloading the image bytes. */
export async function loadEventMapBackgroundReference(
  client: SupabaseClient,
  { teamId, eventId, mapId }: EventMapLocation,
  signal?: AbortSignal,
): Promise<EventMapBackgroundRef | null> {
  const request = client.from('event_maps')
    .select('template_version_id,background:template_snapshot->background')
    .eq('team_id', teamId).eq('event_id', eventId).eq('id', mapId);
  const { data, error } = await (signal ? request.abortSignal(signal) : request).maybeSingle()
    .overrideTypes<{ template_version_id?: string; background: Background | Record<string, never> }, { merge: false }>();
  if (error?.code === '42501') throw new FieldMapUnavailableError();
  if (error) throw new Error('活动地图底图信息暂时无法读取，请重试。');
  const bg = data?.background;
  if (!bg || typeof bg !== 'object' || !('path' in bg) || typeof bg.path !== 'string' || !bg.path) return null;
  const bucket = typeof bg.bucket === 'string' && bg.bucket ? bg.bucket : imageBucket;
  return {
    bucket,
    path: bg.path,
    templateVersionId: typeof data?.template_version_id === 'string' ? data.template_version_id : undefined,
    name: typeof bg.name === 'string' ? bg.name : undefined,
    width: typeof bg.width === 'number' ? bg.width : undefined,
    height: typeof bg.height === 'number' ? bg.height : undefined,
    opacity: typeof bg.opacity === 'number' ? bg.opacity : undefined,
  };
}

type MapDetailRow = {
  id: string; hall_id: string; name: string; created_at: string; template_version_id: string;
  event_day: string | null;
  hall: { name: string; venue: { name: string } | null } | null;
  event: { name: string } | null;
  template: { template_id: string } | null;
  schema_version: number;
  rules: NumberingRule;
  zoom_rule?: unknown;
  label_style?: unknown;
  cell_label_styles?: unknown;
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

function readCellLabelStyles(value: unknown): EventMapSnapshot['cellLabelStyles'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const styles = Object.entries(value).flatMap(([id, style]) => validMapCellLabelStyle(style) ? [[id, style] as const] : []);
  return styles.length ? Object.fromEntries(styles) : undefined;
}

export function validFieldMapImagePath(teamId: string, eventId: string, bucket: string, path?: string) {
  const segments = typeof path === 'string' ? path.split('/') : [];
  const [first, second, third, fourth] = segments;
  return bucket === imageBucket
    ? path === undefined || (segments.length === 3 && first === teamId && second === eventId && uuid.test(third))
    : bucket === draftImageBucket && segments.length === 4 && uuid.test(first) && second === teamId &&
      (third === 'template' || third === eventId) && /^[0-9a-f]{64}$/u.test(fourth);
}

export type EventMapBackgroundDownloadRef = {
  bucket: string;
  path: string;
};
export class FieldMapVersionChangedError extends Error {
  constructor() { super('活动地图已更新，正在重新读取。'); }
}
type FastFieldMapRow = {
  id: string; hall_id: string; name: string; created_at: string; template_id: string; template_version_id: string;
  event_day: string | null;
  event_name: string | null;
  venue_name: string | null;
  hall_name: string | null;
  schema_version: number;
  rules: NumberingRule;
  zoom_rule?: unknown;
  label_style?: unknown;
  cell_label_styles?: unknown;
  units: BoothUnit[];
  units_complete?: boolean;
  background: Background | Record<string, never>;
};

export async function loadEventFieldMapBackground(
  client: SupabaseClient,
  location: EventMapLocation,
  ref: EventMapBackgroundDownloadRef,
  expectedVersionId: string,
  signal: AbortSignal,
  userId?: string,
): Promise<Blob> {
  const { teamId, eventId, mapId } = location;
  if (!validFieldMapImagePath(teamId, eventId, ref.bucket, ref.path)) {
    throw new Error('无法识别活动地图的底图路径。');
  }
  const download = async (active: AbortSignal) => {
    const bearer = userId ? await mapRequestBearer(client, userId, active) : undefined;
    return downloadManagedMediaBlob(client, ref.bucket, ref.path, active, bearer);
  };
  try {
    const image = userId
      ? await readFieldAttachmentBytes(
          { client, userId, teamId, eventId },
          ref.bucket,
          ref.path,
          download,
          async bytes => bytes.size > 0,
          signal,
        )
      : await withFieldRequestDeadline(signal, download, MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS);
    if (userId) await mapRequestBearer(client, userId, signal);
    return image;
  } catch (error) {
    signal.throwIfAborted();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw error;
    const currentVersion = await withFieldRequestDeadline(
      signal,
      active => loadEventMapVersionId(client, { teamId, eventId, mapId }, active),
      10_000,
    ).catch(() => undefined);
    if (currentVersion === null) throw new FieldMapUnavailableError();
    if (currentVersion && currentVersion !== expectedVersionId) throw new FieldMapVersionChangedError();
    throw error;
  }
}

function isMissingRpcError(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883';
}

function parseBackgroundMetadata(teamId: string, eventId: string, raw: Background | Record<string, never> | null | undefined) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const { path, bucket = imageBucket, ...metadata } = source as Background;
  const background = Object.keys(metadata).length ? metadata as MapTemplateBackground : undefined;
  const validPath = validFieldMapImagePath(teamId, eventId, bucket, path);
  if ((background && (!validMapImageSize(background.width, background.height) || typeof background.opacity !== 'number' || background.opacity < 0 || background.opacity > 1)) ||
    !validPath || (path && !background)) {
    throw new Error('无法识别活动地图的格式。');
  }
  const backgroundRef: EventMapBackgroundDownloadRef | undefined = path ? { bucket, path } : undefined;
  return { background, backgroundRef };
}

async function readEventFieldMapFast(
  client: SupabaseClient,
  location: EventMapLocation,
  signal: AbortSignal,
  downloadBackground: boolean,
  userId?: string,
) {
  const { teamId, eventId, mapId } = location;
  const { data, error } = await client.rpc('get_event_field_map', {
    p_team_id: teamId, p_event_id: eventId, p_map_id: mapId,
  }).abortSignal(signal);
  if (isMissingRpcError(error)) return 'fallback' as const;
  if (error?.code === '42501') throw new FieldMapUnavailableError();
  if (error) throw new Error('活动地图暂时无法读取，请重试。');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new FieldMapUnavailableError();
  const row = data as FastFieldMapRow;
  if (!row.id || !row.event_name || !row.hall_name || !row.template_id || !row.template_version_id) {
    throw new FieldMapUnavailableError();
  }
  const { background, backgroundRef } = parseBackgroundMetadata(teamId, eventId, row.background);
  if (row.schema_version !== 1 || !Array.isArray(row.units) || !row.units.length || !row.rules) {
    throw new Error('无法识别活动地图的格式。');
  }
  if (row.units_complete === false) {
    throw new Error('活动地图的摊位编号不完整，请重试读取。');
  }
  const cellLabelStyles = readCellLabelStyles(row.cell_label_styles);
  const map: EventMapSnapshot = {
    id: row.id, eventId, hallId: row.hall_id, name: row.name, createdAt: new Date(row.created_at).toISOString(),
    templateId: row.template_id, templateVersionId: row.template_version_id, numbering: row.rules,
    ...(validMapZoomRule(row.zoom_rule) ? { zoomRule: row.zoom_rule } : {}),
    ...(validMapLabelStyle(row.label_style) ? { labelStyle: row.label_style } : {}),
    ...(cellLabelStyles ? { cellLabelStyles } : {}),
    units: row.units,
  };
  let image: Blob | undefined;
  if (backgroundRef && downloadBackground) {
    try {
      image = await loadEventFieldMapBackground(client, location, backgroundRef, row.template_version_id, signal, userId);
    } catch (cause) {
      if (cause instanceof FieldMapVersionChangedError) return undefined;
      throw cause;
    }
  }
  return {
    map,
    eventDay: row.event_day ?? null,
    eventName: row.event_name,
    venueName: row.venue_name ?? undefined,
    hallName: row.hall_name,
    background,
    backgroundRef,
    image,
  };
}

async function readEventFieldMap(client: SupabaseClient, location: EventMapLocation, signal: AbortSignal, downloadBackground: boolean, userId?: string) {
  const fast = await readEventFieldMapFast(client, location, signal, downloadBackground, userId);
  if (fast !== 'fallback') return fast;

  const { teamId, eventId, mapId } = location;
  const result = await client.from('event_maps')
    .select('id,hall_id,name,event_day,created_at,template_version_id,schema_version:template_snapshot->schemaVersion,rules:template_snapshot->rules,units:template_snapshot->units,background:template_snapshot->background,zoom_rule:template_snapshot->zoomRule,label_style:template_snapshot->labelStyle,cell_label_styles:template_snapshot->cellLabelStyles,hall:halls(name,venue:venues(name)),event:events(name),template:template_versions(template_id)')
    .eq('team_id', teamId).eq('event_id', eventId).eq('id', mapId).abortSignal(signal).maybeSingle()
    .overrideTypes<MapDetailRow, { merge: false }>();
  if (result.error?.code === '42501') throw new FieldMapUnavailableError();
  if (result.error) throw new Error('活动地图暂时无法读取，请重试。');
  const row = result.data;
  if (!row?.event || !row.hall || !row.template) throw new FieldMapUnavailableError();

  const { background, backgroundRef } = parseBackgroundMetadata(teamId, eventId, row.background);
  if (row.schema_version !== 1 || !Array.isArray(row.units) || !row.units.length || !row.rules) {
    throw new Error('无法识别活动地图的格式。');
  }

  const rows = await loadEventBooths(client, teamId, eventId, mapId, signal);
  const versionId = await loadEventMapVersionId(client, { teamId, eventId, mapId }, signal);
  if (!versionId) throw new FieldMapUnavailableError();
  if (versionId !== row.template_version_id) return undefined;
  const booths = new Map(rows.map(booth => [booth.code, booth]));
  const expected = row.units;
  if (booths.size !== expected.length || expected.some(unit => !booths.has(unit.code))) throw new Error('活动地图的摊位编号不完整，请重试读取。');
  const cellLabelStyles = readCellLabelStyles(row.cell_label_styles);
  const map: EventMapSnapshot = {
    id: row.id, eventId, hallId: row.hall_id, name: row.name, createdAt: new Date(row.created_at).toISOString(),
    templateId: row.template.template_id, templateVersionId: row.template_version_id, numbering: row.rules,
    ...(validMapZoomRule(row.zoom_rule) ? { zoomRule: row.zoom_rule } : {}),
    ...(validMapLabelStyle(row.label_style) ? { labelStyle: row.label_style } : {}),
    ...(cellLabelStyles ? { cellLabelStyles } : {}),
    units: expected.map(unit => {
      const booth = booths.get(unit.code)!;
      return { ...unit, id: booth.id, hitArea: booth.geometry };
    }),
  };
  let image: Blob | undefined;
  if (backgroundRef && downloadBackground) {
    try {
      image = await loadEventFieldMapBackground(client, location, backgroundRef, row.template_version_id, signal, userId);
    } catch (cause) {
      if (cause instanceof FieldMapVersionChangedError) return undefined;
      throw cause;
    }
  }
  return { map, eventDay: row.event_day ?? null, eventName: row.event.name, venueName: row.hall.venue?.name, hallName: row.hall.name, background, backgroundRef, image };
}

export type EventMapGeometryCacheKey = {
  userId: string;
  teamId: string;
  eventId: string;
  mapId: string;
  templateVersionId: string;
};

export type EventMapGeometryScopeKey = Omit<EventMapGeometryCacheKey, 'templateVersionId'>;

export type CachedEventMapGeometryPayload = {
  map: EventMapSnapshot;
  eventDay: string | null;
  eventName: string;
  venueName?: string;
  hallName: string;
  background?: MapTemplateBackground;
  backgroundRef?: EventMapBackgroundDownloadRef;
};

export type EventMapGeometryCacheEntry = EventMapGeometryCacheKey & {
  cachedAt: number;
  payload: CachedEventMapGeometryPayload;
};

export type EventMapGeometrySkeletonUnit = {
  code: string;
  cellId: string;
  prefix: string;
  number: number;
  suffix: string;
  hitArea: BoothHitArea;
};

export type EventMapGeometrySkeleton = {
  templateId: string;
  templateVersionId: string;
  rules: NumberingRule;
  zoomRule?: MapZoomRule;
  labelStyle?: MapLabelStyle;
  cellLabelStyles?: EventMapSnapshot['cellLabelStyles'];
  background?: MapTemplateBackground;
  backgroundRef?: EventMapBackgroundDownloadRef;
  units: EventMapGeometrySkeletonUnit[];
};

export type EventMapGeometrySkeletonCacheKey = {
  userId: string;
  teamId: string;
  templateVersionId: string;
};

export type EventMapGeometrySkeletonCacheEntry = EventMapGeometrySkeletonCacheKey & {
  cachedAt: number;
  skeleton: EventMapGeometrySkeleton;
};

export type EventMapSkeletonAssembly = {
  hallId: string;
  name: string;
  createdAt?: string;
  eventDay: string | null;
  eventName: string;
  venueName?: string;
  hallName: string;
  backgroundRef?: EventMapBackgroundDownloadRef;
  boothIdsByCode: ReadonlyMap<string, string> | readonly { id: string; code: string }[];
};

export interface EventMapGeometryCacheStore {
  get(id: string): Promise<EventMapGeometryCacheEntry | undefined>;
  findByMapScope(mapScope: string): Promise<EventMapGeometryCacheEntry | undefined>;
  put(id: string, mapScope: string, entry: EventMapGeometryCacheEntry): Promise<void>;
  deleteByMapScope(mapScope: string): Promise<void>;
  deleteByMapScopeExcept(mapScope: string, keepId: string): Promise<void>;
  deleteByEventScope?(userId: string, teamId: string, eventId: string): Promise<void>;
  deleteOtherUsers(keepUserId: string): Promise<void>;
  clearAll(): Promise<void>;
  getSkeleton?(id: string): Promise<EventMapGeometrySkeletonCacheEntry | undefined>;
  putSkeleton?(id: string, entry: EventMapGeometrySkeletonCacheEntry): Promise<void>;
}

type StoredEventMapGeometryRecord = EventMapGeometryCacheEntry & {
  id: string;
  mapScope: string;
};

type StoredEventMapGeometrySkeletonRecord = EventMapGeometrySkeletonCacheEntry & {
  id: string;
};

let geometryCacheDb: Dexie | undefined;
let geometryCacheTable: Table<StoredEventMapGeometryRecord, string> | undefined;
let geometrySkeletonTable: Table<StoredEventMapGeometrySkeletonRecord, string> | undefined;

function getGeometryCacheTables(): {
  db: Dexie;
  table: Table<StoredEventMapGeometryRecord, string>;
  skeletons: Table<StoredEventMapGeometrySkeletonRecord, string>;
} | undefined {
  if (typeof indexedDB === 'undefined') return undefined;
  if (!geometryCacheDb || !geometryCacheTable || !geometrySkeletonTable) {
    const db = new Dexie('sokubuy-event-map-geometry-cache');
    db.version(1).stores({ snapshots: 'id, userId, mapScope, cachedAt' });
    db.version(2).stores({
      snapshots: 'id, userId, mapScope, cachedAt',
      skeletons: 'id, userId, teamId, templateVersionId, cachedAt',
    });
    geometryCacheDb = db;
    geometryCacheTable = db.table<StoredEventMapGeometryRecord, string>('snapshots');
    geometrySkeletonTable = db.table<StoredEventMapGeometrySkeletonRecord, string>('skeletons');
  }
  return { db: geometryCacheDb, table: geometryCacheTable, skeletons: geometrySkeletonTable };
}

const defaultEventMapGeometryCacheStore: EventMapGeometryCacheStore = {
  async get(id) {
    const target = getGeometryCacheTables();
    if (!target) return undefined;
    try {
      return await target.table.get(id);
    } catch {
      return undefined;
    }
  },
  async findByMapScope(mapScope) {
    const target = getGeometryCacheTables();
    if (!target) return undefined;
    try {
      const rows = await target.table.where('mapScope').equals(mapScope).toArray();
      if (!rows.length) return undefined;
      rows.sort((a, b) => b.cachedAt - a.cachedAt);
      return rows[0];
    } catch {
      return undefined;
    }
  },
  async put(id, mapScope, entry) {
    const target = getGeometryCacheTables();
    if (!target) return;
    try {
      await target.table.put({ ...entry, id, mapScope });
    } catch { /* Private browsing and quota failures leave network map loading available. */ }
  },
  async deleteByMapScope(mapScope) {
    const target = getGeometryCacheTables();
    if (!target) return;
    try {
      await target.table.where('mapScope').equals(mapScope).delete();
    } catch { /* Storage may be unavailable. */ }
  },
  async deleteByMapScopeExcept(mapScope, keepId) {
    const target = getGeometryCacheTables();
    if (!target) return;
    try {
      const keys = await target.table.where('mapScope').equals(mapScope).primaryKeys();
      const stale = keys.filter(key => key !== keepId);
      if (stale.length) await target.table.bulkDelete(stale);
    } catch { /* Storage may be unavailable. */ }
  },
  async deleteByEventScope(userId, teamId, eventId) {
    const target = getGeometryCacheTables();
    if (!target) return;
    try {
      const stale = await target.table
        .where('userId')
        .equals(userId)
        .filter(row => row.teamId === teamId && row.eventId === eventId)
        .primaryKeys();
      if (stale.length) await target.table.bulkDelete(stale);
    } catch { /* Storage may be unavailable. */ }
  },
  async deleteOtherUsers(keepUserId) {
    const target = getGeometryCacheTables();
    if (!target) return;
    try {
      const stale = await target.table.where('userId').notEqual(keepUserId).primaryKeys();
      if (stale.length) await target.table.bulkDelete(stale);
      const staleSkeletons = await target.skeletons.where('userId').notEqual(keepUserId).primaryKeys();
      if (staleSkeletons.length) await target.skeletons.bulkDelete(staleSkeletons);
    } catch { /* Storage may be unavailable. */ }
  },
  async clearAll() {
    const target = getGeometryCacheTables();
    if (!target) return;
    try {
      await target.table.clear();
      await target.skeletons.clear();
    } catch { /* Storage may be unavailable. */ }
  },
  async getSkeleton(id) {
    const target = getGeometryCacheTables();
    if (!target) return undefined;
    try {
      return await target.skeletons.get(id);
    } catch {
      return undefined;
    }
  },
  async putSkeleton(id, entry) {
    const target = getGeometryCacheTables();
    if (!target) return;
    try {
      await target.skeletons.put({ ...entry, id });
    } catch { /* Storage may be unavailable. */ }
  },
};

export function createMemoryEventMapGeometryCacheStore(): EventMapGeometryCacheStore & { size(): number; skeletonSize(): number } {
  const rows = new Map<string, StoredEventMapGeometryRecord>();
  const skeletonRows = new Map<string, StoredEventMapGeometrySkeletonRecord>();
  return {
    size: () => rows.size,
    skeletonSize: () => skeletonRows.size,
    async get(id) {
      return rows.get(id);
    },
    async findByMapScope(mapScope) {
      let newest: StoredEventMapGeometryRecord | undefined;
      for (const row of rows.values()) {
        if (row.mapScope !== mapScope) continue;
        if (!newest || row.cachedAt >= newest.cachedAt) newest = row;
      }
      return newest;
    },
    async put(id, mapScope, entry) {
      rows.set(id, { ...entry, id, mapScope });
    },
    async deleteByMapScope(mapScope) {
      for (const [key, row] of rows) {
        if (row.mapScope === mapScope) rows.delete(key);
      }
    },
    async deleteByMapScopeExcept(mapScope, keepId) {
      for (const [key, row] of rows) {
        if (row.mapScope === mapScope && key !== keepId) rows.delete(key);
      }
    },
    async deleteByEventScope(userId, teamId, eventId) {
      for (const [key, row] of rows) {
        if (row.userId === userId && row.teamId === teamId && row.eventId === eventId) rows.delete(key);
      }
    },
    async deleteOtherUsers(keepUserId) {
      for (const [key, row] of rows) {
        if (row.userId !== keepUserId) rows.delete(key);
      }
      for (const [key, row] of skeletonRows) {
        if (row.userId !== keepUserId) skeletonRows.delete(key);
      }
    },
    async clearAll() {
      rows.clear();
      skeletonRows.clear();
    },
    async getSkeleton(id) {
      return skeletonRows.get(id);
    },
    async putSkeleton(id, entry) {
      skeletonRows.set(id, { ...entry, id });
    },
  };
}

function nonEmptyKeyPart(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validGeometryScope(scope: EventMapGeometryScopeKey): boolean {
  return nonEmptyKeyPart(scope.userId)
    && nonEmptyKeyPart(scope.teamId)
    && nonEmptyKeyPart(scope.eventId)
    && nonEmptyKeyPart(scope.mapId);
}

function validGeometryKey(key: EventMapGeometryCacheKey): boolean {
  return validGeometryScope(key) && nonEmptyKeyPart(key.templateVersionId);
}

function geometryMapScopeKey(scope: EventMapGeometryScopeKey): string {
  return JSON.stringify([scope.userId, scope.teamId, scope.eventId, scope.mapId]);
}

function geometryCacheId(key: EventMapGeometryCacheKey): string {
  return JSON.stringify([key.userId, key.teamId, key.eventId, key.mapId, key.templateVersionId]);
}

function isValidCachedGeometryPayload(key: EventMapGeometryCacheKey, payload: unknown): payload is CachedEventMapGeometryPayload {
  if (!payload || typeof payload !== 'object') return false;
  const candidate = payload as Partial<CachedEventMapGeometryPayload>;
  if (
    !candidate.map
    || typeof candidate.map !== 'object'
    || candidate.map.id !== key.mapId
    || candidate.map.eventId !== key.eventId
    || candidate.map.templateVersionId !== key.templateVersionId
    || !Array.isArray(candidate.map.units)
    || candidate.map.units.length === 0
    || !candidate.map.numbering
    || typeof candidate.eventName !== 'string'
    || !candidate.eventName
    || typeof candidate.hallName !== 'string'
    || !candidate.hallName
  ) {
    return false;
  }
  if (candidate.backgroundRef) {
    if (
      typeof candidate.backgroundRef.bucket !== 'string'
      || typeof candidate.backgroundRef.path !== 'string'
      || !validFieldMapImagePath(key.teamId, key.eventId, candidate.backgroundRef.bucket, candidate.backgroundRef.path)
    ) {
      return false;
    }
  }
  return true;
}

export async function clearEventMapGeometryCache(
  options?: { keepUserId?: string },
  store: EventMapGeometryCacheStore = defaultEventMapGeometryCacheStore,
): Promise<void> {
  const keepUserId = options?.keepUserId;
  if (nonEmptyKeyPart(keepUserId)) {
    await store.deleteOtherUsers(keepUserId);
  } else {
    await store.clearAll();
  }
}

export async function deleteEventMapGeometryCache(
  scope: EventMapGeometryScopeKey,
  store: EventMapGeometryCacheStore = defaultEventMapGeometryCacheStore,
): Promise<void> {
  if (!validGeometryScope(scope)) return;
  await store.deleteByMapScope(geometryMapScopeKey(scope));
}

export async function deleteEventMapGeometryCacheForEvent(
  scope: { userId: string; teamId: string; eventId: string },
  store: EventMapGeometryCacheStore = defaultEventMapGeometryCacheStore,
): Promise<void> {
  if (!nonEmptyKeyPart(scope.userId) || !nonEmptyKeyPart(scope.teamId) || !nonEmptyKeyPart(scope.eventId)) return;
  if (typeof store.deleteByEventScope === 'function') {
    await store.deleteByEventScope(scope.userId, scope.teamId, scope.eventId);
  }
}

export async function readEventMapGeometryCache(
  key: EventMapGeometryCacheKey,
  store: EventMapGeometryCacheStore = defaultEventMapGeometryCacheStore,
): Promise<CachedEventMapGeometryPayload | undefined> {
  if (!validGeometryKey(key)) return undefined;
  await store.deleteOtherUsers(key.userId);
  const entry = await store.get(geometryCacheId(key));
  if (
    !entry
    || entry.userId !== key.userId
    || entry.teamId !== key.teamId
    || entry.eventId !== key.eventId
    || entry.mapId !== key.mapId
    || entry.templateVersionId !== key.templateVersionId
    || !isValidCachedGeometryPayload(key, entry.payload)
  ) {
    return undefined;
  }
  return structuredClone(entry.payload);
}

function geometrySkeletonCacheId(key: EventMapGeometrySkeletonCacheKey): string {
  return JSON.stringify([key.userId, key.teamId, key.templateVersionId]);
}

function validGeometrySkeletonKey(key: EventMapGeometrySkeletonCacheKey): boolean {
  return nonEmptyKeyPart(key.userId) && nonEmptyKeyPart(key.teamId) && nonEmptyKeyPart(key.templateVersionId);
}

function isValidGeometrySkeleton(key: EventMapGeometrySkeletonCacheKey, skeleton: unknown): skeleton is EventMapGeometrySkeleton {
  if (!skeleton || typeof skeleton !== 'object') return false;
  const candidate = skeleton as Partial<EventMapGeometrySkeleton>;
  if (
    typeof candidate.templateId !== 'string'
    || !candidate.templateId
    || candidate.templateVersionId !== key.templateVersionId
    || !candidate.rules
    || !Array.isArray(candidate.units)
    || candidate.units.length === 0
  ) {
    return false;
  }
  return true;
}

/** Extracts pure template-level geometry (independent of per-day mapId/eventBoothId) for cross-day sharing. */
export function extractEventMapGeometrySkeleton(payload: CachedEventMapGeometryPayload): EventMapGeometrySkeleton {
  const { map, background, backgroundRef } = payload;
  return {
    templateId: map.templateId,
    templateVersionId: map.templateVersionId,
    rules: map.numbering,
    ...(map.zoomRule ? { zoomRule: map.zoomRule } : {}),
    ...(map.labelStyle ? { labelStyle: map.labelStyle } : {}),
    ...(map.cellLabelStyles ? { cellLabelStyles: map.cellLabelStyles } : {}),
    ...(background ? { background } : {}),
    ...(backgroundRef ? { backgroundRef } : {}),
    units: map.units.map(unit => ({
      code: unit.code,
      cellId: unit.cellId,
      prefix: unit.prefix,
      number: unit.number,
      suffix: unit.suffix,
      hitArea: unit.hitArea,
    })),
  };
}

/** Reassembles a full EventMapSnapshot for another day sharing the same `templateVersionId` without reparsing. */
export function assembleEventMapSnapshotFromSkeleton(
  skeleton: EventMapGeometrySkeleton,
  target: {
    mapId: string;
    eventId: string;
    hallId: string;
    name: string;
    createdAt?: string;
    boothIdsByCode: ReadonlyMap<string, string> | readonly { id: string; code: string }[];
  },
): EventMapSnapshot | undefined {
  const lookup = target.boothIdsByCode instanceof Map
    ? target.boothIdsByCode
    : new Map((target.boothIdsByCode as readonly { id: string; code: string }[]).map(item => [item.code, item.id]));
  if (lookup.size !== skeleton.units.length) return undefined;
  const units: BoothUnit[] = [];
  for (const unit of skeleton.units) {
    const id = lookup.get(unit.code);
    if (!id) return undefined;
    units.push({
      id,
      code: unit.code,
      cellId: unit.cellId,
      prefix: unit.prefix,
      number: unit.number,
      suffix: unit.suffix,
      hitArea: structuredClone(unit.hitArea),
    });
  }
  return {
    id: target.mapId,
    eventId: target.eventId,
    hallId: target.hallId,
    name: target.name,
    createdAt: target.createdAt ?? new Date().toISOString(),
    templateId: skeleton.templateId,
    templateVersionId: skeleton.templateVersionId,
    numbering: structuredClone(skeleton.rules),
    ...(skeleton.zoomRule ? { zoomRule: structuredClone(skeleton.zoomRule) } : {}),
    ...(skeleton.labelStyle ? { labelStyle: structuredClone(skeleton.labelStyle) } : {}),
    ...(skeleton.cellLabelStyles ? { cellLabelStyles: structuredClone(skeleton.cellLabelStyles) } : {}),
    units,
  };
}

export async function readEventMapGeometrySkeletonCache(
  key: EventMapGeometrySkeletonCacheKey,
  store: EventMapGeometryCacheStore = defaultEventMapGeometryCacheStore,
): Promise<EventMapGeometrySkeleton | undefined> {
  if (!validGeometrySkeletonKey(key) || !store.getSkeleton) return undefined;
  await store.deleteOtherUsers(key.userId);
  const entry = await store.getSkeleton(geometrySkeletonCacheId(key));
  if (
    !entry
    || entry.userId !== key.userId
    || entry.teamId !== key.teamId
    || entry.templateVersionId !== key.templateVersionId
    || !isValidGeometrySkeleton(key, entry.skeleton)
  ) {
    return undefined;
  }
  return structuredClone(entry.skeleton);
}

export async function writeEventMapGeometrySkeletonCache(
  key: EventMapGeometrySkeletonCacheKey,
  skeleton: EventMapGeometrySkeleton,
  store: EventMapGeometryCacheStore = defaultEventMapGeometryCacheStore,
): Promise<void> {
  if (!validGeometrySkeletonKey(key) || !store.putSkeleton || !isValidGeometrySkeleton(key, skeleton)) return;
  await store.deleteOtherUsers(key.userId);
  await store.putSkeleton(geometrySkeletonCacheId(key), {
    ...key,
    cachedAt: Date.now(),
    skeleton: structuredClone(skeleton),
  });
}

export async function writeEventMapGeometryCache(
  key: EventMapGeometryCacheKey,
  payload: CachedEventMapGeometryPayload,
  store: EventMapGeometryCacheStore = defaultEventMapGeometryCacheStore,
): Promise<void> {
  if (!validGeometryKey(key) || !isValidCachedGeometryPayload(key, payload)) return;
  const id = geometryCacheId(key);
  const mapScope = geometryMapScopeKey(key);
  await store.deleteOtherUsers(key.userId);
  await store.deleteByMapScopeExcept(mapScope, id);
  await store.put(id, mapScope, {
    ...key,
    cachedAt: Date.now(),
    payload: structuredClone(payload),
  });
  await writeEventMapGeometrySkeletonCache(
    { userId: key.userId, teamId: key.teamId, templateVersionId: key.templateVersionId },
    extractEventMapGeometrySkeleton(payload),
    store,
  );
}

export async function peekEventMapGeometryCache(
  scope: EventMapGeometryScopeKey,
  store: EventMapGeometryCacheStore = defaultEventMapGeometryCacheStore,
): Promise<{ templateVersionId: string; payload: CachedEventMapGeometryPayload } | undefined> {
  return peekEventMapGeometryCacheForMap(scope, store);
}

export async function countCachedEventMapGeometries(
  scope: { userId: string; teamId: string; eventId: string },
  maps: readonly { id: string; template_version_id?: string }[],
  store: EventMapGeometryCacheStore = defaultEventMapGeometryCacheStore,
): Promise<{ ready: number; total: number; missingMapIds: string[] }> {
  const unique = new Map<string, { id: string; template_version_id?: string }>();
  for (const map of maps) {
    if (nonEmptyKeyPart(map.id) && !unique.has(map.id)) unique.set(map.id, map);
  }
  const list = [...unique.values()];
  if (!list.length || !nonEmptyKeyPart(scope.userId) || !nonEmptyKeyPart(scope.teamId) || !nonEmptyKeyPart(scope.eventId)) {
    return { ready: 0, total: list.length, missingMapIds: list.map(m => m.id) };
  }
  await store.deleteOtherUsers(scope.userId);
  let ready = 0;
  const missingMapIds: string[] = [];
  for (const map of list) {
    const scopeKey: EventMapGeometryScopeKey = {
      userId: scope.userId,
      teamId: scope.teamId,
      eventId: scope.eventId,
      mapId: map.id,
    };
    const hit = nonEmptyKeyPart(map.template_version_id)
      ? await readEventMapGeometryCache({ ...scopeKey, templateVersionId: map.template_version_id }, store)
      : (await peekEventMapGeometryCacheForMap(scopeKey, store))?.payload;
    if (hit) ready++;
    else missingMapIds.push(map.id);
  }
  return { ready, total: list.length, missingMapIds };
}

async function peekEventMapGeometryCacheForMap(
  scope: EventMapGeometryScopeKey,
  store: EventMapGeometryCacheStore,
): Promise<{ templateVersionId: string; payload: CachedEventMapGeometryPayload } | undefined> {
  if (!validGeometryScope(scope)) return undefined;
  await store.deleteOtherUsers(scope.userId);
  const entry = await store.findByMapScope(geometryMapScopeKey(scope));
  if (
    !entry
    || entry.userId !== scope.userId
    || entry.teamId !== scope.teamId
    || entry.eventId !== scope.eventId
    || entry.mapId !== scope.mapId
    || !nonEmptyKeyPart(entry.templateVersionId)
    || !isValidCachedGeometryPayload(entry, entry.payload)
  ) {
    return undefined;
  }
  return {
    templateVersionId: entry.templateVersionId,
    payload: structuredClone(entry.payload),
  };
}

export type LoadEventFieldMapOptions = {
  expectedTemplateVersionId?: string;
  cacheStore?: EventMapGeometryCacheStore;
  bypassCache?: boolean;
  /** Optional per-day target metadata + booth IDs enabling zero-RPC local assembly from a shared templateVersionId skeleton. */
  skeletonAssembly?: EventMapSkeletonAssembly;
  fieldDirectory?: readonly EventMapRow[];
};

async function resolveFieldMapSkeleton(
  client: SupabaseClient, key: EventMapGeometryCacheKey, signal: AbortSignal,
  options: LoadEventFieldMapOptions, store: EventMapGeometryCacheStore,
) {
  const { userId, teamId, eventId, mapId, templateVersionId } = key;
  const read = (version: string) => readEventMapGeometrySkeletonCache({ userId, teamId, templateVersionId: version }, store);
  if (options.skeletonAssembly) {
    const skeleton = await read(templateVersionId);
    return skeleton && { skeleton, assembly: options.skeletonAssembly };
  }
  const rows = options.fieldDirectory;
  const target = rows?.find(row => row.id === mapId && row.template_version_id === templateVersionId);
  if (!rows || !target?.hall || !target.event?.name || !target.created_at) return;
  const versions = new Set([templateVersionId]);
  // Each daily publication creates a fresh version, even for byte-identical snapshots.
  if (target.template?.template_id && /^[a-f0-9]{64}$/.test(target.template_content_hash ?? '')) {
    for (const row of rows) {
      if (row.template_content_hash === target.template_content_hash && row.template_version_id) versions.add(row.template_version_id);
    }
  }
  for (const version of versions) {
    const skeleton = await read(version);
    signal.throwIfAborted();
    if (!skeleton) continue;
    try {
      const entries = await loadBoothDictionaries([{ mapId, templateVersionId, boothCount: skeleton.units.length }],
        JSON.stringify([userId, teamId, eventId]), signal, async ids => {
          const { data, error } = await client.rpc('get_event_map_booth_dictionary', {
            p_team_id: teamId, p_event_id: eventId, p_map_ids: ids,
          }).abortSignal(signal);
          if (error?.code === '42501') throw new FieldMapUnavailableError();
          if (error && !isMissingRpcError(error)) throw error;
          if (!Array.isArray(data)) throw new DictionaryMismatch();
          return data;
        });
      const dictionary = entries.get(mapId);
      if (!dictionary) return;
      const assembly: EventMapSkeletonAssembly = {
        hallId: target.hall.id, name: target.name, createdAt: target.created_at,
        eventDay: target.event_day ?? null, eventName: target.event.name,
        hallName: target.hall.name, venueName: target.hall.venue?.name,
        boothIdsByCode: new Map(dictionary.booths.map(([id, code]) => [code, id])),
      };
      return { skeleton: { ...skeleton, templateId: target.template?.template_id ?? skeleton.templateId, templateVersionId }, assembly };
    } catch (cause) {
      signal.throwIfAborted();
      if (cause instanceof DictionaryMismatch) return;
      throw cause;
    }
  }
}

async function hydrateCachedFieldMap(
  client: SupabaseClient,
  location: EventMapLocation,
  cached: CachedEventMapGeometryPayload,
  signal: AbortSignal,
  downloadBackground: boolean,
  userId?: string,
) {
  let image: Blob | undefined;
  if (cached.backgroundRef && downloadBackground) {
    try {
      image = await loadEventFieldMapBackground(
        client,
        location,
        cached.backgroundRef,
        cached.map.templateVersionId,
        signal,
        userId,
      );
    } catch (cause) {
      if (cause instanceof FieldMapVersionChangedError) return undefined;
      throw cause;
    }
  }
  return { ...cached, image };
}

export async function loadEventFieldMap(
  client: SupabaseClient,
  location: EventMapLocation,
  signal: AbortSignal,
  downloadBackground = true,
  userId?: string,
  options?: LoadEventFieldMapOptions,
): Promise<CachedEventMapGeometryPayload & { image: Blob | undefined; fromCache?: true }> {
  const cacheStore = options?.cacheStore ?? defaultEventMapGeometryCacheStore;
  const cacheEnabled = nonEmptyKeyPart(userId) && !options?.bypassCache;

  if (cacheEnabled) {
    const scopeKey: EventMapGeometryScopeKey = {
      userId,
      teamId: location.teamId,
      eventId: location.eventId,
      mapId: location.mapId,
    };
    if (nonEmptyKeyPart(options?.expectedTemplateVersionId)) {
      const cached = await readEventMapGeometryCache(
        { ...scopeKey, templateVersionId: options.expectedTemplateVersionId },
        cacheStore,
      );
      if (cached) {
        const hydrated = await hydrateCachedFieldMap(client, location, cached, signal, downloadBackground, userId);
        if (hydrated) return { ...hydrated, fromCache: true as const };
      }
      const reusable = await resolveFieldMapSkeleton(client, { ...scopeKey, templateVersionId: options.expectedTemplateVersionId },
        signal, options, cacheStore);
      if (reusable) {
        const { skeleton, assembly } = reusable;
        const assembledMap = assembleEventMapSnapshotFromSkeleton(skeleton, {
          mapId: location.mapId,
          eventId: location.eventId,
          hallId: assembly.hallId,
          name: assembly.name,
          createdAt: assembly.createdAt,
          boothIdsByCode: assembly.boothIdsByCode,
        });
        const candidateBgRef = assembly.backgroundRef ?? skeleton.backgroundRef;
        const validBgRef = candidateBgRef && validFieldMapImagePath(location.teamId, location.eventId, candidateBgRef.bucket, candidateBgRef.path)
          ? candidateBgRef
          : undefined;
        if (assembledMap && (!candidateBgRef || validBgRef)) {
          const assembledPayload: CachedEventMapGeometryPayload = {
            map: assembledMap,
            eventDay: assembly.eventDay,
            eventName: assembly.eventName,
            venueName: assembly.venueName,
            hallName: assembly.hallName,
            background: skeleton.background,
            backgroundRef: validBgRef,
          };
          await writeEventMapGeometryCache(
            { ...scopeKey, templateVersionId: options.expectedTemplateVersionId },
            assembledPayload,
            cacheStore,
          );
          const hydrated = await hydrateCachedFieldMap(client, location, assembledPayload, signal, downloadBackground, userId);
          if (hydrated) return { ...hydrated, fromCache: true as const };
        }
      }
    } else {
      const existing = await peekEventMapGeometryCacheForMap(scopeKey, cacheStore);
      if (existing) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          const hydrated = await hydrateCachedFieldMap(client, location, existing.payload, signal, downloadBackground, userId);
          if (hydrated) return { ...hydrated, fromCache: true as const };
        }
        try {
          const remoteVersionId = await withFieldRequestDeadline(
            signal,
            active => loadEventMapVersionId(client, location, active),
            10_000,
          );
          signal.throwIfAborted();
          if (!remoteVersionId) {
            await deleteEventMapGeometryCache(scopeKey, cacheStore);
            throw new FieldMapUnavailableError();
          }
          if (remoteVersionId === existing.templateVersionId) {
            const hydrated = await hydrateCachedFieldMap(client, location, existing.payload, signal, downloadBackground, userId);
            if (hydrated) return hydrated;
          }
        } catch (cause) {
          signal.throwIfAborted();
          if (cause instanceof FieldMapUnavailableError || isAccessLostError(cause)) {
            await deleteEventMapGeometryCacheForEvent(
              { userId, teamId: location.teamId, eventId: location.eventId },
              cacheStore,
            );
            throw cause;
          }
          if (isSessionAccountChangedError(cause)) throw cause;
          // Transient offline/timeout while verifying version: hydrate cached geometry instead of white-screening.
          const hydrated = await hydrateCachedFieldMap(client, location, existing.payload, signal, downloadBackground, userId);
          if (hydrated) return { ...hydrated, fromCache: true as const };
        }
      }
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const loaded = await readEventFieldMap(client, location, signal, downloadBackground, userId);
    if (loaded) {
      if (cacheEnabled) {
        const { image: _image, ...cacheable } = loaded;
        await writeEventMapGeometryCache(
          {
            userId,
            teamId: location.teamId,
            eventId: location.eventId,
            mapId: location.mapId,
            templateVersionId: loaded.map.templateVersionId,
          },
          cacheable,
          cacheStore,
        );
      }
      return loaded;
    }
  }
  throw new Error('活动地图正在更新，请稍候重试。');
}
