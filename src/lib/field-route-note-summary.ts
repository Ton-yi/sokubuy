import type { CloudDemandTask, FieldDemandImage } from './cloud-demand.ts';
import { fieldOrderNotes } from './field-order-notes.ts';

export type FieldRouteNoteEntry = {
  id: string;
  /** Compact tag used in the single-line summary (`摊` for booth note, customer name otherwise). */
  shortLabel: string;
  /** Full group label (`摊位` for booth note, customer name otherwise). */
  label: string;
  text: string;
  images: FieldDemandImage[];
};

export type FieldRouteNoteSummary = {
  /** Single-line plain text preview assembled from all note groups. */
  previewText: string;
  /** Total count of attached note images across all note groups. */
  totalImages: number;
  /** Ordered note entries (shared booth note first when present, followed by customer order notes). */
  entries: FieldRouteNoteEntry[];
};

function collapseInlineText(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

function formatEntryPreview(entry: Pick<FieldRouteNoteEntry, 'shortLabel' | 'text' | 'images'>): string {
  const inline = collapseInlineText(entry.text);
  if (inline) return `[${entry.shortLabel}] ${inline}`;
  if (entry.images.length > 0) return `[${entry.shortLabel}] 附图 ${entry.images.length} 张`;
  return `[${entry.shortLabel}]`;
}

/**
 * Formats note entries into a single-line plain-text summary.
 * When `maxChars` is provided and positive, trims with an ellipsis (`…`) if exceeded.
 */
export function formatFieldRouteNotePreview(
  entries: readonly Pick<FieldRouteNoteEntry, 'shortLabel' | 'text' | 'images'>[],
  maxChars?: number,
): string {
  const full = entries.map(formatEntryPreview).join(' · ');
  if (typeof maxChars !== 'number' || !Number.isFinite(maxChars) || maxChars <= 0) return full;
  const chars = Array.from(full);
  if (chars.length <= maxChars) return full;
  return `${chars.slice(0, maxChars).join('').trimEnd()}…`;
}

/**
 * Builds the compact route note summary for a booth's task rows.
 * Returns `null` when the booth has no notes and no note images (guarantees 0px height).
 */
export function buildFieldRouteNoteSummary(rows: readonly CloudDemandTask[]): FieldRouteNoteSummary | null {
  const groups = fieldOrderNotes(rows);
  if (groups.length === 0) return null;

  // Keep shared booth note first so booth-level instructions always lead the single-line bar.
  const ordered = groups.slice().sort((a, b) => {
    if (a.id === 'shared' && b.id !== 'shared') return -1;
    if (b.id === 'shared' && a.id !== 'shared') return 1;
    return 0;
  });

  const entries: FieldRouteNoteEntry[] = ordered.map(group => {
    const isShared = group.id === 'shared';
    const trimmedLabel = group.label.trim();
    const label = trimmedLabel || (isShared ? '摊位' : '订单');
    const shortLabel = isShared ? '摊' : (trimmedLabel || '订单');
    return {
      id: group.id,
      shortLabel,
      label,
      text: group.text,
      images: group.images,
    };
  });

  const totalImages = entries.reduce((sum, entry) => sum + entry.images.length, 0);
  const previewText = formatFieldRouteNotePreview(entries);

  return {
    previewText,
    totalImages,
    entries,
  };
}
