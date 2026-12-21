import { isConflictCode } from './conflict-code.ts';
import { uploadManagedMedia, downloadManagedMediaBlob } from './media-storage.ts';
import type { FieldPreloadBudget } from './field-image-byte-store.ts';
import { readFieldAttachmentBytes } from './field-media-cache.ts';
import { prepareUploadImage } from './upload-image.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { parseFieldMarkTarget, type FieldMarkTarget } from './field-marks.ts';

export type FieldChatScope = { teamId: string; eventId: string; userId: string; roomId?: string };
export type FieldChatRoomKind = 'main' | 'day' | 'venue' | 'custom';
export type FieldChatRoomScope = 'main' | 'day' | 'venue' | 'hall' | 'hall_day' | 'event';
export type FieldChatRoom = {
  id: string;
  kind: FieldChatRoomKind;
  scope?: FieldChatRoomScope;
  isCustom?: boolean;
  eventDay: string | null;
  venueId: string | null;
  hallId?: string | null;
  hallName?: string | null;
  hallVenueName?: string | null;
  label: string;
  customName: string | null;
  defaultLabel: string;
  sortOrder?: number;
  archivedAt?: string | null;
  updatedAt?: string | null;
};
export type FieldChatHallOption = { id: string; name: string; venueId: string; venueName: string };
export type FieldChatEventHallOption = FieldChatHallOption & { eventDays: string[] };
export type FieldChatEventRoom = FieldChatRoom & {
  scope: FieldChatRoomScope;
  isCustom: boolean;
  hallId: string | null;
  hallName: string | null;
  hallVenueName: string | null;
  sortOrder: number;
  archivedAt: string | null;
  updatedAt: string | null;
  messageCount: number;
};
export type EventFieldChatRoomsSnapshot = {
  teamId: string;
  eventId: string;
  canManage: boolean;
  eventDays: string[];
  hallOptions: FieldChatEventHallOption[];
  rooms: FieldChatEventRoom[];
};
export type FieldChatRoomCreateInput = {
  name?: string | null;
  hallId?: string | null;
  eventDay?: string | null;
  sortOrder?: number | null;
};
export type FieldChatRoomUpdateInput = {
  roomId: string;
  name?: string | null;
  hallId?: string | null;
  clearHall?: boolean;
  eventDay?: string | null;
  clearEventDay?: boolean;
  sortOrder?: number | null;
  archived?: boolean | null;
  expectedUpdatedAt?: string | null;
};
export type FieldChatMember = { userId: string; displayName: string };
export type FieldChatPresenceMember = FieldChatMember & { online: boolean };
export type FieldChatMainGrant = FieldChatMember & { granted: boolean };
export type FieldChatVenue = { id: string; name: string };
export type FieldChatHall = { id: string; name: string; venueName: string };
export type FieldChatReferenceKind = 'booth';
export type FieldChatAuthorKind = 'member' | 'customer_portal';
export type FieldChatMessage = {
  id: string;
  roomId?: string;
  sequence: string;
  authorId: string | null;
  authorKind?: FieldChatAuthorKind;
  portalCustomerId?: string | null;
  authorName: string;
  kind: 'message' | 'rescue';
  body: string;
  taskId: string | null;
  taskLabel: string | null;
  referenceKind?: FieldChatReferenceKind;
  taskRestricted?: boolean;
  mark?: FieldMarkTarget;
  marks?: FieldMarkTarget[];
  images: string[];
  mentionLabels: string[];
  hallMentionLabels?: string[];
  mentioned: boolean;
  createdAt: string;
};
export type FieldChatSend = FieldChatScope & {
  hdImages?: boolean;
  operationId: string;
  body: string;
  taskId?: string;
  referenceKind?: FieldChatReferenceKind;
  mentionUsers?: string[];
  mentionAll?: boolean;
  mentionVenueId?: string;
  mentionHallIds?: string[];
  markTargets?: readonly Pick<FieldMarkTarget, 'mapId' | 'boothId'>[];
  kind?: FieldChatMessage['kind'];
  files?: readonly File[];
};

const bucket = 'stallrun-field-chat';
const idPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const id = new RegExp('^' + idPattern + '$');
const portalFilename = new RegExp('^' + idPattern + '-([0-9a-f]{64})\\.(jpg|png|webp|gif)$');
const filename = /^[1-3]-([0-9a-f]{64})\.(jpg|png|webp|gif)$/;
const imageExt: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
};
const maxImageBytes = 8 * 1024 * 1024;
export const fieldChatImageTypes = Object.keys(imageExt).join(',');
export const fieldChatImageInputTypes = fieldChatImageTypes + ',image/heic,image/heif,.heic,.heif';
export const fieldChatRoomNameMax = 80;

export class FieldChatError extends Error {
  readonly denied: boolean;
  readonly rejected: boolean;
  readonly conflict: boolean;
  constructor(message: string, { denied = false, rejected = false, conflict = false }: {
    denied?: boolean; rejected?: boolean; conflict?: boolean;
  } = {}) {
    super(message);
    this.denied = denied;
    this.rejected = rejected;
    this.conflict = conflict;
  }
}

async function getBearer(client: SupabaseClient, scope: FieldChatScope, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (![scope.teamId, scope.eventId, scope.userId].every(value => id.test(value)) || (scope.roomId !== undefined && !id.test(scope.roomId))) {
    throw new FieldChatError('请选择有效的活动和账号。', { rejected: true });
  }
  const { data, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  if (error || data.session?.user.id !== scope.userId || data.session.user.is_anonymous === true || !data.session.access_token) {
    throw new FieldChatError('登录状态已变化，请重新进入活动。', { denied: true });
  }
  return `Bearer ${data.session.access_token}`;
}

function scopePrefix(scope: FieldChatScope) {
  return `${scope.teamId}/${scope.eventId}/`;
}
function imageParts(path: string, scope: FieldChatScope) {
  const parts = path.split('/');
  if (parts[0] === 'portal') {
    const [, team, event, room, name] = parts;
    const match = portalFilename.exec(name ?? '');
    if (parts.length !== 5 || !id.test(team) || !id.test(event) || !id.test(room)
      || team !== scope.teamId || event !== scope.eventId || (scope.roomId !== undefined && room !== scope.roomId) || !match) {
      throw new FieldChatError('无法核对活动消息，请重新读取。');
    }
    return { room, hash: match[1], extension: match[2] };
  }
  const [team, event, user] = parts;
  const [message, name] = parts.slice(-2);
  const match = filename.exec(name ?? '');
  if ((parts.length !== 5 && (parts.length !== 6 || parts[3] !== scope.roomId)) ||
    team !== scope.teamId || event !== scope.eventId || !id.test(user ?? '') || !id.test(message ?? '') || !match) {
    throw new FieldChatError('无法核对聊天图片。');
  }
  return { user, message, hash: match[1], extension: match[2] };
}
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}
function messageFrom(value: unknown, scope: FieldChatScope): FieldChatMessage {
  if (!value || typeof value !== 'object') throw new FieldChatError('无法核对活动消息，请重新读取。');
  const m = value as Record<string, unknown>;
  const authorKind = m.authorKind === undefined ? 'member' : m.authorKind;
  if (authorKind !== 'member' && authorKind !== 'customer_portal') {
    throw new FieldChatError('无法核对活动消息，请重新读取。');
  }
  const validAuthor = authorKind === 'customer_portal'
    ? typeof m.portalCustomerId === 'string' && id.test(m.portalCustomerId)
      && (m.authorId === null || m.authorId === m.portalCustomerId)
    : typeof m.authorId === 'string' && id.test(m.authorId) && (m.portalCustomerId === undefined || m.portalCustomerId === null);
  if (typeof m.id !== 'string' || !id.test(m.id) ||
    (scope.roomId !== undefined && m.roomId !== scope.roomId) ||
    typeof m.sequence !== 'string' || !/^[1-9]\d*$/.test(m.sequence) ||
    !validAuthor || typeof m.authorName !== 'string' ||
    (m.kind !== 'message' && m.kind !== 'rescue') || typeof m.body !== 'string' ||
    (m.taskId !== null && (typeof m.taskId !== 'string' || !id.test(m.taskId))) ||
    (m.taskLabel !== null && typeof m.taskLabel !== 'string') ||
    (m.referenceKind != null && (m.referenceKind !== 'booth' || m.taskId === null)) ||
    (m.taskRestricted !== undefined && typeof m.taskRestricted !== 'boolean') ||
    !strings(m.images) || m.images.length > 3 || (authorKind === 'customer_portal' && new Set(m.images).size !== m.images.length) ||
    !strings(m.mentionLabels) ||
    (m.hallMentionLabels !== undefined && !strings(m.hallMentionLabels)) ||
    typeof m.mentioned !== 'boolean' || typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt))) {
    throw new FieldChatError('无法核对活动消息，请重新读取。');
  }
  for (const path of m.images) {
    if (authorKind === 'customer_portal') {
      if (!path.startsWith('portal/')) throw new FieldChatError('无法核对活动消息，请重新读取。');
      const { room } = imageParts(path, scope);
      if (m.roomId !== undefined && room !== m.roomId) throw new FieldChatError('无法核对活动消息，请重新读取。');
      continue;
    }
    const parts = imageParts(path, scope);
    if (parts.user !== m.authorId || parts.message !== m.id) throw new FieldChatError('聊天图片与消息不匹配。');
  }
  const mark = parseFieldMarkTarget(m.mark);
  if (m.mark != null && !mark) throw new FieldChatError('无法核对这条消息中的标记。');
  let marks: FieldMarkTarget[] | undefined;
  if (m.marks != null) {
    if (!Array.isArray(m.marks)) throw new FieldChatError('无法核对这条消息中的标记。');
    marks = m.marks.map(value => {
      const target = parseFieldMarkTarget(value);
      if (!target) throw new FieldChatError('无法核对这条消息中的标记。');
      return target;
    });
  }
  return {
    id: m.id, roomId: typeof m.roomId === 'string' ? m.roomId : undefined,
    sequence: m.sequence, authorId: m.authorId as string | null, authorName: m.authorName, kind: m.kind, body: m.body,
    ...(m.authorKind !== undefined ? { authorKind } : {}),
    ...(m.portalCustomerId !== undefined ? { portalCustomerId: m.portalCustomerId as string | null } : {}),
    taskId: m.taskId, taskLabel: m.taskLabel, taskRestricted: m.taskRestricted,
    ...(m.referenceKind === 'booth' ? { referenceKind: m.referenceKind } : {}),
    ...(mark ? { mark } : {}),
    ...(marks?.length ? { marks } : {}),
    ...(m.hallMentionLabels !== undefined ? { hallMentionLabels: m.hallMentionLabels } : {}),
    images: m.images, mentionLabels: m.mentionLabels, mentioned: m.mentioned, createdAt: m.createdAt,
  };
}

export async function loadFieldChat(client: SupabaseClient, scope: FieldChatScope, cursors: { after?: string; before?: string } = {}, signal?: AbortSignal) {
  const bearer = await getBearer(client, scope, signal);
  const request = client.rpc(scope.roomId ? 'list_field_chat_room_messages' : 'list_field_chat', {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_after: cursors.after ?? null, p_before: cursors.before ?? null,
    ...(scope.roomId ? { p_room_id: scope.roomId } : {}),
  }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await getBearer(client, scope, signal);
  if (error?.code === '42501') throw new FieldChatError('当前账号已无法读取这场活动的聊天。', { denied: true });
  if (error || !Array.isArray(data)) throw new FieldChatError('消息暂时无法同步，请检查网络后重试。');
  const result = data.map(value => messageFrom(value, scope));
  for (let i = 1; i < result.length; i++) {
    if (BigInt(result[i].sequence) <= BigInt(result[i - 1].sequence)) throw new FieldChatError('消息顺序无法核对，请重新读取。');
  }
  return result;
}

export function checkFieldChatImage(file: File) {
  if (!file.size) throw new FieldChatError('收到的图片文件为空。', { rejected: true });
  if (file.size > maxImageBytes) throw new FieldChatError('图片超过 8 MiB。', { rejected: true });
  if (!Object.hasOwn(imageExt, file.type)) throw new FieldChatError(
    `无法识别可发送的图片格式（${file.type.slice(0, 80) || '浏览器未提供类型'}）。请选择 JPEG、PNG、WebP 或 GIF。`, { rejected: true });
}

export function isFieldChatFileDrag(transfer: Pick<DataTransfer, 'types' | 'items' | 'files'>) {
  return transfer.types.includes('Files') || transfer.files.length > 0 || Array.from(transfer.items).some(item => item.kind === 'file');
}

export function readFieldChatDroppedImages(transfer: Pick<DataTransfer, 'items' | 'files'>): File[] {
  const files = Array.from(transfer.files);
  if (!files.length) {
    for (const item of Array.from(transfer.items)) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (!files.length) throw new FieldChatError('未能读取拖入的图片。', { rejected: true });
  if (files.length > 3) throw new FieldChatError('每条消息最多发送 3 张图片。', { rejected: true });
  return files;
}

export function checkFieldChatImageInput(file: File) {
  if (!file.size) throw new FieldChatError('收到的图片文件为空。', { rejected: true });
  if (!file.type || file.type === 'application/octet-stream' || file.type.startsWith('image/')) return;
  throw new FieldChatError(`无法识别可发送的图片格式（${file.type.slice(0, 80)}）。`, { rejected: true });
}

export async function prepareFieldChatImages(files: readonly File[], signal?: AbortSignal, options?: { hd?: boolean }) {
  if (files.length > 3) throw new FieldChatError('每条消息最多发送 3 张图片。', { rejected: true });
  const prepared: File[] = [];
  for (const file of files) {
    try {
      const encoded = await prepareUploadImage(file, { profile: 'ephemeral', maxBytes: maxImageBytes, hd: options?.hd }, signal);
      checkFieldChatImage(encoded);
      prepared.push(encoded);
    } catch (cause) {
      signal?.throwIfAborted();
      throw new FieldChatError(cause instanceof Error ? cause.message : '浏览器无法读取这张图片。', { rejected: true });
    }
  }
  return prepared;
}

export const prepareFieldChatDroppedImages = prepareFieldChatImages;

async function hashImage(blob: Blob) {
  if (!crypto.subtle) throw new FieldChatError('图片需要通过 HTTPS 或本机预览地址发送。', { rejected: true });
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function sendFieldChatMessage(client: SupabaseClient, input: FieldChatSend, signal?: AbortSignal) {
  const scope = { teamId: input.teamId, eventId: input.eventId, userId: input.userId, roomId: input.roomId };
  const { operationId, body, taskId, referenceKind, mentionAll, mentionVenueId, kind } = input;
  const files = [...(input.files ?? [])];
  const users = [...new Set(input.mentionUsers ?? [])].sort();
  const halls = [...new Set(input.mentionHallIds ?? [])].sort();
  const marks = [...new Map(input.markTargets?.map(target => [
    `${target.mapId}/${target.boothId ?? ''}`, { mapId: target.mapId, boothId: target.boothId },
  ])).values()];
  if (!id.test(operationId) || (taskId && !id.test(taskId)) || (mentionVenueId && !id.test(mentionVenueId)) ||
    (referenceKind !== undefined && (referenceKind !== 'booth' || !scope.roomId || !taskId)) ||
    (halls.length > 0 && (!scope.roomId || mentionVenueId)) || halls.some(value => !id.test(value)) || halls.length > 40 ||
    (marks.length > 0 && !scope.roomId) || marks.length > 40 ||
    marks.some(target => !id.test(target.mapId) || (target.boothId !== null && !id.test(target.boothId))) ||
    users.some(value => !id.test(value)) || users.length > 40 || files.length > 3 || body.trim().length > 3000 ||
    (!body.trim() && !taskId && files.length === 0 && marks.length === 0) || (kind === 'rescue' && !body.trim())) {
    throw new FieldChatError('请检查要发送的消息内容。', { rejected: true });
  }
  files.forEach(checkFieldChatImage);
  const images: string[] = [];
  for (const [index, file] of files.entries()) {
    const digest = await hashImage(file);
    const roomSegment = scope.roomId ? `${scope.roomId}/` : '';
    const path = `${scopePrefix(scope)}${scope.userId}/${roomSegment}${operationId}/${index + 1}-${digest}.${imageExt[file.type]}`;
    const bearer = await getBearer(client, scope, signal);
    try {
      await uploadManagedMedia(client, bucket, path, file, signal, { cacheControl: '0', headers: { Authorization: bearer } });
    } catch (cause) {
      signal?.throwIfAborted();
      throw new FieldChatError('图片上传未确认，请重试。');
    }
    images.push(path);
  }
  const bearer = await getBearer(client, scope, signal);
  const procedure = marks.length ? 'send_field_chat_room_message_with_mark'
    : referenceKind === 'booth' ? 'send_field_chat_room_message_with_booth'
    : halls.length ? 'send_field_chat_room_message_with_halls' : scope.roomId ? 'send_field_chat_room_message' : 'send_field_chat_message';
  const request = client.rpc(procedure, {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_operation_id: operationId, p_expected_user: scope.userId,
    p_kind: kind ?? 'message', p_body: body, p_task_id: taskId ?? null, p_images: images, p_mention_users: users,
    p_mention_all: mentionAll === true,
    ...(marks.length || referenceKind === 'booth' ? { p_mention_hall_ids: halls, p_mention_venue_id: mentionVenueId ?? null }
      : halls.length ? { p_mention_hall_ids: halls } : { p_mention_venue_id: mentionVenueId ?? null }),
    ...(marks.length ? { p_mark_targets: marks, p_booth_reference: referenceKind === 'booth' } : {}),
    ...(scope.roomId ? { p_room_id: scope.roomId } : {}),
  }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await getBearer(client, scope, signal);
  if (error?.code === '42501') throw new FieldChatError('当前账号已无法在这场活动发送消息。', { denied: true });
  if (error?.code === '22023') throw new FieldChatError('发送条件已变化。请检查任务、成员或展厅后重试。', { rejected: true });
  if (error) throw new FieldChatError('发送结果尚未确认，可以重试同一条消息。');
  const message = messageFrom(data, scope);
  const appliedMarks = message.marks ?? (message.mark ? [message.mark] : []);
  if (message.id !== operationId || message.authorId !== scope.userId || message.referenceKind !== referenceKind ||
    marks.some(mark => !appliedMarks.some(applied => applied.mapId === mark.mapId && (applied.boothId === null) === (mark.boothId === null)))) {
    throw new FieldChatError('发送结果尚未确认，可以重试同一条消息。');
  }
  return message;
}

export async function downloadFieldChatImage(client: SupabaseClient, scope: FieldChatScope, path: string, signal?: AbortSignal, preload?: FieldPreloadBudget) {
  const { hash, extension } = imageParts(path, scope);
  const bearer = await getBearer(client, scope, signal);
  const blob = await readFieldAttachmentBytes({ client, ...scope }, bucket, path, async active => {
    const data = await downloadManagedMediaBlob(client, bucket, path, active, bearer);
    const contentType = Object.entries(imageExt).find(([, value]) => value === extension)?.[0];
    if (!data || data.size > maxImageBytes || !data.size || await hashImage(data) !== hash) {
      throw new FieldChatError('聊天图片暂时无法读取。');
    }
    await getBearer(client, scope, active);
    return data.slice(0, data.size, contentType);
  }, async bytes => bytes.size > 0 && bytes.size <= maxImageBytes && await hashImage(bytes) === hash, signal, preload);
  await getBearer(client, scope, signal);
  return blob;
}

const roomTrimPattern = /^[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/g;
const roomControlPattern = /[\u0000-\u001F\u007F-\u009F]/;
const eventDayPattern = /^\d{4}-\d{2}-\d{2}$/;
const roomScopes = new Set<FieldChatRoomScope>(['main', 'day', 'venue', 'hall', 'hall_day', 'event']);

function trimRoomName(raw: string | null | undefined): string {
  return (raw ?? '').replace(roomTrimPattern, '');
}

export function deriveFieldChatRoomScope(room: Pick<FieldChatRoom, 'kind' | 'hallId' | 'eventDay' | 'scope'>): FieldChatRoomScope {
  if (room.scope && roomScopes.has(room.scope)) return room.scope;
  if (room.kind === 'main' || room.kind === 'day' || room.kind === 'venue') return room.kind;
  if (room.hallId && room.eventDay) return 'hall_day';
  if (room.hallId) return 'hall';
  if (room.eventDay) return 'day';
  return 'event';
}

function mapChatRoomRpcError(name: string, error: { code?: string; message?: string }): FieldChatError {
  const code = error.code;
  const detail = (error.message ?? '').toLowerCase();
  if (code === '42501') return new FieldChatError('当前账号无法执行此聊天室操作。', { denied: true });
  if (code === '23505') {
    return new FieldChatError('相同展厅与日期或同名的活跃聊天室已存在，请调整后再试。', { conflict: true });
  }
  if (isConflictCode(code)) {
    if (name === 'create_named_field_chat_venue_room') {
      return new FieldChatError('这个场馆的聊天室已创建，请刷新列表后进入或编辑。', { conflict: true });
    }
    if (name === 'reorder_field_chat_rooms') {
      return new FieldChatError('聊天室列表已被其他设备更新，请刷新后重新排序。', { conflict: true });
    }
    return new FieldChatError('其他设备已修改聊天室名称，请读取最新名称。', { conflict: true });
  }
  if (code === '23514') {
    if (detail.includes('main') || detail.includes('cannot be archived')) {
      return new FieldChatError('主聊天室不可归档。', { rejected: true });
    }
    if (detail.includes('100')) {
      return new FieldChatError('单场活动最多保留 100 个活跃聊天室。', { rejected: true });
    }
    if (detail.includes('name') || detail.includes('hall')) {
      return new FieldChatError('未绑定展厅时请填写聊天室名称。', { rejected: true });
    }
    return new FieldChatError('聊天室设置不符合规则，请检查后重试。', { rejected: true });
  }
  if (code === '22023') {
    if (name === 'set_field_chat_room_name') return new FieldChatError('请填写有效的聊天室名称。', { rejected: true });
    if (name === 'reorder_field_chat_rooms') {
      return new FieldChatError('排序列表包含无效或重复的聊天室，请刷新后重试。', { rejected: true });
    }
    if (detail.includes('only custom rooms can change scope')) {
      return new FieldChatError('系统默认聊天室不可更改展厅或日期范围。', { rejected: true });
    }
    if (detail.includes('scheduled activity day')) {
      return new FieldChatError('请选择该活动已安排的举办日。', { rejected: true });
    }
    if (detail.includes('hall configured')) {
      return new FieldChatError('请选择该活动（及所选日期）已配置的展厅。', { rejected: true });
    }
    if (name === 'create_field_chat_room' || name === 'update_field_chat_room') {
      return new FieldChatError('请检查聊天室名称、展厅或活动日期。', { rejected: true });
    }
    return new FieldChatError('请检查活动日期、成员或场馆。', { rejected: true });
  }
  return new FieldChatError('聊天室暂时无法同步，请重试。');
}

async function chatRoomRpc(
  client: SupabaseClient, scope: FieldChatScope, name: string, args: Record<string, unknown>, signal?: AbortSignal,
): Promise<unknown> {
  const bearer = await getBearer(client, scope, signal);
  const request = client.rpc(name, { p_team_id: scope.teamId, p_event_id: scope.eventId, ...args }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await getBearer(client, scope, signal);
  if (error) throw mapChatRoomRpcError(name, error);
  return data;
}

type RoomResponse = Omit<FieldChatRoom, 'customName' | 'defaultLabel'> & Partial<Pick<FieldChatRoom, 'customName' | 'defaultLabel'>>;

function isRoom(value: unknown): value is RoomResponse {
  if (!value || typeof value !== 'object') return false;
  const r = value as RoomResponse;
  if (typeof r.id !== 'string' || !id.test(r.id) || typeof r.label !== 'string') return false;
  if (r.customName != null && typeof r.customName !== 'string') return false;
  if (r.defaultLabel !== undefined && typeof r.defaultLabel !== 'string') return false;
  if (r.eventDay !== null && typeof r.eventDay !== 'string') return false;
  if (r.scope !== undefined && !roomScopes.has(r.scope)) return false;
  if (r.isCustom !== undefined && typeof r.isCustom !== 'boolean') return false;
  if (r.hallId != null && (typeof r.hallId !== 'string' || !id.test(r.hallId))) return false;
  if (r.hallName != null && typeof r.hallName !== 'string') return false;
  if (r.hallVenueName != null && typeof r.hallVenueName !== 'string') return false;
  if (r.sortOrder !== undefined && (typeof r.sortOrder !== 'number' || !Number.isInteger(r.sortOrder) || r.sortOrder < 0)) return false;
  if (r.archivedAt != null && typeof r.archivedAt !== 'string') return false;
  if (r.updatedAt != null && typeof r.updatedAt !== 'string') return false;
  if (r.kind === 'venue') {
    return typeof r.venueId === 'string' && id.test(r.venueId) && r.eventDay !== null && r.hallId == null;
  }
  if (r.kind === 'main') {
    return r.venueId === null && r.eventDay === null && r.hallId == null;
  }
  if (r.kind === 'day') {
    return r.venueId === null && r.hallId == null;
  }
  if (r.kind === 'custom') {
    return r.venueId === null;
  }
  return false;
}

function normalizeRoom(room: RoomResponse): FieldChatRoom & {
  scope: FieldChatRoomScope;
  isCustom: boolean;
  hallId: string | null;
  hallName: string | null;
  hallVenueName: string | null;
  sortOrder: number;
  archivedAt: string | null;
  updatedAt: string | null;
} {
  const hallId = room.hallId ?? null;
  const eventDay = room.eventDay ?? null;
  return {
    id: room.id,
    kind: room.kind,
    scope: deriveFieldChatRoomScope({ kind: room.kind, hallId, eventDay, scope: room.scope }),
    isCustom: typeof room.isCustom === 'boolean' ? room.isCustom : room.kind === 'custom',
    eventDay,
    venueId: room.venueId,
    hallId,
    hallName: room.hallName ?? null,
    hallVenueName: room.hallVenueName ?? null,
    defaultLabel: room.defaultLabel ?? room.label,
    customName: room.customName ?? null,
    label: room.label,
    sortOrder: typeof room.sortOrder === 'number' ? room.sortOrder : 0,
    archivedAt: room.archivedAt ?? null,
    updatedAt: room.updatedAt ?? null,
  };
}

function isVenue(value: unknown): value is FieldChatVenue {
  if (!value || typeof value !== 'object') return false;
  const v = value as FieldChatVenue;
  return typeof v.id === 'string' && id.test(v.id) && typeof v.name === 'string';
}
function isHall(value: unknown): value is FieldChatHall {
  return isVenue(value) && typeof (value as FieldChatHall).venueName === 'string';
}
function isHallOption(value: unknown): value is FieldChatHallOption {
  if (!isHall(value)) return false;
  const h = value as Partial<FieldChatHallOption>;
  return typeof h.venueId === 'string' && id.test(h.venueId);
}
function isEventHallOption(value: unknown): value is FieldChatEventHallOption {
  return isHallOption(value) && strings((value as Partial<FieldChatEventHallOption>).eventDays);
}
function isEventRoom(value: unknown): value is RoomResponse & { messageCount: number } {
  if (!isRoom(value)) return false;
  const count = (value as { messageCount?: unknown }).messageCount;
  return typeof count === 'number' && Number.isInteger(count) && count >= 0;
}
function isMember(value: unknown): value is FieldChatMember {
  if (!value || typeof value !== 'object') return false;
  const m = value as FieldChatMember;
  return typeof m.userId === 'string' && id.test(m.userId) && typeof m.displayName === 'string';
}
function isGrant(value: unknown): value is FieldChatMainGrant {
  return isMember(value) && typeof (value as FieldChatMainGrant).granted === 'boolean';
}

function parseEventRoomsSnapshot(data: unknown, scope: FieldChatScope): EventFieldChatRoomsSnapshot {
  if (!data || typeof data !== 'object') throw new FieldChatError('无法核对活动聊天室列表。');
  const raw = data as Record<string, unknown>;
  if (
    raw.teamId !== scope.teamId ||
    raw.eventId !== scope.eventId ||
    typeof raw.canManage !== 'boolean' ||
    !strings(raw.eventDays) ||
    !Array.isArray(raw.hallOptions) ||
    !raw.hallOptions.every(isEventHallOption) ||
    !Array.isArray(raw.rooms) ||
    !raw.rooms.every(isEventRoom)
  ) {
    throw new FieldChatError('无法核对活动聊天室列表。');
  }
  return {
    teamId: raw.teamId,
    eventId: raw.eventId,
    canManage: raw.canManage,
    eventDays: [...raw.eventDays],
    hallOptions: raw.hallOptions.map(option => ({ ...option, eventDays: [...option.eventDays] })),
    rooms: raw.rooms.map(room => ({ ...normalizeRoom(room), messageCount: room.messageCount })),
  };
}

export async function loadFieldChatRooms(client: SupabaseClient, scope: FieldChatScope, eventDay: string | null, signal?: AbortSignal): Promise<{
  rooms: FieldChatRoom[];
  venueOptions: FieldChatVenue[];
  hallOptions: FieldChatHallOption[];
  canManage: boolean;
}> {
  const data = await chatRoomRpc(client, scope, 'list_field_chat_rooms', { p_event_day: eventDay }, signal);
  if (!data || typeof data !== 'object') throw new FieldChatError('无法核对聊天室。');
  const { rooms, venueOptions, hallOptions, canManage } = data as Record<string, unknown>;
  if (
    typeof canManage !== 'boolean' ||
    !Array.isArray(rooms) ||
    !rooms.every(isRoom) ||
    !rooms.every(room => room.kind === 'main' || (room.kind === 'custom' && room.eventDay === null) || room.eventDay === eventDay) ||
    !Array.isArray(venueOptions) ||
    !venueOptions.every(isVenue) ||
    (hallOptions !== undefined && (!Array.isArray(hallOptions) || !hallOptions.every(isHallOption)))
  ) {
    throw new FieldChatError('无法核对聊天室。');
  }
  return {
    rooms: rooms.map(normalizeRoom),
    venueOptions,
    hallOptions: hallOptions ? [...hallOptions] : [],
    canManage,
  };
}

export async function listEventFieldChatRooms(
  client: SupabaseClient,
  scope: FieldChatScope,
  options?: { includeArchived?: boolean },
  signal?: AbortSignal,
): Promise<EventFieldChatRoomsSnapshot> {
  const data = await chatRoomRpc(
    client,
    scope,
    'list_event_field_chat_rooms',
    { p_include_archived: options?.includeArchived === true },
    signal,
  );
  return parseEventRoomsSnapshot(data, scope);
}

export async function createFieldChatRoom(
  client: SupabaseClient,
  scope: FieldChatScope,
  input: FieldChatRoomCreateInput,
  signal?: AbortSignal,
): Promise<FieldChatRoom> {
  const trimmedName = trimRoomName(input.name);
  const hallId = input.hallId ?? null;
  const eventDay = input.eventDay ?? null;
  const sortOrder = input.sortOrder ?? null;
  if (hallId !== null && !id.test(hallId)) {
    throw new FieldChatError('请选择有效的展厅。', { rejected: true });
  }
  if (!trimmedName && hallId === null) {
    throw new FieldChatError('未绑定展厅时请填写聊天室名称。', { rejected: true });
  }
  if (trimmedName && ([...trimmedName].length > fieldChatRoomNameMax || roomControlPattern.test(trimmedName))) {
    throw new FieldChatError(`请填写 1 至 ${fieldChatRoomNameMax} 个字符的有效聊天室名称。`, { rejected: true });
  }
  if (eventDay !== null && !eventDayPattern.test(eventDay)) {
    throw new FieldChatError('请选择有效的活动日期。', { rejected: true });
  }
  if (sortOrder !== null && (!Number.isInteger(sortOrder) || sortOrder < 0)) {
    throw new FieldChatError('聊天室排序值无效。', { rejected: true });
  }
  const data = await chatRoomRpc(
    client,
    scope,
    'create_field_chat_room',
    {
      p_name: trimmedName,
      p_hall_id: hallId,
      p_event_day: eventDay,
      p_sort_order: sortOrder,
    },
    signal,
  );
  if (!isRoom(data)) throw new FieldChatError('无法核对新增的聊天室。');
  return normalizeRoom(data);
}

export async function updateFieldChatRoom(
  client: SupabaseClient,
  scope: FieldChatScope,
  input: FieldChatRoomUpdateInput,
  signal?: AbortSignal,
): Promise<FieldChatRoom> {
  if (!id.test(input.roomId)) {
    throw new FieldChatError('请选择有效的聊天室。', { rejected: true });
  }
  const clearHall = input.clearHall === true;
  const clearEventDay = input.clearEventDay === true;
  const hallId = input.hallId ?? null;
  const eventDay = input.eventDay ?? null;
  const sortOrder = input.sortOrder ?? null;
  if ((clearHall && hallId !== null) || (clearEventDay && eventDay !== null)) {
    throw new FieldChatError('聊天室展厅或日期修改参数冲突。', { rejected: true });
  }
  if (hallId !== null && !id.test(hallId)) {
    throw new FieldChatError('请选择有效的展厅。', { rejected: true });
  }
  if (eventDay !== null && !eventDayPattern.test(eventDay)) {
    throw new FieldChatError('请选择有效的活动日期。', { rejected: true });
  }
  if (sortOrder !== null && (!Number.isInteger(sortOrder) || sortOrder < 0)) {
    throw new FieldChatError('聊天室排序值无效。', { rejected: true });
  }
  let nameArg: string | null = null;
  if (typeof input.name === 'string') {
    const trimmed = trimRoomName(input.name);
    if (trimmed && ([...trimmed].length > fieldChatRoomNameMax || roomControlPattern.test(trimmed))) {
      throw new FieldChatError(`请填写 1 至 ${fieldChatRoomNameMax} 个字符的有效聊天室名称。`, { rejected: true });
    }
    nameArg = trimmed;
  }
  const data = await chatRoomRpc(
    client,
    { ...scope, roomId: input.roomId },
    'update_field_chat_room',
    {
      p_room_id: input.roomId,
      p_name: nameArg,
      p_hall_id: clearHall ? null : hallId,
      p_clear_hall: clearHall,
      p_event_day: clearEventDay ? null : eventDay,
      p_clear_event_day: clearEventDay,
      p_sort_order: sortOrder,
      p_archived: typeof input.archived === 'boolean' ? input.archived : null,
      p_expected_updated_at: input.expectedUpdatedAt ?? null,
    },
    signal,
  );
  if (!isRoom(data) || data.id !== input.roomId) {
    throw new FieldChatError('暂时无法核对聊天室修改是否已保存，请重试。');
  }
  return normalizeRoom(data);
}

export async function reorderFieldChatRooms(
  client: SupabaseClient,
  scope: FieldChatScope,
  roomIds: readonly string[],
  signal?: AbortSignal,
): Promise<EventFieldChatRoomsSnapshot> {
  if (!roomIds.every(roomId => id.test(roomId)) || new Set(roomIds).size !== roomIds.length) {
    throw new FieldChatError('排序列表包含无效或重复的聊天室。', { rejected: true });
  }
  const data = await chatRoomRpc(
    client,
    scope,
    'reorder_field_chat_rooms',
    { p_room_ids: [...roomIds] },
    signal,
  );
  return parseEventRoomsSnapshot(data, scope);
}

export async function setFieldChatRoomName(
  client: SupabaseClient, scope: FieldChatScope, room: FieldChatRoom, name: string, signal?: AbortSignal,
): Promise<FieldChatRoom> {
  const nextName = trimRoomName(name) || null;
  if (nextName && ([...nextName].length > fieldChatRoomNameMax || roomControlPattern.test(nextName))) {
    throw new FieldChatError(`聊天室名称最多 ${fieldChatRoomNameMax} 个字符。`, { rejected: true });
  }
  const data = await chatRoomRpc(client, { ...scope, roomId: room.id }, 'set_field_chat_room_name', {
    p_room_id: room.id, p_name: nextName, p_expected_name: room.customName, p_expected_user_id: scope.userId,
  }, signal);
  if (!isRoom(data) || data.id !== room.id || data.kind !== room.kind || data.eventDay !== room.eventDay ||
    data.venueId !== room.venueId || (data.customName ?? null) !== nextName || data.defaultLabel === undefined) {
    throw new FieldChatError('暂时无法核对名称是否已保存，请重试。');
  }
  return normalizeRoom(data);
}

export async function loadFieldChatRoomMembers(client: SupabaseClient, scope: FieldChatScope, signal?: AbortSignal) {
  const data = await chatRoomRpc(client, scope, 'list_field_chat_room_members', { p_room_id: scope.roomId }, signal);
  if (!Array.isArray(data) || !data.every(isMember)) throw new FieldChatError('无法核对聊天室成员。');
  return data;
}

export async function pulseFieldChatPresence(client: SupabaseClient, scope: FieldChatScope & { roomId: string }, signal: AbortSignal) {
  await chatRoomRpc(client, scope, 'pulse_field_chat_presence', { p_room_id: scope.roomId, p_expected_user_id: scope.userId }, signal);
}

export async function loadFieldChatPresence(client: SupabaseClient, scope: FieldChatScope & { roomId: string }, signal: AbortSignal) {
  const data = await chatRoomRpc(client, scope, 'list_field_chat_presence', { p_room_id: scope.roomId, p_expected_user_id: scope.userId }, signal);
  if (!Array.isArray(data) || !data.every((member): member is FieldChatPresenceMember =>
    isMember(member) && typeof (member as Partial<FieldChatPresenceMember>).online === 'boolean')) {
    throw new FieldChatError('无法核对聊天室在线状态。');
  }
  return data;
}

export async function loadFieldChatRoomHalls(client: SupabaseClient, scope: FieldChatScope & { roomId: string }, signal?: AbortSignal) {
  const data = await chatRoomRpc(client, scope, 'list_field_chat_room_halls', { p_room_id: scope.roomId }, signal);
  if (!Array.isArray(data) || !data.every(isHall)) throw new FieldChatError('无法核对聊天室展厅。');
  return data;
}

export async function createFieldChatVenueRoom(
  client: SupabaseClient, scope: FieldChatScope, eventDay: string, venueId: string, name: string, signal?: AbortSignal,
) {
  const nextName = name.trim();
  if (!nextName || [...nextName].length > fieldChatRoomNameMax || /[\u0000-\u001f\u007f]/.test(nextName)) {
    throw new FieldChatError(`请填写 1 至 ${fieldChatRoomNameMax} 个字符的聊天室名称。`, { rejected: true });
  }
  if (!id.test(venueId)) throw new FieldChatError('请选择已有场馆。', { rejected: true });
  const data = await chatRoomRpc(client, scope, 'create_named_field_chat_venue_room', {
    p_event_day: eventDay, p_venue_id: venueId, p_name: nextName, p_expected_user_id: scope.userId,
  }, signal);
  if (typeof data !== 'string' || !id.test(data)) throw new FieldChatError('无法核对新增的聊天室。');
  return data;
}

export async function loadFieldChatMainGrants(client: SupabaseClient, scope: FieldChatScope, signal?: AbortSignal) {
  const data = await chatRoomRpc(client, scope, 'list_field_chat_main_grants', {}, signal);
  if (!Array.isArray(data) || !data.every(isGrant)) throw new FieldChatError('无法核对主聊天室权限。');
  return data;
}

export async function setFieldChatMainGrant(
  client: SupabaseClient, scope: FieldChatScope, userId: string, granted: boolean, signal?: AbortSignal,
) {
  const data = await chatRoomRpc(client, scope, 'set_field_chat_main_grant', {
    p_user_id: userId, p_granted: granted, p_expected_user_id: scope.userId,
  }, signal);
  if (!Array.isArray(data) || !data.every(isGrant)) throw new FieldChatError('无法核对主聊天室权限。');
  return data;
}
