import type {
  FolderIconValidationReason,
  UxLabFolder,
  UxLabFolderIcon,
  UxLabFolderIconKind,
  UxLabFolderTone,
} from './ux-lab-types.ts';

export const UX_LAB_FOLDER_TONES: readonly UxLabFolderTone[] = [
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

export const UX_LAB_FOLDER_ICON_KINDS: readonly UxLabFolderIconKind[] = [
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

export const FOLDER_LATIN_BADGE_MAX_CHARS = 3;
export const FOLDER_KANA_BADGE_MAX_CHARS = 1;
export const DEFAULT_FOLDER_ICON: UxLabFolderIcon = { kind: 'folder' };

const TONE_SET: ReadonlySet<string> = new Set(UX_LAB_FOLDER_TONES);
const ICON_KIND_SET: ReadonlySet<string> = new Set(UX_LAB_FOLDER_ICON_KINDS);

/** Strictly Hiragana (ぁ-ゖ) or Katakana (ァ-ヶ) letters. */
const KANA_CHAR_RE = /^[\u3041-\u3096\u30A1-\u30FA]$/;
const ASCII_ALNUM_RE = /^[A-Za-z0-9]+$/;

export function isValidFolderTone(value: string): value is UxLabFolderTone {
  return TONE_SET.has(value);
}

export function isValidFolderIconKind(value: string): value is UxLabFolderIconKind {
  return ICON_KIND_SET.has(value);
}

/**
 * Strips disallowed characters and truncates live input for custom folder badges:
 * - `latin`: ASCII letters/digits, max 3 chars
 * - `kana`: Hiragana / Katakana, max 1 char
 */
export function sanitizeFolderBadgeInput(kind: UxLabFolderIconKind, raw: string): string {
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

export type FolderIconValidationResult =
  | { ok: true; icon: UxLabFolderIcon }
  | { ok: false; reason: FolderIconValidationReason };

export function validateFolderIcon(icon: UxLabFolderIcon | undefined): FolderIconValidationResult {
  if (!icon) return { ok: true, icon: DEFAULT_FOLDER_ICON };
  if (!isValidFolderIconKind(icon.kind)) {
    return { ok: false, reason: 'invalid_icon' };
  }
  if (icon.kind === 'latin') {
    const text = (icon.badgeText ?? '').trim();
    if (!text) return { ok: false, reason: 'badge_empty' };
    if (!ASCII_ALNUM_RE.test(text)) return { ok: false, reason: 'latin_invalid_char' };
    if (text.length > FOLDER_LATIN_BADGE_MAX_CHARS) return { ok: false, reason: 'latin_too_long' };
    return { ok: true, icon: { kind: 'latin', badgeText: text } };
  }
  if (icon.kind === 'kana') {
    const text = (icon.badgeText ?? '').normalize('NFC').trim();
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

export function resolveFolderIcon(folder: Pick<UxLabFolder, 'icon'> | null | undefined): UxLabFolderIcon {
  const checked = validateFolderIcon(folder?.icon);
  return checked.ok ? checked.icon : DEFAULT_FOLDER_ICON;
}
