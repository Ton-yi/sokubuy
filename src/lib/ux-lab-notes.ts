import { parseSafeMarkdown, sanitizeMarkdownUrl } from './safe-markdown.ts';
import type { UxLabEvent, UxLabPersonalNote, UxLabPersonalNoteImage } from './ux-lab-types.ts';

/** Returns a safe normalized http(s) URL for an event's official link, or null if absent/invalid. */
export function resolveEventOfficialUrl(event: Pick<UxLabEvent, 'officialUrl'> | null | undefined): string | null {
  if (!event?.officialUrl) return null;
  return sanitizeMarkdownUrl(event.officialUrl);
}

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
  images: readonly UxLabPersonalNoteImage[];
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

export function addPersonalNoteImages(
  current: readonly UxLabPersonalNoteImage[],
  incoming: readonly UxLabPersonalNoteImage[],
): {
  ok: boolean;
  items: UxLabPersonalNoteImage[];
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

export function removePersonalNoteImage(
  current: readonly UxLabPersonalNoteImage[],
  imageId: string,
): UxLabPersonalNoteImage[] {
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
  note: Pick<UxLabPersonalNote, 'markdown' | 'images'> | null | undefined,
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

export function upsertPersonalNote(
  notesByEventId: Readonly<Record<string, UxLabPersonalNote>>,
  eventId: string,
  input: { markdown: string; images: readonly UxLabPersonalNoteImage[] },
):
  | { ok: true; notes: Record<string, UxLabPersonalNote>; note: UxLabPersonalNote | null }
  | { ok: false; error: PersonalNoteValidationError; notes: Record<string, UxLabPersonalNote> } {
  const validation = validatePersonalNote(input);
  if (!validation.ok && validation.error) {
    return { ok: false, error: validation.error, notes: { ...notesByEventId } };
  }
  const trimmed = input.markdown.trim();
  const next = { ...notesByEventId };
  if (!trimmed && input.images.length === 0) {
    delete next[eventId];
    return { ok: true, notes: next, note: null };
  }
  const saved: UxLabPersonalNote = {
    eventId,
    markdown: input.markdown,
    images: [...input.images],
    updatedAt: new Date().toISOString(),
  };
  next[eventId] = saved;
  return { ok: true, notes: next, note: saved };
}
