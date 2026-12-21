export type ActivityFolderScope = 'team' | 'personal';

export type ActivityFolderTone =
  | 'pine'
  | 'sky'
  | 'terracotta'
  | 'indigo'
  | 'sakura'
  | 'amber'
  | 'jade'
  | 'violet'
  | 'slate';

export type ActivityFolderIconKind =
  | 'music'
  | 'artbook'
  | 'circle'
  | 'square'
  | 'triangle'
  | 'folder'
  | 'torii'
  | 'latin'
  | 'kana';

export interface ActivityFolderIcon {
  kind: ActivityFolderIconKind;
  /** Required when kind is 'latin' (1-3 ASCII alnum) or 'kana' (1 NFC Hiragana/Katakana); omitted otherwise. */
  badgeText?: string;
}

export const ACTIVITY_FOLDER_TONES: readonly ActivityFolderTone[] = [
  'pine',
  'sky',
  'terracotta',
  'indigo',
  'sakura',
  'amber',
  'jade',
  'violet',
  'slate',
];

export const ACTIVITY_FOLDER_ICON_KINDS: readonly ActivityFolderIconKind[] = [
  'music',
  'artbook',
  'circle',
  'square',
  'triangle',
  'folder',
  'torii',
  'latin',
  'kana',
];

export const ACTIVITY_FOLDER_NAME_MAX_CHARS = 40;
export const ACTIVITY_FOLDER_MAX_DEPTH = 6;
export const ACTIVITY_FOLDER_MAX_COUNT = 100;
export const ACTIVITY_FOLDER_MAX_PER_EVENT = 5;
export const ACTIVITY_FOLDER_BATCH_MAX_EVENTS = 500;
export const FOLDER_LATIN_BADGE_MAX_CHARS = 3;
export const FOLDER_KANA_BADGE_MAX_CHARS = 1;
export const DEFAULT_FOLDER_TONE: ActivityFolderTone = 'pine';
export const DEFAULT_FOLDER_ICON: ActivityFolderIcon = { kind: 'folder' };

const TONE_SET: ReadonlySet<string> = new Set(ACTIVITY_FOLDER_TONES);
const ICON_KIND_SET: ReadonlySet<string> = new Set(ACTIVITY_FOLDER_ICON_KINDS);

/** Mirrors Postgres `btrim(..., v_trim)` Unicode whitespace set. */
const FOLDER_EDGE_WHITESPACE_RE = /^[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/g;
const FOLDER_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/;

/** Strictly Hiragana (ぁ-ゖ, U+3041..U+3096) or Katakana (ァ-ヺ, U+30A1..U+30FA). */
const KANA_CHAR_RE = /^[\u3041-\u3096\u30A1-\u30FA]$/;
const ASCII_ALNUM_RE = /^[A-Za-z0-9]+$/;

export type FolderIconValidationReason =
  | 'invalid_icon'
  | 'badge_empty'
  | 'latin_invalid_char'
  | 'latin_too_long'
  | 'kana_invalid_char'
  | 'kana_too_long';

export type FolderIconValidationResult =
  | { ok: true; icon: ActivityFolderIcon }
  | { ok: false; reason: FolderIconValidationReason };

export type FolderNameValidationReason = 'empty_name' | 'too_long' | 'invalid_char';

export type FolderNameValidationResult =
  | { ok: true; name: string }
  | { ok: false; reason: FolderNameValidationReason };

export function isValidFolderTone(value: unknown): value is ActivityFolderTone {
  return typeof value === 'string' && TONE_SET.has(value);
}

export function isValidFolderIconKind(value: unknown): value is ActivityFolderIconKind {
  return typeof value === 'string' && ICON_KIND_SET.has(value);
}

export function normalizeFolderName(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(FOLDER_EDGE_WHITESPACE_RE, '');
}

/**
 * Validates and trims a folder name in strict parity with Postgres `private.activity_folder_name_valid(text)`.
 * Uses code-point length (`[...trimmed].length`) to match PostgreSQL `char_length()`.
 */
export function validateFolderName(raw: string): FolderNameValidationResult {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty_name' };
  const trimmed = normalizeFolderName(raw);
  const codePointLength = [...trimmed].length;
  if (codePointLength === 0) return { ok: false, reason: 'empty_name' };
  if (FOLDER_CONTROL_CHAR_RE.test(trimmed)) return { ok: false, reason: 'invalid_char' };
  if (codePointLength > ACTIVITY_FOLDER_NAME_MAX_CHARS) return { ok: false, reason: 'too_long' };
  return { ok: true, name: trimmed };
}

/**
 * Strips disallowed characters and truncates live input for custom folder badges:
 * - `latin`: ASCII letters/digits, max 3 chars
 * - `kana`: Hiragana / Katakana (NFC), max 1 char
 */
export function sanitizeFolderBadgeInput(kind: ActivityFolderIconKind, raw: string): string {
  if (typeof raw !== 'string') return '';
  if (kind === 'latin') {
    return raw.replace(/[^A-Za-z0-9]/g, '').slice(0, FOLDER_LATIN_BADGE_MAX_CHARS);
  }
  if (kind === 'kana') {
    const kanaChars = [...raw.normalize('NFC')].filter(ch => KANA_CHAR_RE.test(ch));
    return kanaChars.slice(0, FOLDER_KANA_BADGE_MAX_CHARS).join('');
  }
  return '';
}

export function validateFolderIcon(icon: ActivityFolderIcon | undefined): FolderIconValidationResult {
  if (!icon) return { ok: true, icon: DEFAULT_FOLDER_ICON };
  if (!isValidFolderIconKind(icon.kind)) {
    return { ok: false, reason: 'invalid_icon' };
  }
  if (icon.kind === 'latin') {
    const text = normalizeFolderName(icon.badgeText ?? '');
    if (!text) return { ok: false, reason: 'badge_empty' };
    if (!ASCII_ALNUM_RE.test(text)) return { ok: false, reason: 'latin_invalid_char' };
    if (text.length > FOLDER_LATIN_BADGE_MAX_CHARS) return { ok: false, reason: 'latin_too_long' };
    return { ok: true, icon: { kind: 'latin', badgeText: text } };
  }
  if (icon.kind === 'kana') {
    const text = normalizeFolderName((icon.badgeText ?? '').normalize('NFC'));
    const chars = [...text];
    if (chars.length === 0) return { ok: false, reason: 'badge_empty' };
    if (chars.length > FOLDER_KANA_BADGE_MAX_CHARS) {
      if (!chars.every(ch => KANA_CHAR_RE.test(ch))) return { ok: false, reason: 'kana_invalid_char' };
      return { ok: false, reason: 'kana_too_long' };
    }
    if (!KANA_CHAR_RE.test(chars[0])) return { ok: false, reason: 'kana_invalid_char' };
    return { ok: true, icon: { kind: 'kana', badgeText: chars[0] } };
  }
  return { ok: true, icon: { kind: icon.kind } };
}

/**
 * Strict wire-format validator for server-returned folder icon JSON objects.
 * Mirrors Postgres `private.activity_folder_icon_valid(text, text)` without forgiving extra keys or unnormalized input.
 */
export function isStrictStoredFolderIcon(value: unknown): value is ActivityFolderIcon {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (!isValidFolderIconKind(obj.kind)) return false;
  if (obj.kind === 'latin') {
    if (keys.length !== 2 || !Object.hasOwn(obj, 'badgeText') || typeof obj.badgeText !== 'string') return false;
    return ASCII_ALNUM_RE.test(obj.badgeText) && obj.badgeText.length >= 1 && obj.badgeText.length <= FOLDER_LATIN_BADGE_MAX_CHARS;
  }
  if (obj.kind === 'kana') {
    if (keys.length !== 2 || !Object.hasOwn(obj, 'badgeText') || typeof obj.badgeText !== 'string') return false;
    if (obj.badgeText !== obj.badgeText.normalize('NFC')) return false;
    const chars = [...obj.badgeText];
    return chars.length === FOLDER_KANA_BADGE_MAX_CHARS && KANA_CHAR_RE.test(chars[0]);
  }
  return keys.length === 1;
}

export function resolveFolderIcon(folder: { icon?: ActivityFolderIcon } | null | undefined): ActivityFolderIcon {
  const checked = validateFolderIcon(folder?.icon);
  return checked.ok ? checked.icon : DEFAULT_FOLDER_ICON;
}
