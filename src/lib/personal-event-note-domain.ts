import { parseSafeMarkdown, sanitizeMarkdownUrl } from './safe-markdown.ts';
import { isAccountId } from './team-members.ts';

export const PERSONAL_NOTE_MAX_CHARS = 1000;
export const PERSONAL_NOTE_MAX_IMAGES = 9;

export type PersonalNoteValidationError = 'text_too_long' | 'too_many_images';

export interface PersonalNoteValidationResult {
  ok: boolean;
  charCount: number;
  remainingChars: number;
  imageCount: number;
  remainingImages: number;
  error?: PersonalNoteValidationError;
}

export type PersonalNoteAction =
  | { kind: 'direct_link'; href: string; hasContent: true }
  | { kind: 'modal'; hasContent: boolean };

export function countPersonalNoteChars(markdown: string): number {
  if (typeof markdown !== 'string') return 0;
  return [...markdown].length;
}

export function validatePersonalNote(input: {
  markdown: string;
  images: readonly unknown[];
}): PersonalNoteValidationResult {
  const charCount = countPersonalNoteChars(input.markdown);
  const imageCount = input.images.length;
  const remainingChars = PERSONAL_NOTE_MAX_CHARS - charCount;
  const remainingImages = Math.max(0, PERSONAL_NOTE_MAX_IMAGES - imageCount);

  if (charCount > PERSONAL_NOTE_MAX_CHARS) {
    return { ok: false, charCount, remainingChars, imageCount, remainingImages, error: 'text_too_long' };
  }
  if (imageCount > PERSONAL_NOTE_MAX_IMAGES) {
    return { ok: false, charCount, remainingChars, imageCount, remainingImages: 0, error: 'too_many_images' };
  }
  return { ok: true, charCount, remainingChars, imageCount, remainingImages };
}

export function addPersonalNoteImages<T>(
  current: readonly T[],
  incoming: readonly T[],
): {
  ok: boolean;
  items: T[];
  addedCount: number;
  rejectedCount: number;
  reason?: 'max_exceeded';
} {
  const capacity = Math.max(0, PERSONAL_NOTE_MAX_IMAGES - current.length);
  const accepted = incoming.slice(0, capacity);
  const rejectedCount = incoming.length - accepted.length;
  const items = [...current, ...accepted];
  if (rejectedCount > 0) {
    return { ok: false, items, addedCount: accepted.length, rejectedCount, reason: 'max_exceeded' };
  }
  return { ok: true, items, addedCount: accepted.length, rejectedCount: 0 };
}

export function removePersonalNoteImage<T extends { id: string }>(
  current: readonly T[],
  imageId: string,
): T[] {
  return current.filter(img => img.id !== imageId);
}

/**
 * Smart direct-link invariant:
 * - Only returns `direct_link` when there are 0 images AND the trimmed markdown is
 *   strictly a single bare http(s) URL validated by `sanitizeMarkdownUrl` with zero
 *   other text, trailing punctuation, or Markdown syntax.
 * - Any image, extra character, multiple URLs, Markdown formatting, or invalid/unsafe
 *   scheme (javascript:, data:, etc.) always resolves to `modal`.
 */
export function resolvePersonalNoteAction(
  note: { markdown: string; images: readonly unknown[] } | null | undefined,
): PersonalNoteAction {
  const imageCount = note?.images.length ?? 0;
  const trimmed = (note?.markdown ?? '').trim();
  const hasContent = trimmed.length > 0 || imageCount > 0;
  if (!hasContent || imageCount > 0) {
    return { kind: 'modal', hasContent };
  }
  const href = sanitizeMarkdownUrl(trimmed);
  if (!href || /\[[^\]]*\]\([^)]*\)/.test(trimmed)) {
    return { kind: 'modal', hasContent: true };
  }
  const blocks = parseSafeMarkdown(trimmed);
  if (
    blocks.length === 1 &&
    blocks[0].type === 'paragraph' &&
    blocks[0].children.length === 1 &&
    blocks[0].children[0].type === 'link' &&
    blocks[0].children[0].href === href &&
    blocks[0].children[0].children.length === 1 &&
    blocks[0].children[0].children[0].type === 'text' &&
    blocks[0].children[0].children[0].value === trimmed
  ) {
    return { kind: 'direct_link', href, hasContent: true };
  }
  return { kind: 'modal', hasContent: true };
}

export const PERSONAL_EVENT_NOTE_BUCKET = 'stallrun-personal-note-images';
export const PERSONAL_NOTE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export interface PersonalEventNote {
  teamId: string;
  eventId: string;
  markdown: string;
  images: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export type PersonalEventNoteDraftImage =
  | { kind: 'remote'; id: string; path: string }
  | { kind: 'local'; id: string; file: File; previewUrl: string };

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const imagePath = new RegExp(`^(${uuid})/(${uuid})/(${uuid})/${uuid}\\.(jpg|png|webp)$`, 'u');

export function isPersonalNoteImageForOwner(ownerId: string, path: unknown): path is string {
  return typeof path === 'string' && imagePath.exec(path)?.[1] === ownerId.toLowerCase();
}

export function isValidPersonalEventNoteImagePath(
  ownerId: string, teamId: string, eventId: string, path: unknown,
): path is string {
  if (typeof path !== 'string') return false;
  const parts = imagePath.exec(path);
  return !!parts && parts[1] === ownerId.toLowerCase() && parts[2] === teamId.toLowerCase() && parts[3] === eventId.toLowerCase();
}

export function buildPersonalEventNoteImagePath(
  ownerId: string, teamId: string, eventId: string, extension: 'jpg' | 'png' | 'webp' = 'webp',
): string {
  const path = `${ownerId.toLowerCase()}/${teamId.toLowerCase()}/${eventId.toLowerCase()}/${crypto.randomUUID()}.${extension}`;
  if (!isValidPersonalEventNoteImagePath(ownerId, teamId, eventId, path)) throw new Error('个人便签图片路径无效。');
  return path;
}

export function invalidNoteResponse(): never {
  throw new Error('云端返回的个人便签无法核对，请刷新后重试。');
}

export function noteRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidNoteResponse();
  return value as Record<string, unknown>;
}

export function parseNoteImagePaths(value: unknown, teamId: string, eventId: string, ownerId?: string): string[] {
  if (!Array.isArray(value) || value.length > PERSONAL_NOTE_MAX_IMAGES || new Set(value).size !== value.length) {
    return invalidNoteResponse();
  }
  const paths: string[] = [];
  for (const path of value) {
    if (typeof path !== 'string') return invalidNoteResponse();
    ownerId ??= path.split('/')[0];
    if (!isValidPersonalEventNoteImagePath(ownerId, teamId, eventId, path)) return invalidNoteResponse();
    paths.push(path);
  }
  return paths;
}

const isTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/u.test(value) && Number.isFinite(Date.parse(value));

export function parsePersonalEventNote(value: unknown, ownerId?: string): PersonalEventNote {
  const { teamId, eventId, markdown, images, revision, createdAt, updatedAt } = noteRecord(value);
  if (!isAccountId(teamId) || !isAccountId(eventId) || typeof markdown !== 'string' ||
    typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647 ||
    !isTimestamp(createdAt) || !isTimestamp(updatedAt)) return invalidNoteResponse();
  const paths = parseNoteImagePaths(images, teamId, eventId, ownerId);
  if (!validatePersonalNote({ markdown, images: paths }).ok || (!markdown.trim() && !paths.length)) return invalidNoteResponse();
  return { teamId: teamId.toLowerCase(), eventId: eventId.toLowerCase(), markdown, images: paths, revision, createdAt, updatedAt };
}
