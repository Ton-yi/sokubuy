import { sanitizeMarkdownUrl } from './safe-markdown.ts';
import { validatePersonalNote, type PersonalNoteValidationError } from './personal-event-notes.ts';
import type { UxLabEvent, UxLabPersonalNote, UxLabPersonalNoteImage } from './ux-lab-types.ts';

/** Returns a safe normalized http(s) URL for an event's official link, or null if absent/invalid. */
export function resolveEventOfficialUrl(event: Pick<UxLabEvent, 'officialUrl'> | null | undefined): string | null {
  if (!event?.officialUrl) return null;
  return sanitizeMarkdownUrl(event.officialUrl);
}

export {
  PERSONAL_NOTE_MAX_CHARS,
  PERSONAL_NOTE_MAX_IMAGES,
  addPersonalNoteImages,
  countPersonalNoteChars,
  removePersonalNoteImage,
  resolvePersonalNoteAction,
  validatePersonalNote,
  type PersonalNoteAction,
  type PersonalNoteValidationError,
  type PersonalNoteValidationResult,
} from './personal-event-notes.ts';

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
