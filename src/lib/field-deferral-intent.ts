import { fieldTokyoDateTime } from './field-deferrals.ts';

export type FieldDeferralTileIntent = 'add' | 'remove' | 'update' | 'move';

export const DEFERRAL_ACCIDENTAL_TAP_GUARD_MS = 600;

export function isDeferralTimeChanged(existingDueAt: string | null | undefined, candidateDueMs: number): boolean {
  if (!existingDueAt) return false;
  const prev = fieldTokyoDateTime(existingDueAt);
  if (!Number.isFinite(candidateDueMs)) return Boolean(prev.day);
  const next = fieldTokyoDateTime(candidateDueMs);
  return prev.day !== next.day || prev.time !== next.time;
}

export function isDeferralNoteChanged(existingNote: string | null | undefined, draftNote: string | undefined, showNote: boolean): boolean {
  if (!showNote || draftNote === undefined) return false;
  return draftNote !== (existingNote ?? '');
}

export function resolveDeferralTileIntent(input: {
  hasExisting: boolean;
  isCurrent: boolean;
  timeChanged: boolean;
  noteChanged?: boolean;
  canTapRemove: boolean;
}): FieldDeferralTileIntent {
  if (!input.hasExisting) return 'add';
  if (!input.isCurrent) return 'move';
  if (input.timeChanged || input.noteChanged) return 'update';
  return input.canTapRemove ? 'remove' : 'update';
}

export function isDeferralTapGuarded(nowMs: number, guardUntilMs: number): boolean {
  return nowMs < guardUntilMs;
}
