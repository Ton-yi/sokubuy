import type { SupabaseClient } from '@supabase/supabase-js';

export type FieldChatScope = { teamId: string; eventId: string; userId: string };
export type FieldChatMessage = {
  id: string;
  sequence: string;
  authorId: string;
  authorName: string;
  kind: 'message' | 'rescue';
  body: string;
  taskId: string | null;
  taskLabel: string | null;
  images: string[];
  mentionLabels: string[];
  mentioned: boolean;
  createdAt: string;
};
export type FieldChatSend = FieldChatScope & {
  operationId: string;
  body: string;
  taskId?: string;
  mentionUsers?: string[];
  mentionAll?: boolean;
  mentionVenueId?: string;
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
const maxImageBytes = 8 * 1024 * 1024;
export const fieldChatImageTypes = Object.keys(imageExt).join(',');

export class FieldChatError extends Error {
  readonly denied: boolean;
  readonly rejected: boolean;
  constructor(message: string, { denied = false, rejected = false }: { denied?: boolean; rejected?: boolean } = {}) {
    super(message);
    this.denied = denied;
    this.rejected = rejected;
  }
}

async function getBearer(client: SupabaseClient, scope: FieldChatScope, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (![scope.teamId, scope.eventId, scope.userId].every(value => id.test(value))) {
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
  const [team, event, user, message, name, ...rest] = path.split('/');
  const match = filename.exec(name ?? '');
  if (rest.length || team !== scope.teamId || event !== scope.eventId || !id.test(user ?? '') || !id.test(message ?? '') || !match) {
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
    typeof m.sequence !== 'string' || !/^[1-9]\d*$/.test(m.sequence) ||
    typeof m.authorId !== 'string' || !id.test(m.authorId) || typeof m.authorName !== 'string' ||
    (m.kind !== 'message' && m.kind !== 'rescue') || typeof m.body !== 'string' ||
    (m.taskId !== null && (typeof m.taskId !== 'string' || !id.test(m.taskId))) ||
    (m.taskLabel !== null && typeof m.taskLabel !== 'string') ||
    !strings(m.images) || m.images.length > 3 || !strings(m.mentionLabels) ||
    typeof m.mentioned !== 'boolean' || typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt))) {
    throw new FieldChatError('无法核对活动消息，请重新读取。');
  }
  for (const path of m.images) {
    const parts = imageParts(path, scope);
    if (parts.user !== m.authorId || parts.message !== m.id) throw new FieldChatError('聊天图片与消息不匹配。');
  }
  return {
    id: m.id, sequence: m.sequence, authorId: m.authorId, authorName: m.authorName, kind: m.kind, body: m.body,
    taskId: m.taskId, taskLabel: m.taskLabel, images: m.images, mentionLabels: m.mentionLabels, mentioned: m.mentioned, createdAt: m.createdAt,
  };
}

export async function loadFieldChat(client: SupabaseClient, scope: FieldChatScope, cursors: { after?: string; before?: string } = {}, signal?: AbortSignal) {
  const bearer = await getBearer(client, scope, signal);
  const request = client.rpc('list_field_chat', {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_after: cursors.after ?? null, p_before: cursors.before ?? null,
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
  if (!imageExt[file.type] || !file.size || file.size > maxImageBytes) {
    throw new FieldChatError('请选择 8 MiB 以内的 JPEG、PNG、WebP 或 GIF 图片。', { rejected: true });
  }
}
async function hashImage(blob: Blob) {
  if (!crypto.subtle) throw new FieldChatError('图片需要通过 HTTPS 或本机预览地址发送。', { rejected: true });
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function sendFieldChatMessage(client: SupabaseClient, input: FieldChatSend, signal?: AbortSignal) {
  const scope = { teamId: input.teamId, eventId: input.eventId, userId: input.userId };
  const { operationId, body, taskId, mentionAll, mentionVenueId, kind } = input;
  const files = [...(input.files ?? [])];
  const users = [...new Set(input.mentionUsers ?? [])].sort();
  if (!id.test(operationId) || (taskId && !id.test(taskId)) || (mentionVenueId && !id.test(mentionVenueId)) ||
    users.some(value => !id.test(value)) || users.length > 40 || files.length > 3 || body.trim().length > 3000 ||
    (!body.trim() && !taskId && files.length === 0) || (kind === 'rescue' && !body.trim())) {
    throw new FieldChatError('请检查要发送的消息内容。', { rejected: true });
  }
  files.forEach(checkFieldChatImage);
  const images: string[] = [];
  for (const [index, file] of files.entries()) {
    const digest = await hashImage(file);
    const path = `${scopePrefix(scope)}${scope.userId}/${operationId}/${index + 1}-${digest}.${imageExt[file.type]}`;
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
  const request = client.rpc('send_field_chat_message', {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_operation_id: operationId, p_expected_user: scope.userId,
    p_kind: kind ?? 'message', p_body: body, p_task_id: taskId ?? null, p_images: images, p_mention_users: users,
    p_mention_all: mentionAll === true, p_mention_venue_id: mentionVenueId ?? null,
  }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await getBearer(client, scope, signal);
  if (error?.code === '42501') throw new FieldChatError('当前账号已无法在这场活动发送消息。', { denied: true });
  if (error?.code === '22023') throw new FieldChatError('发送条件已变化。请检查任务、成员或场馆后重试。', { rejected: true });
  if (error) throw new FieldChatError('发送结果尚未确认，可以重试同一条消息。');
  const message = messageFrom(data, scope);
  if (message.id !== operationId || message.authorId !== scope.userId) {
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
