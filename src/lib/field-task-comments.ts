import type { FieldPreloadBudget } from './field-image-byte-store.ts';
import { readFieldAttachmentBytes } from './field-media-cache.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { checkFieldChatImage, type FieldChatHall, type FieldChatMember } from './field-chat.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type FieldTaskCommentScope = { teamId: string; eventId: string; taskId: string; userId: string };
export type FieldTaskComment = {
  id: string;
  taskId: string;
  authorId: string;
  authorName: string;
  body: string;
  images: string[];
  mentionUserIds: string[];
  mentionAll: boolean;
  mentionHallIds: string[];
  mentionLabels: string[];
  createdAt: string;
  editedAt: string | null;
  version: string;
};

type CommentCursor = Pick<FieldTaskComment, 'id' | 'createdAt'>;
export type FieldTaskCommentTargets = { members: FieldChatMember[]; halls: FieldChatHall[] };
export type FieldTaskCommentWrite = {
  operationId: string;
  // Older durable drafts used the task endpoint and must replay there for the same receipt.
  boothScope?: boolean;
  comment?: Pick<FieldTaskComment, 'id' | 'version'>;
  body: string;
  keptImages: readonly string[];
  hdImages?: boolean;
  files: readonly File[];
  mentionUsers: readonly string[];
  mentionAll: boolean;
  mentionHallIds: readonly string[];
};

export function isCommentDraftDirty({ body, keptImages, files }: Pick<FieldTaskCommentWrite, 'body' | 'keptImages' | 'files'>,
  original?: Pick<FieldTaskComment, 'body' | 'images'>) {
  const images = original?.images ?? [];
  return body !== (original?.body ?? '') || files.length > 0 || keptImages.length !== images.length
    || keptImages.some((image, index) => image !== images[index]);
}

const commentSaves = new EventTarget();
type CommentEventScope = Omit<FieldTaskCommentScope, 'taskId'>;
const commentEventKey = ({ teamId, eventId, userId }: CommentEventScope) => JSON.stringify([teamId, eventId, userId]);

export function subscribeFieldTaskCommentSaves(scope: CommentEventScope, saved: (comment: FieldTaskComment) => void) {
  const key = commentEventKey(scope);
  const receive = (event: Event) => saved((event as CustomEvent<FieldTaskComment>).detail);
  commentSaves.addEventListener(key, receive);
  return () => commentSaves.removeEventListener(key, receive);
}

export const FIELD_TASK_COMMENT_PAGE_SIZE = 100;
export const FIELD_TASK_COMMENT_MAX_LENGTH = 3000;
export const FIELD_TASK_COMMENT_MAX_IMAGES = 3;
const bucket = 'stallrun-field-task-comments';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const filename = /^[1-3]-([0-9a-f]{64})\.(jpg|png|webp|gif)$/;
const contentTypes: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
};
const maxImageBytes = 8 * 1024 * 1024;

export class FieldTaskCommentError extends Error {
  readonly rejected: boolean;
  readonly denied: boolean;
  constructor(message: string, rejected = false, denied = false) {
    super(message);
    this.rejected = rejected;
    this.denied = denied;
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function imageParts(path: string, scope: FieldTaskCommentScope) {
  const [teamId, eventId, authorId, taskId, uploadId, name, ...rest] = path.split('/');
  const match = filename.exec(name ?? '');
  if (rest.length || teamId !== scope.teamId || eventId !== scope.eventId || taskId !== scope.taskId ||
    !uuid.test(authorId ?? '') || !uuid.test(uploadId ?? '') || !match) {
    throw new FieldTaskCommentError('无法核对这张评论图片。');
  }
  return { authorId, hash: match[1], contentType: contentTypes[match[2]] };
}

function commentFrom(value: unknown, scope: FieldTaskCommentScope): FieldTaskComment {
  const item = value as Partial<FieldTaskComment> | null;
  if (!item || typeof item.id !== 'string' || !uuid.test(item.id) || item.taskId !== scope.taskId ||
    typeof item.authorId !== 'string' || !uuid.test(item.authorId) || typeof item.authorName !== 'string' || typeof item.body !== 'string' ||
    !isStringArray(item.images) || item.images.length > FIELD_TASK_COMMENT_MAX_IMAGES ||
    !isStringArray(item.mentionUserIds) || !item.mentionUserIds.every(id => uuid.test(id)) ||
    !isStringArray(item.mentionHallIds) || !item.mentionHallIds.every(id => uuid.test(id)) ||
    typeof item.mentionAll !== 'boolean' || !isStringArray(item.mentionLabels) ||
    typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt)) ||
    (item.editedAt !== null && (typeof item.editedAt !== 'string' || !Number.isFinite(Date.parse(item.editedAt)))) ||
    typeof item.version !== 'string' || !/^[1-9][0-9]*$/.test(item.version) ||
    item.images.some(path => imageParts(path, scope).authorId !== item.authorId)) {
    throw new FieldTaskCommentError('无法核对评论，请重新读取。');
  }
  return item as FieldTaskComment;
}

async function commentBearer(client: SupabaseClient, scope: FieldTaskCommentScope, signal?: AbortSignal) {
  try {
    return await mapRequestBearer(client, scope.userId, signal);
  } catch {
    signal?.throwIfAborted();
    throw new FieldTaskCommentError('登录状态已变化，请重新进入活动。', true, true);
  }
}

async function commentRpc(client: SupabaseClient, scope: FieldTaskCommentScope, procedure: string,
  parameters: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const bearer = await commentBearer(client, scope, signal);
  const request = client.rpc(procedure, {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_task_id: scope.taskId, ...parameters,
  }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await commentBearer(client, scope, signal);
  if (error?.code === '42501') throw new FieldTaskCommentError('当前账号无法访问这项任务的评论。', true, true);
  if (error?.code === '40001') throw new FieldTaskCommentError('这条评论已更新。请核对最新版本后再编辑。', true);
  if (error && ['22023', '22P02', '23505', '23514'].includes(error.code)) {
    throw new FieldTaskCommentError('请核对评论内容、图片和提及对象。', true);
  }
  if (error) throw new FieldTaskCommentError(procedure === 'write_field_task_comment' || procedure === 'write_field_booth_comment'
    ? '保存结果尚未确认，可重试同一条评论。' : '评论暂时无法同步，请检查网络后重试。');
  return data;
}

export async function loadFieldTaskComments(client: SupabaseClient, scope: FieldTaskCommentScope,
  before?: CommentCursor, signal?: AbortSignal) {
  const data = await commentRpc(client, scope, 'list_field_task_comments', {
    p_before: before?.createdAt ?? null, p_before_id: before?.id ?? null,
  }, signal);
  if (!Array.isArray(data)) throw new FieldTaskCommentError('评论暂时无法读取。');
  return data.map(value => commentFrom(value, scope));
}

export async function loadFieldBoothComments(client: SupabaseClient, scope: FieldTaskCommentScope,
  before?: CommentCursor, signal?: AbortSignal) {
  const data = await commentRpc(client, scope, 'list_field_booth_comments', {
    p_before: before?.createdAt ?? null, p_before_id: before?.id ?? null,
  }, signal);
  if (!Array.isArray(data)) throw new FieldTaskCommentError('摊位评论暂时无法读取。');
  return data.map(value => {
    if (!value || typeof value.taskId !== 'string' || !uuid.test(value.taskId)) throw new FieldTaskCommentError('无法核对摊位评论。');
    return commentFrom(value, { ...scope, taskId: value.taskId });
  });
}

export async function loadFieldTaskComment(client: SupabaseClient, scope: FieldTaskCommentScope,
  commentId: string, signal?: AbortSignal) {
  const data = await commentRpc(client, scope, 'get_field_task_comment', { p_comment_id: commentId }, signal);
  return data === null ? null : commentFrom(data, scope);
}

export async function loadFieldTaskCommentTargets(client: SupabaseClient, scope: FieldTaskCommentScope,
  signal?: AbortSignal): Promise<FieldTaskCommentTargets> {
  const data = await commentRpc(client, scope, 'list_field_task_comment_targets', {}, signal) as Partial<FieldTaskCommentTargets> | null;
  if (!data || !Array.isArray(data.members) || !Array.isArray(data.halls) ||
    data.members.some(item => !item || !uuid.test(item.userId) || typeof item.displayName !== 'string') ||
    data.halls.some(item => !item || !uuid.test(item.id) || typeof item.name !== 'string' || typeof item.venueName !== 'string')) {
    throw new FieldTaskCommentError('提及选项暂时无法读取。');
  }
  return { members: data.members, halls: data.halls };
}

async function hashImage(image: Blob) {
  if (!crypto.subtle) throw new FieldTaskCommentError('请使用 HTTPS 页面上传评论图片。', true);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await image.arrayBuffer()));
  return Array.from(hash, value => value.toString(16).padStart(2, '0')).join('');
}

export async function writeFieldTaskComment(client: SupabaseClient, scope: FieldTaskCommentScope,
  draft: FieldTaskCommentWrite, signal?: AbortSignal) {
  const { comment, operationId, files, keptImages, body, mentionAll } = draft;
  const users = [...new Set(draft.mentionUsers)].sort();
  const halls = [...new Set(draft.mentionHallIds)].sort();
  if (!uuid.test(operationId) || (comment && (!uuid.test(comment.id) || !/^[1-9][0-9]*$/.test(comment.version))) ||
    users.length > 40 || halls.length > 40 || users.some(id => !uuid.test(id)) || halls.some(id => !uuid.test(id)) ||
    keptImages.length + files.length > FIELD_TASK_COMMENT_MAX_IMAGES || body.trim().length > FIELD_TASK_COMMENT_MAX_LENGTH ||
    (!comment && keptImages.length > 0) || (!body.trim() && keptImages.length + files.length === 0)) {
    throw new FieldTaskCommentError('请填写评论或选择要添加的图片。', true);
  }
  try { files.forEach(checkFieldChatImage); } catch (error) {
    throw new FieldTaskCommentError(error instanceof Error ? error.message : '请选择有效的评论图片。', true);
  }
  const images = [...keptImages];
  for (const [index, file] of files.entries()) {
    const extension = Object.keys(contentTypes).find(key => contentTypes[key] === file.type);
    const hash = await hashImage(file);
    const path = `${scope.teamId}/${scope.eventId}/${scope.userId}/${scope.taskId}/${operationId}/${index + 1}-${hash}.${extension}`;
    const bearer = await commentBearer(client, scope, signal);
    const { error } = await client.storage.from(bucket).setHeader('Authorization', bearer)
      .upload(path, file, { upsert: false, contentType: file.type, cacheControl: '0' });
    signal?.throwIfAborted();
    const code = error && 'code' in error ? error.code : undefined;
    const duplicate = code === 'Duplicate' || code === 'ResourceAlreadyExists' || (error &&
      (error.status === 409 || error.statusCode === '409' ||
      ((error.status === 400 || error.statusCode === '400') && /^(?:asset|resource|the resource) already exists\.?$/i.test(error.message))));
    if (error && !duplicate) throw new FieldTaskCommentError('图片上传未确认，可重试同一条评论。');
    images.push(path);
  }
  const data = await commentRpc(client, scope, draft.boothScope ? 'write_field_booth_comment' : 'write_field_task_comment', {
    p_operation_id: operationId, p_expected_user: scope.userId, p_comment_id: comment?.id ?? null,
    p_expected_version: comment?.version ?? null, p_body: body, p_images: images, p_mention_users: users,
    p_mention_all: mentionAll, p_mention_hall_ids: halls,
  }, signal);
  const item = commentFrom(data, scope);
  if (item.id !== (comment?.id ?? operationId) || item.authorId !== scope.userId) {
    throw new FieldTaskCommentError('保存结果尚未确认，可重试同一条评论。');
  }
  commentSaves.dispatchEvent(new CustomEvent(commentEventKey(scope), { detail: item }));
  return item;
}

export async function downloadFieldTaskCommentImage(client: SupabaseClient, scope: FieldTaskCommentScope,
  path: string, signal?: AbortSignal, preload?: FieldPreloadBudget) {
  const { hash, contentType } = imageParts(path, scope);
  const bearer = await commentBearer(client, scope, signal);
  const blob = await readFieldAttachmentBytes({ client, ...scope }, bucket, path, async active => {
    const { data, error } = await client.storage.from(bucket).setHeader('Authorization', bearer)
      .download(path, {}, { signal: active, cache: 'no-store' });
    if (error || !data || !data.size || data.size > maxImageBytes || await hashImage(data) !== hash) {
      throw new FieldTaskCommentError('评论图片暂时无法读取。');
    }
    await commentBearer(client, scope, active);
    return data.slice(0, data.size, contentType);
  }, async bytes => bytes.size > 0 && bytes.size <= maxImageBytes && await hashImage(bytes) === hash, signal, preload);
  await commentBearer(client, scope, signal);
  return blob;
}
