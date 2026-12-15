import type { SupabaseClient } from '@supabase/supabase-js';
import { generateBoothUnits } from '../domain/booths.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import type { CloudMapDraft } from './cloud-map-drafts.ts';
import type { EventMapRow, MapReplacementPreview } from './event-maps.ts';
import type { EventMapHallConfiguration } from './map-management.ts';
import { loadTaskEntryCatalog, type TaskEntryBooth } from './task-entry.ts';
import type { TaskManagementScope } from './task-management.ts';
import { readCloudRows } from './cloud-rows.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type NumberedEventDay = { date: string; number: number };

export type HallMultiDayCoverageStatus = 'single' | 'universal' | 'per_day' | 'partial' | 'empty';

export type HallMultiDayCoverage = {
  status: HallMultiDayCoverageStatus;
  label: string;
  coveredDays: string[];
  missingDayNumbers: number[];
  totalDays: number;
};

export type MultiDayConflict = {
  day: string;
  dayNumber: number;
  mapId: string;
  blocked: string[];
};

export function formatShortEventDay(date: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(date);
  return match ? `${match[1]}/${match[2]}` : date;
}

export function formatMultiDayConflicts(conflicts: readonly MultiDayConflict[]): string {
  return conflicts
    .map(item => `第${item.dayNumber}天（${formatShortEventDay(item.day)}）：${item.blocked.join('、')}`)
    .join('；');
}

function dayMapFingerprint(
  map: EventMapRow | undefined,
  config: EventMapHallConfiguration | undefined,
  contentHashes?: ReadonlyMap<string, string>,
): string {
  const mapId = map?.id ?? config?.publishedMapId;
  const hash = mapId && contentHashes?.get(mapId);
  if (hash) return `hash:${hash}`;
  if (map?.template_version_id) return `ver:${map.template_version_id}`;
  return `map:${mapId}`;
}

/** An attachment, independent draft, or published map makes this hall available on that date. */
export function hallAssociatedOnDay(hallId: string, day: string,
  configurations: readonly EventMapHallConfiguration[], maps: readonly EventMapRow[]) {
  return configurations.some(row => row.hall.id === hallId && row.eventDay === day)
    || maps.some(row => row.hall?.id === hallId && row.event_day === day);
}

/**
 * Summarizes cross-day map coverage for a hall in a multi-day activity:
 * - `universal`: every event day has a published map with identical content (`全日程通用 (N/N天)`)
 * - `per_day`: every event day has a published map, with per-day differences (`按日区分`)
 * - `partial`: published on a subset of dates
 * - `empty`: no event day has a published map yet (`未配图` / `待套用草稿`)
 */
export function summarizeHallMultiDayCoverage({
  hallId,
  days,
  configurations,
  publishedMaps,
  contentHashes,
}: {
  hallId: string;
  days: readonly NumberedEventDay[];
  configurations: readonly EventMapHallConfiguration[];
  publishedMaps: readonly EventMapRow[];
  contentHashes?: ReadonlyMap<string, string>;
}): HallMultiDayCoverage {
  if (days.length <= 1) {
    const singleDay = days[0]?.date ?? null;
    const config = configurations.find(row => row.hall.id === hallId && row.eventDay === singleDay);
    const map = publishedMaps.find(row => row.hall?.id === hallId && (row.event_day ?? null) === singleDay);
    const covered = Boolean(map || config?.publishedMapId);
    return {
      status: 'single',
      label: covered ? '已套用' : config?.draft ? '待套用草稿' : '',
      coveredDays: covered && singleDay ? [singleDay] : [],
      missingDayNumbers: covered || !days.length ? [] : [days[0].number],
      totalDays: days.length,
    };
  }

  const associatedDays = configurations.some(row => row.hall.id === hallId)
    ? days.filter(day => hallAssociatedOnDay(hallId, day.date, configurations, publishedMaps))
    : days;
  const coveredDays: string[] = [];
  const missingDayNumbers: number[] = [];
  const fingerprints: string[] = [];
  const publishedVersions = new Set<string | undefined>();
  let hasDraftOnly = false;

  for (const { date, number } of associatedDays) {
    const config = configurations.find(row => row.hall.id === hallId && row.eventDay === date);
    const map = publishedMaps.find(row => row.hall?.id === hallId && (row.event_day ?? null) === date);
    if (map || config?.publishedMapId) {
      coveredDays.push(date);
      fingerprints.push(dayMapFingerprint(map, config, contentHashes));
      publishedVersions.add(map?.template_version_id);
    } else {
      missingDayNumbers.push(number);
      if (config?.draft) hasDraftOnly = true;
    }
  }

  if (coveredDays.length === 0) {
    return {
      status: 'empty',
      label: hasDraftOnly ? '待套用草稿' : '未配图',
      coveredDays,
      missingDayNumbers,
      totalDays: associatedDays.length,
    };
  }

  if (missingDayNumbers.length > 0 || coveredDays.length === 1) {
    const numbers = associatedDays.filter(day => coveredDays.includes(day.date)).map(day => day.number);
    return {
      status: 'partial',
      label: `已配 第${numbers.join('、')}天`,
      coveredDays,
      missingDayNumbers,
      totalDays: associatedDays.length,
    };
  }

  const distinct = new Set(fingerprints);
  if (distinct.size <= 1 || (publishedVersions.size === 1 && !publishedVersions.has(undefined))) {
    return {
      status: 'universal',
      label: `全日程通用 (${associatedDays.length}/${associatedDays.length}天)`,
      coveredDays,
      missingDayNumbers: [],
      totalDays: associatedDays.length,
    };
  }

  return {
    status: 'per_day',
    label: fingerprints.every(value => value.startsWith('hash:')) ? '按日区分' : '已配齐（内容待核对）',
    coveredDays,
    missingDayNumbers: [],
    totalDays: associatedDays.length,
  };
}

/**
 * Lightweight best-effort lookup of published `template_versions.content_hash` per `event_map.id`
 * so multi-day coverage can distinguish universal vs per-day diverged maps without modifying
 * `loadEventMaps`'s existing select contract.
 */
export async function loadEventMapContentHashes(
  client: SupabaseClient,
  teamId: string,
  eventId: string,
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  try {
    const query = client
      .from('event_maps')
      .select('id,template:template_versions(content_hash)')
      .eq('team_id', teamId)
      .eq('event_id', eventId);
    const { data, error } = await (signal ? query.abortSignal(signal) : query);
    if (error || !Array.isArray(data)) return hashes;
    for (const row of data as { id?: unknown; template?: { content_hash?: unknown } | { content_hash?: unknown }[] | null }[]) {
      const tpl = Array.isArray(row.template) ? row.template[0] : row.template;
      if (typeof row.id === 'string' && typeof tpl?.content_hash === 'string' && tpl.content_hash) {
        hashes.set(row.id, tpl.content_hash);
      }
    }
  } catch {
    /* The immutable published version still identifies a shared snapshot. */
  }
  return hashes;
}

export type MultiDayTeamApplyResult =
  | { ok: true; appliedDays: string[]; replacedDays: string[]; operationKeys: string[] }
  | { ok: false; conflicts: MultiDayConflict[]; preparedTemplate?: CloudMapDraft };

/**
 * Pure read-only booth code check comparing active task booth codes on an existing live map
 * against the booth codes produced by a candidate template file.
 */
export function findTemplateBoothCodeConflicts(
  file: Pick<MapTemplateFile, 'cells' | 'numbering'>,
  activeBoothCodes: readonly string[],
): string[] {
  if (!activeBoothCodes.length) return [];
  const nextCodes = new Set(generateBoothUnits(file.cells, file.numbering).map(unit => unit.code));
  const missing = [...new Set(activeBoothCodes.filter(code => !nextCodes.has(code)))];
  missing.sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
  return missing;
}

/** Verify every selected live map before assigning a team template or overwriting a day's draft. */
export async function loadMultiDayBoothConflicts(
  scope: TaskManagementScope,
  file: MapTemplateFile,
  hallId: string,
  days: readonly NumberedEventDay[],
  maps: readonly EventMapRow[],
  signal: AbortSignal,
): Promise<MultiDayConflict[]> {
  const targets = [...new Map(days.map(day => [day.date, day])).values()].flatMap(day => {
    const map = maps.find(row => row.hall?.id === hallId && row.event_day === day.date);
    return map ? [{ day, map }] : [];
  });
  if (!targets.length) return [];
  // Replacement preserves physical identities across changes to padding and separators.
  const physicalKey = (booth: Pick<TaskEntryBooth, 'prefix' | 'number' | 'suffix'>) =>
    JSON.stringify([booth.prefix, booth.number, booth.suffix]);
  const candidateCells = new Map(generateBoothUnits(file.cells, file.numbering)
    .map(unit => [physicalKey(unit), unit.cellId]));
  const mapIds = new Set(targets.map(({ map }) => map.id));
  const catalog = await loadTaskEntryCatalog(scope, signal, { loadAllDays: true, mapIds });
  const plans = targets.map(({ day, map }) => {
    const hall = catalog.halls.find(row => row.id === hallId && row.day === day.date && row.mapId === map.id);
    if (!hall || hall.boothsLoaded === false ||
      (hall.templateVersionId && map.template_version_id && hall.templateVersionId !== map.template_version_id)) {
      throw new Error('活动地图已变化，请重新读取后再试。');
    }
    return { day, map, hall };
  });
  // Relocated and archived tasks keep their original source_request. An explicitly cleared
  // URL also binds its booth, even though the sparse catalog reports no URL or active task.
  const removingFrom = plans.filter(({ hall }) => hall.booths.some(booth => !candidateCells.has(physicalKey(booth))))
    .map(({ map }) => map.id);
  const bound = removingFrom.length ? await loadBoundBoothIds(scope, removingFrom, signal) : new Set<string>();
  const conflicts: MultiDayConflict[] = [];
  for (const { day, map, hall } of plans) {
    const blocked = new Set<string>();
    const joinedCells = new Map<string, string>();
    for (const booth of hall.booths) {
      if (!booth.hasIndependentTasks && !booth.joinedBooth && !booth.boothInfoUrl && !bound.has(booth.id)) continue;
      const cell = candidateCells.get(physicalKey(booth));
      const pair = booth.joinedBooth;
      if (pair) {
        const otherCell = joinedCells.get(pair.id);
        if (!cell || (otherCell !== undefined && otherCell !== cell)) {
          for (const code of pair.boothCodes) blocked.add(code);
        }
        if (cell) joinedCells.set(pair.id, cell);
      } else if (!cell) {
        blocked.add(booth.code);
      }
    }
    if (blocked.size) conflicts.push({
      day: day.date, dayNumber: day.number, mapId: map.id,
      blocked: [...blocked].sort((a, b) => a.localeCompare(b, 'ja', { numeric: true })),
    });
  }
  return conflicts;
}

async function loadBoundBoothIds(scope: TaskManagementScope, mapIds: string[], signal: AbortSignal) {
  const { client, teamId, eventId, userId } = scope;
  const bearer = await mapRequestBearer(client, userId, signal);
  const rows = await Promise.all([true, false].map(originalRequests => readCloudRows<{ id: string }>((from, to) => {
    const columns = originalRequests ? 'id,requests:source_requests!inner(event_booth_id)' : 'id';
    const query = client.from('event_booths').select(columns, { count: 'exact' })
      .eq('team_id', teamId).eq('event_id', eventId).in('event_map_id', mapIds).eq('is_current_unit', true);
    if (originalRequests) query.limit(1, { referencedTable: 'requests' });
    else query.eq('info_url_cleared', true);
    return query.order('id').range(from, to).setHeader('Authorization', bearer).abortSignal(signal)
      .overrideTypes<{ id: string }[], { merge: false }>();
  }, '无法读取原始摊位关联，请刷新后再试。')));
  await mapRequestBearer(client, userId, signal);
  return new Set(rows.flat().map(row => row.id));
}

/**
 * Executes a multi-day batch apply/replace of a team template against the selected days of a hall.
 * Pre-flights EVERY selected day that already has a published map BEFORE mutating ANY day;
 * if any day has blocked task booths, aborts with zero writes and reports the exact day + booth codes.
 */
export async function executeMultiDayTeamTemplateApply({
  targetDays,
  hallId,
  template,
  configurations,
  publishedMaps,
  previewReplacement,
  applyNewDay,
  replaceExistingDay,
}: {
  targetDays: readonly NumberedEventDay[];
  hallId: string;
  template: Pick<CloudMapDraft, 'id' | 'revision'>;
  configurations: readonly EventMapHallConfiguration[];
  publishedMaps: readonly EventMapRow[];
  previewReplacement: (day: string, map: EventMapRow) => Promise<MapReplacementPreview>;
  applyNewDay: (day: string, expectedConfigurationRevision: number, operationKey: string) => Promise<void>;
  replaceExistingDay: (day: string, map: EventMapRow, preview: MapReplacementPreview, operationKey: string) => Promise<void>;
}): Promise<MultiDayTeamApplyResult> {
  const uniqueDays = [...new Map(targetDays.map(item => [item.date, item])).values()]
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!uniqueDays.length) {
    return { ok: true, appliedDays: [], replacedDays: [], operationKeys: [] };
  }

  type DayPlan =
    | { kind: 'apply'; day: NumberedEventDay; expectedConfigurationRevision: number; operationKey: string }
    | { kind: 'replace'; day: NumberedEventDay; map: EventMapRow; preview: MapReplacementPreview; operationKey: string };

  const plans: DayPlan[] = [];
  const conflicts: MultiDayConflict[] = [];

  for (const dayItem of uniqueDays) {
    const config = configurations.find(row => row.hall.id === hallId && row.eventDay === dayItem.date);
    const liveMap = publishedMaps.find(row => row.hall?.id === hallId && (row.event_day ?? null) === dayItem.date);
    if (liveMap) {
      const preview = await previewReplacement(dayItem.date, liveMap);
      if (preview.blocked.length > 0) {
        conflicts.push({
          day: dayItem.date,
          dayNumber: dayItem.number,
          mapId: liveMap.id,
          blocked: [...preview.blocked],
        });
      } else {
        plans.push({
          kind: 'replace',
          day: dayItem,
          map: liveMap,
          preview,
          operationKey: `multiday-replace:${hallId}:${dayItem.date}:${liveMap.id}:${preview.template_version_id}:${template.id}:${template.revision}`,
        });
      }
    } else {
      const expectedRev = config?.configurationRevision ?? 0;
      plans.push({
        kind: 'apply',
        day: dayItem,
        expectedConfigurationRevision: expectedRev,
        operationKey: `multiday-apply:${hallId}:${dayItem.date}:${template.id}:${template.revision}:${expectedRev}`,
      });
    }
  }

  if (conflicts.length > 0) {
    return { ok: false, conflicts };
  }

  const appliedDays: string[] = [];
  const replacedDays: string[] = [];
  const completedLabels: string[] = [];
  const operationKeys: string[] = [];

  for (const plan of plans) {
    operationKeys.push(plan.operationKey);
    try {
      if (plan.kind === 'apply') {
        await applyNewDay(plan.day.date, plan.expectedConfigurationRevision, plan.operationKey);
        appliedDays.push(plan.day.date);
      } else {
        await replaceExistingDay(plan.day.date, plan.map, plan.preview, plan.operationKey);
        replacedDays.push(plan.day.date);
      }
      completedLabels.push(`第${plan.day.number}天`);
    } catch (cause) {
      if (completedLabels.length > 0) {
        const detail = cause instanceof Error ? cause.message : '操作失败，请刷新确认。';
        throw new Error(`${completedLabels.join('、')}已生效；处理第${plan.day.number}天时失败：${detail}`);
      }
      throw cause;
    }
  }

  return { ok: true, appliedDays, replacedDays, operationKeys };
}

export type MultiDayActivitySyncResult =
  | { ok: true; updatedDays: string[]; operationKeys: string[] }
  | { ok: false; conflicts: MultiDayConflict[] };

/**
 * Syncs selected live maps and publishes selected empty dates when the caller supplies an apply handler.
 * Runs any read-only `preflightDay` across EVERY target day BEFORE staging any target draft, then
 * pre-flights via server `previewReplacement` across EVERY target day BEFORE executing ANY
 * `replaceExistingDay` call.
 */
export async function syncActivityDraftAcrossDays({
  sourceDay,
  targetDays,
  sourceDraft,
  publishedMaps,
  preflightDay,
  prepareTargetDraft,
  previewReplacement,
  replaceExistingDay,
  applyEmptyDay,
}: {
  sourceDay: string | null;
  targetDays: readonly NumberedEventDay[];
  sourceDraft: CloudMapDraft;
  publishedMaps: readonly EventMapRow[];
  applyEmptyDay?: (day: string) => Promise<string>;
  preflightDay?: (day: string, map: EventMapRow) => Promise<string[]>;
  prepareTargetDraft: (day: string, map: EventMapRow) => Promise<CloudMapDraft>;
  previewReplacement: (day: string, map: EventMapRow, draft: CloudMapDraft) => Promise<MapReplacementPreview>;
  replaceExistingDay: (day: string, map: EventMapRow, draft: CloudMapDraft, preview: MapReplacementPreview, operationKey: string) => Promise<void>;
}): Promise<MultiDayActivitySyncResult> {
  const uniqueDays = [...new Map(targetDays.map(item => [item.date, item])).values()]
    .sort((a, b) => a.date.localeCompare(b.date));
  const targets = uniqueDays.flatMap(dayItem => {
    const liveMap = publishedMaps.find(row => (row.event_day ?? null) === dayItem.date);
    return liveMap ? [{ day: dayItem, map: liveMap }] : [];
  });

  if (preflightDay) {
    const preflightConflicts: MultiDayConflict[] = [];
    for (const { day: dayItem, map: liveMap } of targets) {
      const blocked = await preflightDay(dayItem.date, liveMap);
      if (blocked.length > 0) {
        preflightConflicts.push({
          day: dayItem.date,
          dayNumber: dayItem.number,
          mapId: liveMap.id,
          blocked: [...blocked],
        });
      }
    }
    if (preflightConflicts.length > 0) {
      return { ok: false, conflicts: preflightConflicts };
    }
  }

  const plans: { day: NumberedEventDay; apply: () => Promise<string> }[] = [];
  const conflicts: MultiDayConflict[] = [];

  for (const { day: dayItem, map: liveMap } of targets) {
    const draft = dayItem.date === sourceDay ? sourceDraft : await prepareTargetDraft(dayItem.date, liveMap);
    const preview = await previewReplacement(dayItem.date, liveMap, draft);
    if (preview.blocked.length > 0) {
      conflicts.push({
        day: dayItem.date,
        dayNumber: dayItem.number,
        mapId: liveMap.id,
        blocked: [...preview.blocked],
      });
    } else {
      const operationKey = `multiday-sync:${liveMap.id}:${preview.template_version_id}:${draft.id}:${draft.revision}`;
      plans.push({ day: dayItem, apply: async () => {
        await replaceExistingDay(dayItem.date, liveMap, draft, preview, operationKey);
        return operationKey;
      } });
    }
  }

  if (conflicts.length > 0) {
    return { ok: false, conflicts };
  }

  if (applyEmptyDay) {
    const liveDates = new Set(targets.map(target => target.day.date));
    for (const day of uniqueDays) {
      if (!liveDates.has(day.date)) plans.push({ day, apply: () => applyEmptyDay(day.date) });
    }
    plans.sort((a, b) => a.day.date.localeCompare(b.day.date));
  }
  const updatedDays: string[] = [];
  const completedLabels: string[] = [];
  const operationKeys: string[] = [];
  for (const plan of plans) {
    try {
      operationKeys.push(await plan.apply());
      updatedDays.push(plan.day.date);
      completedLabels.push(`第${plan.day.number}天`);
    } catch (cause) {
      if (completedLabels.length > 0) {
        const detail = cause instanceof Error ? cause.message : '操作失败，请刷新确认。';
        throw new Error(`${completedLabels.join('、')}已更新；处理第${plan.day.number}天时失败：${detail}`);
      }
      throw cause;
    }
  }
  return { ok: true, updatedDays, operationKeys };
}
