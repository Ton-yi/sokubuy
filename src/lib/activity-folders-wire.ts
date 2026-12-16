import { isConflictCode } from './conflict-code.ts';
import {
  ACTIVITY_FOLDER_BATCH_MAX_EVENTS,
  ACTIVITY_FOLDER_MAX_DEPTH,
  isStrictStoredFolderIcon,
  isValidFolderTone,
  validateFolderIcon,
  validateFolderName,
  type ActivityFolderIcon,
  type ActivityFolderTone,
} from './activity-folder-meta.ts';
import {
  sortActivityFolders,
  type PersonalActivityFolder,
  type PersonalActivityFoldersSnapshot,
  type TeamActivityFolder,
  type TeamActivityFoldersSnapshot,
} from './activity-folder-domain.ts';
import { MemberRpcFailure } from './member-operations.ts';
import { isAccountId } from './team-members.ts';

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/u.test(value) && Number.isFinite(Date.parse(value));

export const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

/** Canonicalizes a validated UUID to PostgreSQL lowercase format. */
export function canonicalizeUuid(value: unknown, errorMessage: string): string {
  if (!isAccountId(value)) throw new Error(errorMessage);
  return value.toLowerCase();
}

export function parseEventIdArray(value: unknown, fail: () => never): string[] {
  if (!Array.isArray(value)) return fail();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (!isAccountId(item)) return fail();
    const canonical = item.toLowerCase();
    if (seen.has(canonical)) return fail();
    seen.add(canonical);
    out.push(canonical);
  }
  return out;
}

export function parseUpdatedFolderRevisions(value: unknown, fail: () => never): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const out: Record<string, number> = {};
  for (const [key, rev] of Object.entries(value as Record<string, unknown>)) {
    if (!isAccountId(key) || !isPositiveInt(rev)) return fail();
    const canonical = key.toLowerCase();
    if (Object.hasOwn(out, canonical)) return fail();
    out[canonical] = rev;
  }
  return out;
}

function parseFolderCommon(value: unknown, fail: () => never) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const row = value as Record<string, unknown>;
  if (!isAccountId(row.id)) return fail();
  const id = row.id.toLowerCase();
  if (typeof row.name !== 'string') return fail();
  const nameCheck = validateFolderName(row.name);
  if (!nameCheck.ok || nameCheck.name !== row.name) return fail();
  if (!isValidFolderTone(row.colorTone)) return fail();
  if (!isStrictStoredFolderIcon(row.icon)) return fail();
  if (!isNonNegativeInt(row.sortOrder) || !isPositiveInt(row.revision)) return fail();
  if (!isIsoTimestamp(row.createdAt) || !isIsoTimestamp(row.updatedAt)) return fail();
  const eventIds = parseEventIdArray(row.eventIds, fail);
  return {
    id,
    name: row.name,
    colorTone: row.colorTone,
    icon: row.icon.badgeText !== undefined ? { kind: row.icon.kind, badgeText: row.icon.badgeText } : { kind: row.icon.kind },
    sortOrder: row.sortOrder,
    revision: row.revision,
    eventIds,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    raw: row,
  };
}

export function parseTeamActivityFolder(value: unknown, expectedTeamId: string): TeamActivityFolder {
  const fail = (): never => { throw new Error('团队文件夹数据无法核对，请刷新后重试。'); };
  if (!isAccountId(expectedTeamId)) return fail();
  const canonicalTeamId = expectedTeamId.toLowerCase();
  const base = parseFolderCommon(value, fail);
  if (
    base.raw.scope !== 'team'
    || !isAccountId(base.raw.teamId)
    || base.raw.teamId.toLowerCase() !== canonicalTeamId
    || base.raw.parentId !== null
  ) {
    return fail();
  }
  return {
    id: base.id,
    scope: 'team',
    teamId: canonicalTeamId,
    parentId: null,
    name: base.name,
    colorTone: base.colorTone,
    icon: base.icon,
    sortOrder: base.sortOrder,
    revision: base.revision,
    eventIds: base.eventIds,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
  };
}

export function parsePersonalActivityFolder(value: unknown): PersonalActivityFolder {
  const fail = (): never => { throw new Error('个人文件夹数据无法核对，请刷新后重试。'); };
  const base = parseFolderCommon(value, fail);
  const rawParent = base.raw.parentId;
  let parentId: string | null = null;
  if (rawParent !== null) {
    if (!isAccountId(rawParent)) return fail();
    parentId = rawParent.toLowerCase();
    if (parentId === base.id) return fail();
  }
  if (base.raw.scope !== 'personal') return fail();
  return {
    id: base.id,
    scope: 'personal',
    parentId,
    name: base.name,
    colorTone: base.colorTone,
    icon: base.icon,
    sortOrder: base.sortOrder,
    revision: base.revision,
    eventIds: base.eventIds,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
  };
}

export function parseTeamActivityFolders(value: unknown, teamId: string): TeamActivityFoldersSnapshot {
  const fail = (): never => { throw new Error('团队文件夹列表无法核对，请刷新后重试。'); };
  if (!isAccountId(teamId) || !value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const canonicalTeamId = teamId.toLowerCase();
  const row = value as Record<string, unknown>;
  if (
    !isAccountId(row.teamId)
    || row.teamId.toLowerCase() !== canonicalTeamId
    || typeof row.canManage !== 'boolean'
    || !Array.isArray(row.folders)
  ) {
    return fail();
  }
  const seenFolders = new Set<string>();
  const seenEvents = new Set<string>();
  const folders: TeamActivityFolder[] = [];
  for (const item of row.folders) {
    const parsed = parseTeamActivityFolder(item, canonicalTeamId);
    if (seenFolders.has(parsed.id)) return fail();
    seenFolders.add(parsed.id);
    for (const eventId of parsed.eventIds) {
      if (seenEvents.has(eventId)) return fail();
      seenEvents.add(eventId);
    }
    folders.push(parsed);
  }
  return { teamId: canonicalTeamId, canManage: row.canManage, folders: sortActivityFolders(folders) };
}

export function parsePersonalActivityFolders(value: unknown): PersonalActivityFoldersSnapshot {
  const fail = (): never => { throw new Error('个人文件夹列表无法核对，请刷新后重试。'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.folders)) return fail();
  const seenFolders = new Set<string>();
  const seenEvents = new Set<string>();
  const folders: PersonalActivityFolder[] = [];
  for (const item of row.folders) {
    const parsed = parsePersonalActivityFolder(item);
    if (seenFolders.has(parsed.id)) return fail();
    seenFolders.add(parsed.id);
    for (const eventId of parsed.eventIds) {
      if (seenEvents.has(eventId)) return fail();
      seenEvents.add(eventId);
    }
    folders.push(parsed);
  }
  // Validate complete personal folder hierarchy: parent existence, acyclicity, and max depth 6.
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  for (const folder of folders) {
    let depth = 0;
    let cursor = folder.parentId;
    const chain = new Set<string>([folder.id]);
    while (cursor !== null) {
      const parent = byId.get(cursor);
      if (!parent || chain.has(cursor)) return fail();
      chain.add(cursor);
      depth += 1;
      if (depth > ACTIVITY_FOLDER_MAX_DEPTH) return fail();
      cursor = parent.parentId;
    }
  }
  return { folders: sortActivityFolders(folders) };
}

export function validateMutationFields(name: string, colorTone: ActivityFolderTone, icon: ActivityFolderIcon) {
  const nameCheck = validateFolderName(name);
  if (!nameCheck.ok) {
    if (nameCheck.reason === 'empty_name') throw new Error('请填写文件夹名称。');
    if (nameCheck.reason === 'too_long') throw new Error('文件夹名称最多 40 个字符。');
    throw new Error('文件夹名称不能包含控制字符。');
  }
  if (!isValidFolderTone(colorTone)) {
    throw new Error('请选择有效的文件夹颜色。');
  }
  const iconCheck = validateFolderIcon(icon);
  if (!iconCheck.ok) {
    if (iconCheck.reason === 'badge_empty') throw new Error('请填写自定义图标字符。');
    if (iconCheck.reason === 'latin_invalid_char' || iconCheck.reason === 'latin_too_long') {
      throw new Error('字母／数字徽标仅支持 1–3 位半角英文字母或数字。');
    }
    if (iconCheck.reason === 'kana_invalid_char' || iconCheck.reason === 'kana_too_long') {
      throw new Error('假名徽标仅支持 1 个平假名或片假名字符。');
    }
    throw new Error('请选择有效的文件夹图标。');
  }
  return {
    name: nameCheck.name,
    colorTone,
    iconKind: iconCheck.icon.kind,
    iconBadgeText: iconCheck.icon.badgeText ?? null,
  };
}

export function validateAssignEventIds(eventIds: readonly string[], allowEmpty: boolean): string[] {
  if (!allowEmpty && eventIds.length === 0) throw new Error('请至少选择一个活动。');
  if (eventIds.length > ACTIVITY_FOLDER_BATCH_MAX_EVENTS) {
    throw new Error(`单次最多归类 ${ACTIVITY_FOLDER_BATCH_MAX_EVENTS} 场活动。`);
  }
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of eventIds) {
    if (!isAccountId(id)) throw new Error('请选择有效的活动。');
    const canonical = id.toLowerCase();
    if (!seen.has(canonical)) {
      seen.add(canonical);
      unique.push(canonical);
    }
  }
  return unique;
}

export function validateReorderPermutation(
  folderIds: readonly string[],
  expectedFolderIds: readonly string[],
): { folderIds: string[]; expectedFolderIds: string[] } {
  const canonicalizeUnique = (ids: readonly string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of ids) {
      if (!isAccountId(id)) throw new Error('文件夹排序清单包含无效或重复编号。');
      const canonical = id.toLowerCase();
      if (seen.has(canonical)) throw new Error('文件夹排序清单包含无效或重复编号。');
      seen.add(canonical);
      out.push(canonical);
    }
    return out;
  };
  const next = canonicalizeUnique(folderIds);
  const expected = canonicalizeUnique(expectedFolderIds);
  if (next.length !== expected.length) {
    throw new Error('目标文件夹顺序与当前列表不一致，请刷新后重试。');
  }
  const expectedSet = new Set(expected);
  if (!next.every(id => expectedSet.has(id))) {
    throw new Error('目标文件夹顺序与当前列表不一致，请刷新后重试。');
  }
  return { folderIds: next, expectedFolderIds: expected };
}

export function sameEventIdSet(returnedIds: readonly string[], expectedIds: readonly string[]): boolean {
  if (returnedIds.length !== expectedIds.length) return false;
  const expected = new Set(expectedIds);
  return returnedIds.every(id => expected.has(id));
}

export function mapFolderRpcError(
  scope: 'team' | 'personal',
  error: { code: string; message?: string },
  status: number,
  fallbackMessage: string,
): MemberRpcFailure {
  if (isConflictCode(error.code)) {
    return new MemberRpcFailure('文件夹状态已变化，请刷新后再试。', error.code, status);
  }
  if (error.code === '42501') {
    return new MemberRpcFailure(
      scope === 'team'
        ? '当前账号没有操作该团队文件夹的权限。'
        : '当前账号无法操作该个人文件夹或所选活动。',
      error.code,
      status,
    );
  }
  if (error.code === '23505') {
    return new MemberRpcFailure('已存在同名文件夹，请更换名称。', error.code, status);
  }
  if (error.code === '23514') {
    return new MemberRpcFailure('文件夹数量或层级已达到上限。', error.code, status);
  }
  if (error.code === '22023') {
    return new MemberRpcFailure('文件夹名称、图标或参数格式无效，请检查后重试。', error.code, status);
  }
  if (error.code === 'PGRST202' || error.code === '42883') {
    return new MemberRpcFailure('请先应用活动文件夹数据库迁移。', error.code, status);
  }
  return new MemberRpcFailure(fallbackMessage, error.code, status);
}
