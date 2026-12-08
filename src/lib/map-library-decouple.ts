import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  decodeCloudMapDraftRow, ensureMapBackgroundInDraftScope, validateCloudMapScope,
  type CloudMapDraft, type CloudMapScope, type MapBackgroundSourceRef,
} from './cloud-map-drafts.ts';
import type { EventMapRow, HallRow } from './event-maps.ts';
import { fieldTokyoTimestamp } from './field-deferrals.ts';
import { decodeEventMapConfigurationRow, type EventMapHallConfiguration } from './map-management.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type ActivityMapSaveSourceKind = 'activity_draft' | 'event_map';
export type SaveToTeamLibraryMode = 'create_new' | 'overwrite_existing';

export type SaveActivityMapToLibrarySource =
  | {
      kind: 'activity_draft';
      draft: CloudMapDraft;
      hall: HallRow;
      venueName?: string;
      eventDay?: string | null;
      dayLabel?: string;
    }
  | {
      kind: 'event_map';
      map: EventMapRow;
      hall: HallRow;
      venueName?: string;
      boothCount?: number;
      hasBackgroundImage?: boolean;
      backgroundBucket?: string;
      backgroundPath?: string;
      dayLabel?: string;
    };

export type EnsureActivityMapTemplateInput = {
  hallId: string;
  eventDay: string | null;
  operationId: string;
  legacyBackground?: { bucket: string; path: string; blob?: Blob };
};

export type SaveActivityMapToTeamLibraryInput = {
  sourceKind: ActivityMapSaveSourceKind;
  sourceId: string;
  sourceRevision?: number;
  expectedSourceVersionId?: string;
  mode: SaveToTeamLibraryMode;
  targetTemplateId?: string;
  expectedTargetRevision: number;
  targetName: string;
  operationId: string;
  sourceImage?: MapBackgroundSourceRef;
};

export type ActivityMapSyncStatus = 'synced' | 'unsynced_edits' | 'draft_only' | 'legacy_live';

export type ActivityMapSyncState = {
  status: ActivityMapSyncStatus;
  draftRevision?: number;
  publishedDraftRevision?: number;
  hasUnsyncedEdits: boolean;
  isIndependent: boolean;
};

export class TeamLibraryOverwriteConflictError extends Error {
  constructor() {
    super('目标团队模板已在其他页面更新或删除，请刷新模板列表后重新核对再覆盖。');
    this.name = 'TeamLibraryOverwriteConflictError';
  }
}

export class ActivityMapSourceChangedError extends Error {
  constructor() {
    super('线上活动地图已在其他页面更新，请关闭弹窗并重新读取活动地图后再回存。');
    this.name = 'ActivityMapSourceChangedError';
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const isEventDay = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(fieldTokyoTimestamp(value, '12:00'));
const isValidTemplateName = (value: string) => {
  const trimmed = value.trim();
  return trimmed.length >= 1 && [...trimmed].length <= 200 && !/[\u0000-\u001f\u007f]/u.test(trimmed);
};

function requireEventScope(scope: CloudMapScope): CloudMapScope & { eventId: string } {
  validateCloudMapScope(scope);
  if (!scope.eventId) throw new Error('请先选择活动再操作活动地图模板。');
  return { ...scope, eventId: scope.eventId };
}

/** True when a draft is an independent activity-scoped copy (decoupled from the team template library). */
export function isIndependentActivityTemplate(
  draft: Pick<CloudMapDraft, 'eventId' | 'source'> | undefined,
  eventId?: string,
): boolean {
  if (!draft?.eventId) return false;
  if (eventId && draft.eventId.toLowerCase() !== eventId.toLowerCase()) return false;
  return !draft.source;
}

/** Computes whether an activity hall's independent map template is synced with the live event map. */
export function resolveActivityMapSyncState(
  config?: Pick<EventMapHallConfiguration, 'draft' | 'publishedMapId' | 'publishedDraftRevision'>,
): ActivityMapSyncState {
  if (config?.draft && config.publishedMapId) {
    const isIndependent = !config.draft.source;
    const publishedDraftRevision = config.publishedDraftRevision;
    if (typeof publishedDraftRevision === 'number') {
      const hasUnsyncedEdits = config.draft.revision > publishedDraftRevision;
      return {
        status: hasUnsyncedEdits ? 'unsynced_edits' : 'synced',
        draftRevision: config.draft.revision,
        publishedDraftRevision,
        hasUnsyncedEdits,
        isIndependent,
      };
    }
    return {
      status: 'synced',
      draftRevision: config.draft.revision,
      hasUnsyncedEdits: false,
      isIndependent,
    };
  }
  if (config?.draft) {
    return {
      status: 'draft_only',
      draftRevision: config.draft.revision,
      hasUnsyncedEdits: true,
      isIndependent: !config.draft.source,
    };
  }
  return {
    status: 'legacy_live',
    hasUnsyncedEdits: false,
    isIndependent: false,
  };
}

/** Lists synced team-library templates assigned to the exact same hall, newest saved first. */
export function sameHallTeamLibraryTemplates(
  templates: readonly (CloudMapDraft & { localOnly?: true })[],
  hallId: string,
): CloudMapDraft[] {
  return templates
    .filter(template => !template.eventId && !template.localOnly && template.revision > 0 && template.hallId === hallId)
    .sort((a, b) => (Date.parse(b.savedAt ?? '') || 0) - (Date.parse(a.savedAt ?? '') || 0) ||
      a.file.name.localeCompare(b.file.name) || a.id.localeCompare(b.id));
}

export function defaultSaveToLibraryName(
  sourceName: string,
  mode: SaveToTeamLibraryMode,
  targetTemplateName?: string,
  useSourceNameOnOverwrite = false,
): string {
  if (mode === 'overwrite_existing' && !useSourceNameOnOverwrite && targetTemplateName?.trim()) {
    return targetTemplateName.trim();
  }
  return sourceName.trim();
}

export function validateSaveToTeamLibraryRequest(input: {
  mode: SaveToTeamLibraryMode;
  targetName: string;
  targetTemplate?: Pick<CloudMapDraft, 'id' | 'revision' | 'hallId' | 'eventId'>;
  sourceHallId: string;
  overwriteConfirmed: boolean;
}): { valid: boolean; reason?: string } {
  if (!isValidTemplateName(input.targetName)) {
    return { valid: false, reason: '请填写 1 至 200 字的有效模板名称。' };
  }
  if (input.mode === 'overwrite_existing') {
    if (!input.targetTemplate) {
      return { valid: false, reason: '请选择同展厅的既有团队模板。' };
    }
    if (input.targetTemplate.eventId || input.targetTemplate.hallId !== input.sourceHallId || input.targetTemplate.revision < 1) {
      return { valid: false, reason: '只能覆盖同一展厅下已保存的团队模板。' };
    }
    if (!input.overwriteConfirmed) {
      return { valid: false, reason: '请先勾选确认覆盖既有团队模板。' };
    }
  }
  return { valid: true };
}

/**
 * Ensures an activity hall+day has its own independent editable activity map template.
 * Idempotent: returns the existing independent draft if already detached, or detaches
 * a historical published event map on demand (bridging legacy `stallrun-event-maps` images if needed).
 */
export async function ensureActivityMapTemplate(
  client: SupabaseClient,
  scope: CloudMapScope,
  input: EnsureActivityMapTemplateInput,
  signal?: AbortSignal,
): Promise<EventMapHallConfiguration> {
  const selected = requireEventScope({ ...scope });
  const snapshot = { ...input, legacyBackground: input.legacyBackground ? { ...input.legacyBackground } : undefined };
  if (!isId(snapshot.hallId) || !isId(snapshot.operationId)) {
    throw new Error('活动地图参数无效，请重新读取。');
  }
  if (snapshot.eventDay !== null && !isEventDay(snapshot.eventDay)) {
    throw new Error('请选择有效的活动日期。');
  }

  let migratedImage: { imageHash: string; imagePath: string } | undefined;
  if (snapshot.legacyBackground && snapshot.legacyBackground.bucket !== 'stallrun-map-drafts') {
    migratedImage = await ensureMapBackgroundInDraftScope(client, selected, {
      bucket: snapshot.legacyBackground.bucket,
      path: snapshot.legacyBackground.path,
      blob: snapshot.legacyBackground.blob,
    }, signal);
  }

  const bearer = await mapRequestBearer(client, selected.userId, signal);
  const request = client.rpc('ensure_activity_map_template', {
    p_team_id: selected.teamId,
    p_event_id: selected.eventId,
    p_hall_id: snapshot.hallId,
    p_event_day: snapshot.eventDay,
    p_operation_id: snapshot.operationId,
    p_migrated_image_hash: migratedImage?.imageHash ?? null,
    p_migrated_image_path: migratedImage?.imagePath ?? null,
  }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, selected.userId, signal);

  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') throw new Error('云端地图库迁移尚未同步，请等待数据库升级完成后重试。');
    if (error.code === '42501') throw new Error('当前账号或活动状态无法编辑这份活动地图。');
    if (isConflictCode(error.code)) throw new Error('活动日期或地图配置已更新，请重新读取后重试。');
    if (error.code === '23503') throw new Error('此展厅的活动地图或底图暂不可用，请重新读取。');
    if (error.code === '22023') throw new Error('活动地图资料不符合独立编辑要求，请重新读取。');
    if (error.code === '57014') throw new Error('准备大型活动地图副本超时，请稍后重试。');
    throw new Error('准备活动独立地图副本尚未确认，请重试。');
  }

  const row = decodeEventMapConfigurationRow(data, selected);
  if (row.hall.id !== snapshot.hallId.toLowerCase() || (snapshot.eventDay !== null && row.eventDay !== snapshot.eventDay) ||
    !row.draft || row.draft.eventId !== selected.eventId.toLowerCase() || row.draft.source || row.source) {
    throw new Error('活动独立地图副本返回结果无法核对，请重新读取。');
  }
  return row;
}

/**
 * Reverse-saves an independent activity map template (or historical published event map)
 * back into the team template library as either a brand-new template or an optimistic-locked
 * overwrite of an existing same-hall team template. Automatically bridges event/legacy background
 * images into the team `stallrun-map-drafts` namespace so they appear in the hall background library.
 */
export async function saveActivityMapToTeamLibrary(
  client: SupabaseClient,
  scope: CloudMapScope,
  input: SaveActivityMapToTeamLibraryInput,
  signal?: AbortSignal,
  onProgress?: (stage: 'bridging_image' | 'saving') => void,
): Promise<CloudMapDraft> {
  const selected = requireEventScope({ ...scope });
  const teamScope: CloudMapScope = { userId: selected.userId, teamId: selected.teamId, eventId: null, localScope: `${selected.teamId}:template` };
  const snapshot: SaveActivityMapToTeamLibraryInput = {
    ...input,
    targetName: input.targetName.trim(),
    sourceImage: input.sourceImage ? { ...input.sourceImage } : undefined,
  };

  if (!isId(snapshot.sourceId) || !isId(snapshot.operationId) ||
    (snapshot.sourceKind !== 'activity_draft' && snapshot.sourceKind !== 'event_map') ||
    (snapshot.mode !== 'create_new' && snapshot.mode !== 'overwrite_existing') ||
    !isValidTemplateName(snapshot.targetName)) {
    throw new Error('请核对回存的来源地图、模式与模板名称。');
  }
  if (snapshot.sourceKind === 'activity_draft') {
    if (!Number.isSafeInteger(snapshot.sourceRevision) || (snapshot.sourceRevision ?? 0) < 1) {
      throw new Error('来源活动地图修订号无效，请重新读取。');
    }
    if (snapshot.expectedSourceVersionId !== undefined) {
      throw new Error('活动草稿回存不应附带线上版本编号。');
    }
  } else if (!isId(snapshot.expectedSourceVersionId)) {
    throw new Error('来源活动地图版本无效，请刷新活动地图后重试。');
  }
  if (snapshot.mode === 'create_new') {
    if (snapshot.expectedTargetRevision !== 0 || (snapshot.targetTemplateId !== undefined && !isId(snapshot.targetTemplateId))) {
      throw new Error('另存新模板参数无效。');
    }
  } else {
    if (!isId(snapshot.targetTemplateId) || !Number.isSafeInteger(snapshot.expectedTargetRevision) || snapshot.expectedTargetRevision < 1) {
      throw new Error('请选择要覆盖的既有团队模板及其当前修订号。');
    }
  }

  let teamImage: { imageHash: string; imagePath: string } | undefined;
  if (snapshot.sourceImage && (snapshot.sourceImage.blob || snapshot.sourceImage.path || snapshot.sourceImage.imageHash)) {
    onProgress?.('bridging_image');
    teamImage = await ensureMapBackgroundInDraftScope(client, teamScope, snapshot.sourceImage, signal);
  }

  onProgress?.('saving');
  const bearer = await mapRequestBearer(client, selected.userId, signal);
  const request = client.rpc('save_activity_map_to_team_library', {
    p_team_id: selected.teamId,
    p_event_id: selected.eventId,
    p_source_kind: snapshot.sourceKind,
    p_source_id: snapshot.sourceId,
    p_source_revision: snapshot.sourceKind === 'activity_draft' ? snapshot.sourceRevision! : null,
    p_mode: snapshot.mode,
    p_target_template_id: snapshot.targetTemplateId ?? null,
    p_expected_target_revision: snapshot.expectedTargetRevision,
    p_target_name: snapshot.targetName,
    p_operation_id: snapshot.operationId,
    p_team_image_hash: teamImage?.imageHash ?? null,
    p_team_image_path: teamImage?.imagePath ?? null,
    p_expected_source_version_id: snapshot.sourceKind === 'event_map' ? snapshot.expectedSourceVersionId! : null,
  }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, selected.userId, signal);

  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') throw new Error('云端地图库迁移尚未同步，请等待数据库升级完成后重试。');
    if (error.code === '42501') throw new Error('当前账号无权将活动地图回存至团队模板库（需要活动管理与团队模板编辑权限）。');
    if (isConflictCode(error.code)) {
      if (snapshot.sourceKind === 'event_map' && (snapshot.mode === 'create_new' || /published activity map/i.test(error.message ?? ''))) {
        throw new ActivityMapSourceChangedError();
      }
      throw new TeamLibraryOverwriteConflictError();
    }
    if (error.code === '23503') throw new Error('来源活动地图、展厅或底图暂不可用，请刷新后重试。');
    if (error.code === '22023') throw new Error('回存参数不符合要求，请检查模板名称与目标展厅。');
    if (error.code === '57014') throw new Error('回存大型地图至团队模板库超时，请稍后重试本次操作。');
    throw new Error('回存至团队模板库的结果尚未确认，可安全重试本次操作。');
  }

  const saved = decodeCloudMapDraftRow(data, teamScope);
  if (saved.eventId !== null) throw new Error('回存结果不属于团队模板库，请重新读取。');
  if (snapshot.mode === 'create_new') {
    if (saved.revision !== 1 || (snapshot.targetTemplateId && saved.id !== snapshot.targetTemplateId.toLowerCase())) {
      throw new Error('新建团队模板的版本无法核对，请重新读取模板库。');
    }
  } else if (saved.id !== snapshot.targetTemplateId!.toLowerCase() || saved.revision !== snapshot.expectedTargetRevision + 1) {
    throw new Error('覆盖更新后的团队模板版本无法核对，请重新读取模板库。');
  }
  return saved;
}
