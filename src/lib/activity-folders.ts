import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_FOLDER_ICON,
  DEFAULT_FOLDER_TONE,
  type ActivityFolderIcon,
  type ActivityFolderTone,
} from './activity-folder-meta.ts';
import type {
  ActivityFolderAssignedItem,
  ActivityFolderAssignMode,
  PersonalActivityFolder,
  PersonalActivityFoldersSnapshot,
  TeamActivityFolder,
  TeamActivityFoldersSnapshot,
} from './activity-folder-domain.ts';
import {
  canonicalizeUuid,
  isAssignMode,
  isNonNegativeInt,
  isPositiveInt,
  mapFolderRpcError,
  parseAssignedFolderItems,
  parseEventIdArray,
  parsePersonalActivityFolder,
  parsePersonalActivityFolders,
  parseTeamActivityFolder,
  parseTeamActivityFolders,
  parseUpdatedFolderRevisions,
  sameEventIdSet,
  validateAssignEventIds,
  validateAssignFolderIds,
  validateExpectedFolderRevisions,
  validateMutationFields,
  validateReorderPermutation,
} from './activity-folders-wire.ts';
import { rpcAsMember } from './member-operations.ts';
import { isAccountId } from './team-members.ts';

export {
  parsePersonalActivityFolder,
  parsePersonalActivityFolders,
  parseTeamActivityFolder,
  parseTeamActivityFolders,
} from './activity-folders-wire.ts';

export interface CreateTeamActivityFolderInput {
  teamId: string;
  name: string;
  colorTone?: ActivityFolderTone;
  icon?: ActivityFolderIcon;
  assignEventIds?: readonly string[];
}

export interface CreateTeamActivityFolderResult {
  folder: TeamActivityFolder;
  updatedFolderRevisions: Record<string, number>;
}

export interface UpdateTeamActivityFolderInput {
  teamId: string;
  folderId: string;
  expectedRevision: number;
  name: string;
  colorTone: ActivityFolderTone;
  icon: ActivityFolderIcon;
}

export interface DeleteTeamActivityFolderInput {
  teamId: string;
  folderId: string;
  expectedRevision: number;
}

export interface DeleteTeamActivityFolderResult {
  teamId: string;
  folderId: string;
  deleted: true;
  unfiledEventCount: number;
}

export interface SetTeamActivityFolderItemsInput {
  teamId: string;
  eventIds: readonly string[];
  folderId: string | null;
  expectedFolderRevision?: number | null;
}

export interface SetTeamActivityFolderItemsResult {
  teamId: string;
  folderId: string | null;
  eventIds: string[];
  affectedCount: number;
  updatedFolderRevisions: Record<string, number>;
}

export interface AssignTeamActivityFolderItemsInput {
  teamId: string;
  eventIds: readonly string[];
  folderIds: readonly string[];
  mode?: ActivityFolderAssignMode;
  expectedFolderRevisions?: Readonly<Record<string, number>> | null;
}

export interface AssignTeamActivityFolderItemsResult {
  teamId: string;
  mode: ActivityFolderAssignMode;
  eventIds: string[];
  folderIds: string[];
  affectedCount: number;
  updatedFolderRevisions: Record<string, number>;
  items: ActivityFolderAssignedItem[];
}

export interface CreatePersonalActivityFolderInput {
  name: string;
  colorTone?: ActivityFolderTone;
  icon?: ActivityFolderIcon;
  parentId?: string | null;
  assignEventIds?: readonly string[];
}

export interface CreatePersonalActivityFolderResult {
  folder: PersonalActivityFolder;
  updatedFolderRevisions: Record<string, number>;
}

export interface UpdatePersonalActivityFolderInput {
  folderId: string;
  expectedRevision: number;
  name: string;
  colorTone: ActivityFolderTone;
  icon: ActivityFolderIcon;
  parentId?: string | null;
  updateParent?: boolean;
}

export interface DeletePersonalActivityFolderInput {
  folderId: string;
  expectedRevision: number;
}

export interface DeletePersonalActivityFolderResult {
  folderId: string;
  deleted: true;
  unfiledEventCount: number;
  reparentedChildCount: number;
}

export interface SetPersonalActivityFolderItemsInput {
  eventIds: readonly string[];
  folderId: string | null;
  expectedFolderRevision?: number | null;
}

export interface SetPersonalActivityFolderItemsResult {
  folderId: string | null;
  eventIds: string[];
  affectedCount: number;
  updatedFolderRevisions: Record<string, number>;
}

export interface AssignPersonalActivityFolderItemsInput {
  eventIds: readonly string[];
  folderIds: readonly string[];
  mode?: ActivityFolderAssignMode;
  expectedFolderRevisions?: Readonly<Record<string, number>> | null;
}

export interface AssignPersonalActivityFolderItemsResult {
  mode: ActivityFolderAssignMode;
  eventIds: string[];
  folderIds: string[];
  affectedCount: number;
  updatedFolderRevisions: Record<string, number>;
  items: ActivityFolderAssignedItem[];
}

export async function loadTeamActivityFolders(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  signal?: AbortSignal,
): Promise<TeamActivityFoldersSnapshot> {
  if (!isAccountId(userId)) throw new Error('请选择有效的团队。');
  const canonicalTeamId = canonicalizeUuid(teamId, '请选择有效的团队。');
  const { data, error, status } = await rpcAsMember(client, userId, 'list_team_activity_folders', {
    p_team_id: canonicalTeamId,
  }, signal);
  if (error) throw mapFolderRpcError('team', error, status, '团队文件夹暂时无法读取，请重试。');
  return parseTeamActivityFolders(data, canonicalTeamId);
}

export async function createTeamActivityFolder(
  client: SupabaseClient,
  userId: string,
  input: CreateTeamActivityFolderInput,
  signal?: AbortSignal,
): Promise<CreateTeamActivityFolderResult> {
  if (!isAccountId(userId)) throw new Error('请选择有效的团队。');
  const canonicalTeamId = canonicalizeUuid(input.teamId, '请选择有效的团队。');
  const fields = validateMutationFields(input.name, input.colorTone ?? DEFAULT_FOLDER_TONE, input.icon ?? DEFAULT_FOLDER_ICON);
  const assignEventIds = input.assignEventIds !== undefined ? validateAssignEventIds(input.assignEventIds, true) : null;
  const { data, error, status } = await rpcAsMember(client, userId, 'create_team_activity_folder', {
    p_team_id: canonicalTeamId,
    p_name: fields.name,
    p_color_tone: fields.colorTone,
    p_icon_kind: fields.iconKind,
    p_icon_badge_text: fields.iconBadgeText,
    p_assign_event_ids: assignEventIds && assignEventIds.length > 0 ? assignEventIds : null,
  }, signal);
  if (error) throw mapFolderRpcError('team', error, status, '团队文件夹尚未确认创建，请重试。');
  const row = data as Record<string, unknown> | null;
  const fail = (): never => { throw new Error('团队文件夹创建结果无法核对，请刷新后重试。'); };
  const folder = parseTeamActivityFolder(row?.folder, canonicalTeamId);
  if (assignEventIds && !sameEventIdSet(folder.eventIds, assignEventIds)) return fail();
  const updatedFolderRevisions = parseUpdatedFolderRevisions(row?.updatedFolderRevisions, fail);
  return { folder, updatedFolderRevisions };
}

export async function updateTeamActivityFolder(
  client: SupabaseClient,
  userId: string,
  input: UpdateTeamActivityFolderInput,
  signal?: AbortSignal,
): Promise<TeamActivityFolder> {
  if (!isAccountId(userId) || !isPositiveInt(input.expectedRevision)) {
    throw new Error('请选择有效的团队文件夹。');
  }
  const canonicalTeamId = canonicalizeUuid(input.teamId, '请选择有效的团队文件夹。');
  const canonicalFolderId = canonicalizeUuid(input.folderId, '请选择有效的团队文件夹。');
  const fields = validateMutationFields(input.name, input.colorTone, input.icon);
  const { data, error, status } = await rpcAsMember(client, userId, 'update_team_activity_folder', {
    p_team_id: canonicalTeamId,
    p_folder_id: canonicalFolderId,
    p_expected_revision: input.expectedRevision,
    p_name: fields.name,
    p_color_tone: fields.colorTone,
    p_icon_kind: fields.iconKind,
    p_icon_badge_text: fields.iconBadgeText,
  }, signal);
  if (error) throw mapFolderRpcError('team', error, status, '团队文件夹修改尚未确认保存，请重试。');
  const folder = parseTeamActivityFolder((data as Record<string, unknown> | null)?.folder, canonicalTeamId);
  if (folder.id !== canonicalFolderId) throw new Error('团队文件夹保存结果无法核对，请刷新后重试。');
  return folder;
}

export async function deleteTeamActivityFolder(
  client: SupabaseClient,
  userId: string,
  input: DeleteTeamActivityFolderInput,
  signal?: AbortSignal,
): Promise<DeleteTeamActivityFolderResult> {
  if (!isAccountId(userId) || !isPositiveInt(input.expectedRevision)) {
    throw new Error('请选择有效的团队文件夹。');
  }
  const canonicalTeamId = canonicalizeUuid(input.teamId, '请选择有效的团队文件夹。');
  const canonicalFolderId = canonicalizeUuid(input.folderId, '请选择有效的团队文件夹。');
  const { data, error, status } = await rpcAsMember(client, userId, 'delete_team_activity_folder', {
    p_team_id: canonicalTeamId,
    p_folder_id: canonicalFolderId,
    p_expected_revision: input.expectedRevision,
  }, signal);
  if (error) throw mapFolderRpcError('team', error, status, '团队文件夹删除尚未确认，请重试。');
  const row = data as Record<string, unknown> | null;
  if (
    !row
    || !isAccountId(row.teamId) || row.teamId.toLowerCase() !== canonicalTeamId
    || !isAccountId(row.folderId) || row.folderId.toLowerCase() !== canonicalFolderId
    || row.deleted !== true
    || !isNonNegativeInt(row.unfiledEventCount)
  ) {
    throw new Error('团队文件夹删除结果无法核对，请刷新后重试。');
  }
  return { teamId: canonicalTeamId, folderId: canonicalFolderId, deleted: true, unfiledEventCount: row.unfiledEventCount };
}

export async function reorderTeamActivityFolders(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  folderIds: readonly string[],
  expectedFolderIds: readonly string[],
  signal?: AbortSignal,
): Promise<TeamActivityFoldersSnapshot> {
  if (!isAccountId(userId)) throw new Error('请选择有效的团队。');
  const canonicalTeamId = canonicalizeUuid(teamId, '请选择有效的团队。');
  const validated = validateReorderPermutation(folderIds, expectedFolderIds);
  const { data, error, status } = await rpcAsMember(client, userId, 'reorder_team_activity_folders', {
    p_team_id: canonicalTeamId,
    p_folder_ids: validated.folderIds,
    p_expected_folder_ids: validated.expectedFolderIds,
  }, signal);
  if (error) throw mapFolderRpcError('team', error, status, '团队文件夹排序尚未确认保存，请重试。');
  return parseTeamActivityFolders(data, canonicalTeamId);
}

export async function setTeamActivityFolderItems(
  client: SupabaseClient,
  userId: string,
  input: SetTeamActivityFolderItemsInput,
  signal?: AbortSignal,
): Promise<SetTeamActivityFolderItemsResult> {
  if (!isAccountId(userId)) throw new Error('请选择有效的团队。');
  const canonicalTeamId = canonicalizeUuid(input.teamId, '请选择有效的团队。');
  const canonicalFolderId = input.folderId === null ? null : canonicalizeUuid(input.folderId, '请选择有效的目标文件夹。');
  if (canonicalFolderId === null && input.expectedFolderRevision != null) throw new Error('移出未分类时无需指定文件夹版本。');
  if (input.expectedFolderRevision != null && !isPositiveInt(input.expectedFolderRevision)) throw new Error('文件夹版本号无效。');
  const uniqueEventIds = validateAssignEventIds(input.eventIds, false);
  const { data, error, status } = await rpcAsMember(client, userId, 'set_team_activity_folder_items', {
    p_team_id: canonicalTeamId,
    p_event_ids: uniqueEventIds,
    p_folder_id: canonicalFolderId,
    p_expected_folder_revision: input.expectedFolderRevision ?? null,
  }, signal);
  if (error) throw mapFolderRpcError('team', error, status, '团队活动归类尚未确认保存，请重试。');
  const row = data as Record<string, unknown> | null;
  const fail = (): never => { throw new Error('团队活动归类结果无法核对，请刷新后重试。'); };
  if (!row || !isAccountId(row.teamId) || row.teamId.toLowerCase() !== canonicalTeamId || !isNonNegativeInt(row.affectedCount)) return fail();
  const returnedFolderId = row.folderId === null ? null : (isAccountId(row.folderId) ? row.folderId.toLowerCase() : undefined);
  if (returnedFolderId !== canonicalFolderId) return fail();
  const returnedIds = parseEventIdArray(row.eventIds, fail);
  if (!sameEventIdSet(returnedIds, uniqueEventIds)) return fail();
  if (canonicalFolderId !== null ? row.affectedCount !== uniqueEventIds.length : row.affectedCount > uniqueEventIds.length) return fail();
  const updatedFolderRevisions = parseUpdatedFolderRevisions(row.updatedFolderRevisions, fail);
  return {
    teamId: canonicalTeamId,
    folderId: canonicalFolderId,
    eventIds: returnedIds,
    affectedCount: row.affectedCount,
    updatedFolderRevisions,
  };
}

export async function assignTeamActivityFolderItems(
  client: SupabaseClient,
  userId: string,
  input: AssignTeamActivityFolderItemsInput,
  signal?: AbortSignal,
): Promise<AssignTeamActivityFolderItemsResult> {
  if (!isAccountId(userId)) throw new Error('请选择有效的团队。');
  const canonicalTeamId = canonicalizeUuid(input.teamId, '请选择有效的团队。');
  const mode: ActivityFolderAssignMode = input.mode ?? 'set';
  if (!isAssignMode(mode)) throw new Error('文件夹归类模式无效。');
  const uniqueEventIds = validateAssignEventIds(input.eventIds, false);
  const uniqueFolderIds = validateAssignFolderIds(input.folderIds, mode, uniqueEventIds[0]);
  const expectedRevisions = validateExpectedFolderRevisions(input.expectedFolderRevisions, { allowEmpty: mode === 'set' });
  const { data, error, status } = await rpcAsMember(client, userId, 'assign_team_activity_folder_items', {
    p_team_id: canonicalTeamId,
    p_event_ids: uniqueEventIds,
    p_folder_ids: uniqueFolderIds,
    p_mode: mode,
    p_expected_folder_revisions: expectedRevisions,
  }, signal);
  if (error) {
    throw mapFolderRpcError('team', error, status, '团队活动归类尚未确认保存，请重试。', { multiAssign: true });
  }
  const row = data as Record<string, unknown> | null;
  const fail = (): never => { throw new Error('团队活动归类结果无法核对，请刷新后重试。'); };
  if (
    !row
    || !isAccountId(row.teamId) || row.teamId.toLowerCase() !== canonicalTeamId
    || row.mode !== mode
    || !isNonNegativeInt(row.affectedCount)
    || row.affectedCount > uniqueEventIds.length
  ) {
    return fail();
  }
  const returnedEventIds = parseEventIdArray(row.eventIds, fail);
  if (!sameEventIdSet(returnedEventIds, uniqueEventIds)) return fail();
  const returnedFolderIds = parseEventIdArray(row.folderIds, fail);
  if (!sameEventIdSet(returnedFolderIds, uniqueFolderIds)) return fail();
  const updatedFolderRevisions = parseUpdatedFolderRevisions(row.updatedFolderRevisions, fail);
  const items = parseAssignedFolderItems(row.items, uniqueEventIds, fail);
  return {
    teamId: canonicalTeamId,
    mode,
    eventIds: returnedEventIds,
    folderIds: returnedFolderIds,
    affectedCount: row.affectedCount,
    updatedFolderRevisions,
    items,
  };
}

export async function loadPersonalActivityFolders(
  client: SupabaseClient,
  userId: string,
  signal?: AbortSignal,
): Promise<PersonalActivityFoldersSnapshot> {
  if (!isAccountId(userId)) throw new Error('请先登录有效账号。');
  const { data, error, status } = await rpcAsMember(client, userId, 'list_personal_activity_folders', {}, signal);
  if (error) throw mapFolderRpcError('personal', error, status, '个人文件夹暂时无法读取，请重试。');
  return parsePersonalActivityFolders(data);
}

export async function createPersonalActivityFolder(
  client: SupabaseClient,
  userId: string,
  input: CreatePersonalActivityFolderInput,
  signal?: AbortSignal,
): Promise<CreatePersonalActivityFolderResult> {
  if (!isAccountId(userId)) throw new Error('请先登录有效账号。');
  const canonicalParentId = input.parentId != null ? canonicalizeUuid(input.parentId, '请选择有效的上级文件夹。') : null;
  const fields = validateMutationFields(input.name, input.colorTone ?? DEFAULT_FOLDER_TONE, input.icon ?? DEFAULT_FOLDER_ICON);
  const assignEventIds = input.assignEventIds !== undefined ? validateAssignEventIds(input.assignEventIds, true) : null;
  const { data, error, status } = await rpcAsMember(client, userId, 'create_personal_activity_folder', {
    p_name: fields.name,
    p_color_tone: fields.colorTone,
    p_icon_kind: fields.iconKind,
    p_icon_badge_text: fields.iconBadgeText,
    p_parent_id: canonicalParentId,
    p_assign_event_ids: assignEventIds && assignEventIds.length > 0 ? assignEventIds : null,
  }, signal);
  if (error) throw mapFolderRpcError('personal', error, status, '个人文件夹尚未确认创建，请重试。');
  const row = data as Record<string, unknown> | null;
  const fail = (): never => { throw new Error('个人文件夹创建结果无法核对，请刷新后重试。'); };
  const folder = parsePersonalActivityFolder(row?.folder);
  if (assignEventIds && !sameEventIdSet(folder.eventIds, assignEventIds)) return fail();
  const updatedFolderRevisions = parseUpdatedFolderRevisions(row?.updatedFolderRevisions, fail);
  return { folder, updatedFolderRevisions };
}

export async function updatePersonalActivityFolder(
  client: SupabaseClient,
  userId: string,
  input: UpdatePersonalActivityFolderInput,
  signal?: AbortSignal,
): Promise<PersonalActivityFolder> {
  if (!isAccountId(userId) || !isPositiveInt(input.expectedRevision)) {
    throw new Error('请选择有效的个人文件夹。');
  }
  const canonicalFolderId = canonicalizeUuid(input.folderId, '请选择有效的个人文件夹。');
  const updateParent = input.updateParent === true;
  let canonicalParentId: string | null = null;
  if (updateParent && input.parentId != null) {
    canonicalParentId = canonicalizeUuid(input.parentId, '请选择有效的上级文件夹。');
    if (canonicalParentId === canonicalFolderId) throw new Error('不能将文件夹移动到自身下级。');
  }
  const fields = validateMutationFields(input.name, input.colorTone, input.icon);
  const { data, error, status } = await rpcAsMember(client, userId, 'update_personal_activity_folder', {
    p_folder_id: canonicalFolderId,
    p_expected_revision: input.expectedRevision,
    p_name: fields.name,
    p_color_tone: fields.colorTone,
    p_icon_kind: fields.iconKind,
    p_icon_badge_text: fields.iconBadgeText,
    p_parent_id: updateParent ? canonicalParentId : null,
    p_update_parent: updateParent,
  }, signal);
  if (error) throw mapFolderRpcError('personal', error, status, '个人文件夹修改尚未确认保存，请重试。');
  const folder = parsePersonalActivityFolder((data as Record<string, unknown> | null)?.folder);
  if (folder.id !== canonicalFolderId) throw new Error('个人文件夹保存结果无法核对，请刷新后重试。');
  return folder;
}

export async function deletePersonalActivityFolder(
  client: SupabaseClient,
  userId: string,
  input: DeletePersonalActivityFolderInput,
  signal?: AbortSignal,
): Promise<DeletePersonalActivityFolderResult> {
  if (!isAccountId(userId) || !isPositiveInt(input.expectedRevision)) {
    throw new Error('请选择有效的个人文件夹。');
  }
  const canonicalFolderId = canonicalizeUuid(input.folderId, '请选择有效的个人文件夹。');
  const { data, error, status } = await rpcAsMember(client, userId, 'delete_personal_activity_folder', {
    p_folder_id: canonicalFolderId,
    p_expected_revision: input.expectedRevision,
  }, signal);
  if (error) throw mapFolderRpcError('personal', error, status, '个人文件夹删除尚未确认，请重试。');
  const row = data as Record<string, unknown> | null;
  if (
    !row || !isAccountId(row.folderId) || row.folderId.toLowerCase() !== canonicalFolderId || row.deleted !== true
    || !isNonNegativeInt(row.unfiledEventCount) || !isNonNegativeInt(row.reparentedChildCount)
  ) {
    throw new Error('个人文件夹删除结果无法核对，请刷新后重试。');
  }
  return {
    folderId: canonicalFolderId,
    deleted: true,
    unfiledEventCount: row.unfiledEventCount,
    reparentedChildCount: row.reparentedChildCount,
  };
}

export async function reorderPersonalActivityFolders(
  client: SupabaseClient,
  userId: string,
  folderIds: readonly string[],
  expectedFolderIds: readonly string[],
  signal?: AbortSignal,
): Promise<PersonalActivityFoldersSnapshot> {
  if (!isAccountId(userId)) throw new Error('请先登录有效账号。');
  const validated = validateReorderPermutation(folderIds, expectedFolderIds);
  const { data, error, status } = await rpcAsMember(client, userId, 'reorder_personal_activity_folders', {
    p_folder_ids: validated.folderIds,
    p_expected_folder_ids: validated.expectedFolderIds,
  }, signal);
  if (error) throw mapFolderRpcError('personal', error, status, '个人文件夹排序尚未确认保存，请重试。');
  return parsePersonalActivityFolders(data);
}

export async function setPersonalActivityFolderItems(
  client: SupabaseClient,
  userId: string,
  input: SetPersonalActivityFolderItemsInput,
  signal?: AbortSignal,
): Promise<SetPersonalActivityFolderItemsResult> {
  if (!isAccountId(userId)) throw new Error('请先登录有效账号。');
  const canonicalFolderId = input.folderId === null ? null : canonicalizeUuid(input.folderId, '请选择有效的目标文件夹。');
  if (canonicalFolderId === null && input.expectedFolderRevision != null) throw new Error('移出未分类时无需指定文件夹版本。');
  if (input.expectedFolderRevision != null && !isPositiveInt(input.expectedFolderRevision)) throw new Error('文件夹版本号无效。');
  const uniqueEventIds = validateAssignEventIds(input.eventIds, false);
  const { data, error, status } = await rpcAsMember(client, userId, 'set_personal_activity_folder_items', {
    p_event_ids: uniqueEventIds,
    p_folder_id: canonicalFolderId,
    p_expected_folder_revision: input.expectedFolderRevision ?? null,
  }, signal);
  if (error) throw mapFolderRpcError('personal', error, status, '个人活动归类尚未确认保存，请重试。');
  const row = data as Record<string, unknown> | null;
  const fail = (): never => { throw new Error('个人活动归类结果无法核对，请刷新后重试。'); };
  if (!row || !isNonNegativeInt(row.affectedCount)) return fail();
  const returnedFolderId = row.folderId === null ? null : (isAccountId(row.folderId) ? row.folderId.toLowerCase() : undefined);
  if (returnedFolderId !== canonicalFolderId) return fail();
  const returnedIds = parseEventIdArray(row.eventIds, fail);
  if (!sameEventIdSet(returnedIds, uniqueEventIds)) return fail();
  if (canonicalFolderId !== null ? row.affectedCount !== uniqueEventIds.length : row.affectedCount > uniqueEventIds.length) return fail();
  const updatedFolderRevisions = parseUpdatedFolderRevisions(row.updatedFolderRevisions, fail);
  return {
    folderId: canonicalFolderId,
    eventIds: returnedIds,
    affectedCount: row.affectedCount,
    updatedFolderRevisions,
  };
}

export async function assignPersonalActivityFolderItems(
  client: SupabaseClient,
  userId: string,
  input: AssignPersonalActivityFolderItemsInput,
  signal?: AbortSignal,
): Promise<AssignPersonalActivityFolderItemsResult> {
  if (!isAccountId(userId)) throw new Error('请先登录有效账号。');
  const mode: ActivityFolderAssignMode = input.mode ?? 'set';
  if (!isAssignMode(mode)) throw new Error('文件夹归类模式无效。');
  const uniqueEventIds = validateAssignEventIds(input.eventIds, false);
  const uniqueFolderIds = validateAssignFolderIds(input.folderIds, mode, uniqueEventIds[0]);
  const expectedRevisions = validateExpectedFolderRevisions(input.expectedFolderRevisions, { allowEmpty: mode === 'set' });
  const { data, error, status } = await rpcAsMember(client, userId, 'assign_personal_activity_folder_items', {
    p_event_ids: uniqueEventIds,
    p_folder_ids: uniqueFolderIds,
    p_mode: mode,
    p_expected_folder_revisions: expectedRevisions,
  }, signal);
  if (error) {
    throw mapFolderRpcError('personal', error, status, '个人活动归类尚未确认保存，请重试。', { multiAssign: true });
  }
  const row = data as Record<string, unknown> | null;
  const fail = (): never => { throw new Error('个人活动归类结果无法核对，请刷新后重试。'); };
  if (
    !row
    || row.mode !== mode
    || !isNonNegativeInt(row.affectedCount)
    || row.affectedCount > uniqueEventIds.length
  ) {
    return fail();
  }
  const returnedEventIds = parseEventIdArray(row.eventIds, fail);
  if (!sameEventIdSet(returnedEventIds, uniqueEventIds)) return fail();
  const returnedFolderIds = parseEventIdArray(row.folderIds, fail);
  if (!sameEventIdSet(returnedFolderIds, uniqueFolderIds)) return fail();
  const updatedFolderRevisions = parseUpdatedFolderRevisions(row.updatedFolderRevisions, fail);
  const items = parseAssignedFolderItems(row.items, uniqueEventIds, fail);
  return {
    mode,
    eventIds: returnedEventIds,
    folderIds: returnedFolderIds,
    affectedCount: row.affectedCount,
    updatedFolderRevisions,
    items,
  };
}
