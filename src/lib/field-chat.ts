import type { SupabaseClient } from '@supabase/supabase-js';
import { parseFieldMarkTarget, type FieldMarkTarget } from './field-marks.ts';

export type FieldChatScope = { teamId: string; eventId: string; userId: string; roomId?: string };
export type FieldChatRoom = {
  id: string;
  kind: 'main' | 'day' | 'venue';
  eventDay: string | null;
  venueId: string | null;
  label: string;
  customName: string | null;
  defaultLabel: string;
};
export type FieldChatMember = { userId: string; displayName: string };
export type FieldChatPresenceMember = FieldChatMember & { online: boolean };
export type FieldChatMainGrant = FieldChatMember & { granted: boolean };
export type FieldChatVenue = { id: string; name: string };
export type FieldChatHall = { id: string; name: string; venueName: string };
export type FieldChatReferenceKind = 'booth';
export type FieldChatMessage = {
  id: string;
  roomId?: string;
  sequence: string;
  authorId: string;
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
  mentioned: boolean;
  createdAt: string;
};
export type FieldChatSend = FieldChatScope & {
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
const filename = /^[1-3]-([0-9a-f]{64})\.(jpg|png|webp|gif)$/;
const imageExt: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
};
const imageTypeForExtension = new Map(Object.entries(imageExt).map(([type, extension]) => [extension, type]));
imageTypeForExtension.set('jpeg', 'image/jpeg');
const maxImageBytes = 8 * 1024 * 1024;
const heifType = 'image/heic';
const heifBrands = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
export const fieldChatImageTypes = Object.keys(imageExt).join(',');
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
  if (typeof m.id !== 'string' || !id.test(m.id) ||
    (scope.roomId !== undefined && m.roomId !== scope.roomId) ||
    typeof m.sequence !== 'string' || !/^[1-9]\d*$/.test(m.sequence) ||
    typeof m.authorId !== 'string' || !id.test(m.authorId) || typeof m.authorName !== 'string' ||
    (m.kind !== 'message' && m.kind !== 'rescue') || typeof m.body !== 'string' ||
    (m.taskId !== null && (typeof m.taskId !== 'string' || !id.test(m.taskId))) ||
    (m.taskLabel !== null && typeof m.taskLabel !== 'string') ||
    (m.referenceKind != null && (m.referenceKind !== 'booth' || m.taskId === null)) ||
    (m.taskRestricted !== undefined && typeof m.taskRestricted !== 'boolean') ||
    !strings(m.images) || m.images.length > 3 || !strings(m.mentionLabels) ||
    typeof m.mentioned !== 'boolean' || typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt))) {
    throw new FieldChatError('无法核对活动消息，请重新读取。');
  }
  for (const path of m.images) {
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
    sequence: m.sequence, authorId: m.authorId, authorName: m.authorName, kind: m.kind, body: m.body,
    taskId: m.taskId, taskLabel: m.taskLabel, taskRestricted: m.taskRestricted,
    ...(m.referenceKind === 'booth' ? { referenceKind: m.referenceKind } : {}),
    ...(mark ? { mark } : {}),
    ...(marks?.length ? { marks } : {}),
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

function droppedImageType(file: File, bytes: Uint8Array) {
  const fourcc = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (fourcc(0) === 'RIFF' && fourcc(8) === 'WEBP') return 'image/webp';
  if (fourcc(0) === 'GIF8') return 'image/gif';
  if (fourcc(4) === 'ftyp') {
    const boxSize = new DataView(bytes.buffer).getUint32(0);
    for (let offset = 8; offset + 4 <= Math.min(bytes.length, boxSize); offset += 4) {
      if (offset !== 12 && heifBrands.has(fourcc(offset))) return heifType;
    }
  }
  if (Object.hasOwn(imageExt, file.type)) return file.type;
  if (/^image\/hei[cf](?:-sequence)?$/.test(file.type)) return heifType;
  if (!file.type || file.type === 'application/octet-stream') {
    const extension = /\.([a-z]+)$/i.exec(file.name)?.[1]?.toLowerCase();
    if (extension === 'heic' || extension === 'heif') return heifType;
    return extension && imageTypeForExtension.get(extension);
  }
  return undefined;
}

async function canResizeDroppedImage(file: File, header: Uint8Array, signal?: AbortSignal) {
  if (file.type === 'image/jpeg') return true;
  if (file.type === 'image/webp') {
    const extended = String.fromCharCode(...header.subarray(12, 16)) === 'VP8X';
    return !extended || (header[20] & 2) === 0;
  }
  if (file.type !== 'image/png') return false;
  for (let offset = 8; offset + 12 <= file.size;) {
    const chunk = new Uint8Array(await file.slice(offset, offset + 8).arrayBuffer());
    signal?.throwIfAborted();
    const name = String.fromCharCode(...chunk.subarray(4));
    if (name === 'acTL') return false;
    if (name === 'IDAT') return true;
    offset += 12 + new DataView(chunk.buffer).getUint32(0);
  }
  return false;
}

async function encodeDroppedImage(file: File, signal?: AbortSignal): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    signal?.throwIfAborted();
    const scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Missing canvas context');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .9));
    signal?.throwIfAborted();
    if (!jpeg) throw new Error('Missing JPEG output');
    return new File([jpeg], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: jpeg.type, lastModified: file.lastModified });
  } catch {
    signal?.throwIfAborted();
    throw new FieldChatError(file.type === heifType ? '当前浏览器无法读取这张 HEIC／HEIF 图片。' : '无法缩小这张超过 8 MiB 的图片。', { rejected: true });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareFieldChatDroppedImages(files: readonly File[], signal?: AbortSignal): Promise<File[]> {
  const prepared: File[] = [];
  for (const file of files) {
    signal?.throwIfAborted();
    if (!file.size) checkFieldChatImage(file);
    const header = new Uint8Array(await file.slice(0, 64).arrayBuffer().catch(() => {
      signal?.throwIfAborted();
      throw new FieldChatError('浏览器无法读取拖入的图片。', { rejected: true });
    }));
    signal?.throwIfAborted();
    const type = droppedImageType(file, header);
    const image = type && file.type !== type ? new File([file], file.name, { type, lastModified: file.lastModified }) : file;
    const encoded = type === heifType || (image.size > maxImageBytes && await canResizeDroppedImage(image, header, signal))
      ? await encodeDroppedImage(image, signal) : image;
    checkFieldChatImage(encoded);
    prepared.push(encoded);
  }
  return prepared;
}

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
    const { error } = await client.storage.from(bucket).setHeader('Authorization', bearer)
      .upload(path, file, { upsert: false, contentType: file.type, cacheControl: '0' });
    signal?.throwIfAborted();
    const code = error && 'code' in error ? error.code : undefined;
    const duplicate = code === 'Duplicate' || code === 'ResourceAlreadyExists' || (error && (error.status === 409 || error.statusCode === '409')) ||
      (error && (error.status === 400 || error.statusCode === '400') && /^(?:asset|resource|the resource) already exists\.?$/i.test(error.message));
    if (error && !duplicate) throw new FieldChatError('图片上传未确认，可以重试发送同一条消息。');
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

export async function downloadFieldChatImage(client: SupabaseClient, scope: FieldChatScope, path: string, signal?: AbortSignal) {
  const { hash, extension } = imageParts(path, scope);
  const bearer = await getBearer(client, scope, signal);
  const { data, error } = await client.storage.from(bucket).setHeader('Authorization', bearer).download(path, {}, { signal, cache: 'no-store' });
  const contentType = Object.entries(imageExt).find(([, value]) => value === extension)?.[0];
  if (error || !data || data.size > maxImageBytes || !data.size || await hashImage(data) !== hash) {
    throw new FieldChatError('聊天图片暂时无法读取。');
  }
  await getBearer(client, scope, signal);
  return data.slice(0, data.size, contentType);
}

async function chatRoomRpc(
  client: SupabaseClient, scope: FieldChatScope, name: string, args: Record<string, unknown>, signal?: AbortSignal,
): Promise<unknown> {
  const bearer = await getBearer(client, scope, signal);
  const request = client.rpc(name, { p_team_id: scope.teamId, p_event_id: scope.eventId, ...args }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await getBearer(client, scope, signal);
  if (error?.code === '42501') throw new FieldChatError('当前账号无法执行此聊天室操作。', { denied: true });
  if (error?.code === '40001') throw new FieldChatError(name === 'create_named_field_chat_venue_room'
    ? '这个场馆的聊天室已创建，请刷新列表后进入或编辑。'
    : '其他设备已修改聊天室名称，请读取最新名称。', { conflict: true });
  if (error?.code === '22023' && name === 'set_field_chat_room_name') throw new FieldChatError('请填写有效的聊天室名称。', { rejected: true });
  if (error?.code === '22023') throw new FieldChatError('请检查活动日期、成员或场馆。', { rejected: true });
  if (error) throw new FieldChatError('聊天室暂时无法同步，请重试。');
  return data;
}

type RoomResponse = Omit<FieldChatRoom, 'customName' | 'defaultLabel'> & Partial<Pick<FieldChatRoom, 'customName' | 'defaultLabel'>>;

function isRoom(value: unknown): value is RoomResponse {
  if (!value || typeof value !== 'object') return false;
  const r = value as RoomResponse;
  return typeof r.id === 'string' && id.test(r.id) && typeof r.label === 'string' &&
    (r.customName == null || typeof r.customName === 'string') &&
    (r.defaultLabel === undefined || typeof r.defaultLabel === 'string') &&
    (r.eventDay === null || typeof r.eventDay === 'string') &&
    (r.kind === 'venue' ? typeof r.venueId === 'string' && id.test(r.venueId) && r.eventDay !== null
      : r.venueId === null && (r.kind === 'day' || (r.kind === 'main' && r.eventDay === null)));
}
function isVenue(value: unknown): value is FieldChatVenue {
  if (!value || typeof value !== 'object') return false;
  const v = value as FieldChatVenue;
  return typeof v.id === 'string' && id.test(v.id) && typeof v.name === 'string';
}
function isHall(value: unknown): value is FieldChatHall {
  return isVenue(value) && typeof (value as FieldChatHall).venueName === 'string';
}
function isMember(value: unknown): value is FieldChatMember {
  if (!value || typeof value !== 'object') return false;
  const m = value as FieldChatMember;
  return typeof m.userId === 'string' && id.test(m.userId) && typeof m.displayName === 'string';
}
function isGrant(value: unknown): value is FieldChatMainGrant {
  return isMember(value) && typeof (value as FieldChatMainGrant).granted === 'boolean';
}

export async function loadFieldChatRooms(client: SupabaseClient, scope: FieldChatScope, eventDay: string | null, signal?: AbortSignal) {
  const data = await chatRoomRpc(client, scope, 'list_field_chat_rooms', { p_event_day: eventDay }, signal);
  if (!data || typeof data !== 'object') throw new FieldChatError('无法核对聊天室。');
  const { rooms, venueOptions, canManage } = data as Record<string, unknown>;
  if (typeof canManage !== 'boolean' || !Array.isArray(rooms) || !rooms.every(isRoom) ||
    !rooms.every(room => room.kind === 'main' || room.eventDay === eventDay) ||
    !Array.isArray(venueOptions) || !venueOptions.every(isVenue)) throw new FieldChatError('无法核对聊天室。');
  return { rooms: rooms.map(room => ({ ...room, customName: room.customName ?? null, defaultLabel: room.defaultLabel ?? room.label })),
    venueOptions, canManage };
}

export async function setFieldChatRoomName(
  client: SupabaseClient, scope: FieldChatScope, room: FieldChatRoom, name: string, signal?: AbortSignal,
): Promise<FieldChatRoom> {
  const nextName = name.trim() || null;
  if (nextName && [...nextName].length > fieldChatRoomNameMax) {
    throw new FieldChatError(`聊天室名称最多 ${fieldChatRoomNameMax} 个字符。`, { rejected: true });
  }
  const data = await chatRoomRpc(client, { ...scope, roomId: room.id }, 'set_field_chat_room_name', {
    p_room_id: room.id, p_name: nextName, p_expected_name: room.customName, p_expected_user_id: scope.userId,
  }, signal);
  if (!isRoom(data) || data.id !== room.id || data.kind !== room.kind || data.eventDay !== room.eventDay ||
    data.venueId !== room.venueId || data.customName !== nextName || data.defaultLabel === undefined) {
    throw new FieldChatError('暂时无法核对名称是否已保存，请重试。');
  }
  return { ...data, customName: data.customName, defaultLabel: data.defaultLabel };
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
