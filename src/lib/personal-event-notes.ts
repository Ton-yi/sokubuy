import type { SupabaseClient } from '@supabase/supabase-js';
import { isConflictCode } from './conflict-code.ts';
import { FieldMediaCache, isExplicitMediaAuthDenial } from './field-media-cache.ts';
import { mediaUrlExpiresAt, signManagedMediaPaths, uploadManagedMediaBatch, type MediaUpload } from './media-storage.ts';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import {
  PERSONAL_EVENT_NOTE_BUCKET, PERSONAL_NOTE_IMAGE_MAX_BYTES, buildPersonalEventNoteImagePath,
  invalidNoteResponse, isPersonalNoteImageForOwner, isValidPersonalEventNoteImagePath, noteRecord,
  parseNoteImagePaths, parsePersonalEventNote, validatePersonalNote,
  type PersonalEventNote, type PersonalEventNoteDraftImage,
} from './personal-event-note-domain.ts';
import { isAccountId } from './team-members.ts';
import { mapWithConcurrency, UPLOAD_IMAGE_CONCURRENCY } from './upload-concurrency.ts';
import { prepareUploadImage } from './upload-image.ts';

export {
  PERSONAL_EVENT_NOTE_BUCKET, PERSONAL_NOTE_IMAGE_MAX_BYTES, PERSONAL_NOTE_MAX_CHARS, PERSONAL_NOTE_MAX_IMAGES,
  addPersonalNoteImages, buildPersonalEventNoteImagePath, countPersonalNoteChars, isValidPersonalEventNoteImagePath,
  parsePersonalEventNote, removePersonalNoteImage, resolvePersonalNoteAction, validatePersonalNote,
  type PersonalEventNote, type PersonalEventNoteDraftImage, type PersonalNoteAction,
  type PersonalNoteValidationError, type PersonalNoteValidationResult,
} from './personal-event-note-domain.ts';

interface NoteTarget {
  teamId: string;
  eventId: string;
  expectedRevision?: number | null;
}

export interface SavePersonalEventNoteInput extends NoteTarget {
  markdown: string;
  images: readonly PersonalEventNoteDraftImage[];
}

export interface SavePersonalEventNoteResult {
  note: PersonalEventNote | null;
  deleted: boolean;
  discardedImagePaths: string[];
}

interface NoteMediaOptions {
  prepareImage?: (file: File, signal: AbortSignal) => Promise<File>;
  uploadBatch?: typeof uploadManagedMediaBatch;
}

function canonicalId(value: string): string {
  if (!isAccountId(value)) throw new Error('个人便签的账号、团队或活动标识无效。');
  return value.toLowerCase();
}

function targetArgs(input: NoteTarget, minRevision: number) {
  const revision = input.expectedRevision ?? null;
  if (revision !== null && (!Number.isSafeInteger(revision) || revision < minRevision || revision > 2147483647)) {
    throw new Error('个人便签版本无效，请刷新后重试。');
  }
  return { p_team_id: canonicalId(input.teamId), p_event_id: canonicalId(input.eventId), p_expected_revision: revision };
}

// Only keep short-lived URLs in memory. A new account on this client replaces the old cache.
const caches = new WeakMap<SupabaseClient, { ownerId: string; urls: FieldMediaCache<string> }>();

function currentCache(client: SupabaseClient, ownerId: string) {
  const cache = caches.get(client);
  return cache?.ownerId === ownerId.toLowerCase() ? cache.urls : undefined;
}

export function clearPersonalEventNoteImageCache(client: SupabaseClient, ownerId?: string) {
  const cache = caches.get(client);
  if (!cache || (ownerId !== undefined && cache.ownerId !== ownerId.toLowerCase())) return;
  cache.urls.clear();
  caches.delete(client);
}

export function forgetPersonalEventNoteImageUrls(client: SupabaseClient, ownerId: string, paths: readonly string[]) {
  currentCache(client, ownerId)?.forget(paths);
}

export function peekSignedPersonalEventNoteImageUrl(client: SupabaseClient, ownerId: string, path: string) {
  if (!isPersonalNoteImageForOwner(ownerId, path)) return undefined;
  return currentCache(client, ownerId)?.peek(path);
}

async function noteBearer(client: SupabaseClient, ownerId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { data: { session }, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  if (error || session?.user.id !== ownerId || session.user.is_anonymous ||
    typeof session.access_token !== 'string' || !session.access_token.trim()) {
    clearPersonalEventNoteImageCache(client, ownerId);
    throw new MemberRpcFailure('登录账号已变化，请重新登录后核对个人便签。', 'SESSION_CHANGED', 401);
  }
  const previous = caches.get(client);
  if (previous && previous.ownerId !== ownerId) clearPersonalEventNoteImageCache(client);
  return `Bearer ${session.access_token}`;
}

export async function signPersonalEventNoteImagePaths(
  client: SupabaseClient, userId: string, paths: readonly string[], signal?: AbortSignal,
): Promise<Map<string, string>> {
  signal?.throwIfAborted();
  const ownerId = canonicalId(userId);
  const valid = paths.filter(path => isPersonalNoteImageForOwner(ownerId, path));
  if (!valid.length) return new Map();
  const bearer = await noteBearer(client, ownerId, signal);
  let cache = currentCache(client, ownerId);
  if (!cache) {
    cache = new FieldMediaCache<string>(240_000, 256, mediaUrlExpiresAt);
    caches.set(client, { ownerId, urls: cache });
  }
  try {
    // Concurrent callers share the request. An individual sheet can close while another still needs it.
    const signed = await cache.read(valid, async (missing, active) => {
      const urls = await signManagedMediaPaths(client, PERSONAL_EVENT_NOTE_BUCKET, missing, 300, active, bearer);
      await noteBearer(client, ownerId, active);
      return urls;
    });
    await noteBearer(client, ownerId, signal);
    // Forget/clear during a pending request must also invalidate its return value.
    for (const [path, url] of signed) if (cache.peek(path) !== url) signed.delete(path);
    return signed;
  } catch (error) {
    if (isExplicitMediaAuthDenial(error)) clearPersonalEventNoteImageCache(client, ownerId);
    throw error;
  }
}

async function noteRpc(
  client: SupabaseClient, ownerId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal,
) {
  const result = await rpcAsMember(client, ownerId, name, args, signal);
  if (result.error) {
    const { code } = result.error;
    const message = isConflictCode(code) ? '个人便签已在其他地方更改，请刷新后再操作。'
      : code === '42501' ? '当前账号无法访问该活动的个人便签。'
      : code === '22023' ? '请核对个人便签内容和图片后重试。' : '个人便签操作未确认，请刷新后核对。';
    const failure = new MemberRpcFailure(message, code, result.status);
    if (isExplicitMediaAuthDenial(failure)) clearPersonalEventNoteImageCache(client, ownerId);
    throw failure;
  }
  await noteBearer(client, ownerId, signal);
  return noteRecord(result.data);
}

export async function loadMyPersonalEventNotes(
  client: SupabaseClient, userId: string, eventIds: readonly string[] | null = null, signal?: AbortSignal,
): Promise<Record<string, PersonalEventNote>> {
  const ownerId = canonicalId(userId);
  const requested = eventIds === null ? null : new Set(eventIds.map(canonicalId));
  const { notes } = await noteRpc(client, ownerId, 'list_my_personal_event_notes', {
    p_event_ids: requested ? [...requested] : null,
  }, signal);
  if (!Array.isArray(notes)) return invalidNoteResponse();
  const result: Record<string, PersonalEventNote> = {};
  for (const row of notes) {
    const note = parsePersonalEventNote(row, ownerId);
    if ((requested && !requested.has(note.eventId)) || result[note.eventId]) return invalidNoteResponse();
    result[note.eventId] = note;
  }
  return result;
}

function parseRemoval(
  client: SupabaseClient, ownerId: string, teamId: string, eventId: string, data: Record<string, unknown>,
) {
  if (typeof data.deleted !== 'boolean') return invalidNoteResponse();
  const discardedImagePaths = parseNoteImagePaths(data.discardedImagePaths, teamId, eventId, ownerId);
  forgetPersonalEventNoteImageUrls(client, ownerId, discardedImagePaths);
  return { deleted: data.deleted, discardedImagePaths };
}

export async function deletePersonalEventNote(
  client: SupabaseClient, userId: string, input: NoteTarget, signal?: AbortSignal,
) {
  const ownerId = canonicalId(userId);
  const args = targetArgs(input, 1);
  const data = await noteRpc(client, ownerId, 'delete_personal_event_note', args, signal);
  const { teamId, eventId } = data;
  if (teamId !== args.p_team_id || eventId !== args.p_event_id) return invalidNoteResponse();
  return { teamId, eventId, ...parseRemoval(client, ownerId, teamId, eventId, data) };
}

function prepareImage(file: File, signal: AbortSignal) {
  return prepareUploadImage(file, { profile: 'product', maxBytes: PERSONAL_NOTE_IMAGE_MAX_BYTES, allowHeic: false }, signal);
}

async function prepareDraft(
  ownerId: string, teamId: string, eventId: string, images: readonly PersonalEventNoteDraftImage[],
  prepare: NonNullable<NoteMediaOptions['prepareImage']>, signal: AbortSignal,
) {
  const seen = new Set<string>();
  for (const image of images) {
    if (image.kind !== 'remote') continue;
    if (!isValidPersonalEventNoteImagePath(ownerId, teamId, eventId, image.path) || seen.has(image.path)) {
      throw new Error('个人便签中有无效或重复的图片。');
    }
    seen.add(image.path);
  }
  const items = await mapWithConcurrency(images, UPLOAD_IMAGE_CONCURRENCY, async image => {
    if (image.kind === 'remote') return { path: image.path };
    const file = await prepare(image.file, signal);
    const ext = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : null;
    if (!ext || file.size < 1 || file.size > PERSONAL_NOTE_IMAGE_MAX_BYTES) {
      throw new Error('个人便签图片须为 5 MB 以内的 JPG、PNG 或 WebP。');
    }
    return { path: buildPersonalEventNoteImagePath(ownerId, teamId, eventId, ext), file };
  }, signal);
  return { paths: items.map(item => item.path), uploads: items.filter((item): item is MediaUpload => !!item.file) };
}

async function discardUnattached(
  client: SupabaseClient, ownerId: string, teamId: string, eventId: string, paths: string[],
) {
  if (!paths.length) return;
  // Cleanup outlives a cancelled upload. The RPC rechecks saved references under the writer lock.
  await rpcAsMember(client, ownerId, 'discard_unattached_personal_note_images', {
    p_team_id: teamId, p_event_id: eventId, p_paths: paths,
  }, AbortSignal.timeout(5_000)).catch(() => {});
}

export async function savePersonalEventNote(
  client: SupabaseClient, userId: string, input: SavePersonalEventNoteInput,
  signal: AbortSignal = new AbortController().signal, options: NoteMediaOptions = {},
): Promise<SavePersonalEventNoteResult> {
  signal.throwIfAborted();
  const ownerId = canonicalId(userId);
  const args = targetArgs(input, 0);
  const { p_team_id: teamId, p_event_id: eventId } = args;
  const validation = validatePersonalNote(input);
  if (!validation.ok) {
    throw new Error(validation.error === 'text_too_long' ? '每条个人便签最多 1000 字。' : '每条个人便签最多 9 张图片。');
  }
  const markdown = input.markdown.trim() ? input.markdown : '';
  const { paths, uploads } = await prepareDraft(ownerId, teamId, eventId, input.images, options.prepareImage ?? prepareImage, signal);
  const uploaded = new Set<string>();
  try {
    if (uploads.length) {
      const bearer = await noteBearer(client, ownerId, signal);
      const upload = options.uploadBatch ?? uploadManagedMediaBatch;
      await upload(client, PERSONAL_EVENT_NOTE_BUCKET, uploads, signal, bearer, path => uploaded.add(path));
      signal.throwIfAborted();
      if (uploads.some(item => !uploaded.has(item.path))) throw new Error('个人便签图片上传未确认。');
    }
    const data = await noteRpc(client, ownerId, 'upsert_personal_event_note', {
      ...args, p_markdown: markdown, p_images: paths,
    }, signal);
    const note = data.note === null ? null : parsePersonalEventNote(data.note, ownerId);
    if (note === null) {
      if (markdown || paths.length) return invalidNoteResponse();
    } else if (data.deleted || note.teamId !== teamId || note.eventId !== eventId || note.markdown !== markdown ||
      note.images.length !== paths.length || note.images.some((path, index) => path !== paths[index])) {
      return invalidNoteResponse();
    }
    return { note, ...parseRemoval(client, ownerId, teamId, eventId, data) };
  } catch (cause) {
    if (uploaded.size > 0) {
      await discardUnattached(client, ownerId, teamId, eventId, [...uploaded]);
    }
    throw cause;
  }
}
