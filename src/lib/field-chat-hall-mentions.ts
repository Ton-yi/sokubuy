import { fieldChatProtectedRanges } from './field-chat-booths.ts';
import type { FieldChatMessage } from './field-chat.ts';
import type { FieldMarkTarget } from './field-marks.ts';

type MentionRange = { start: number; end: number; label: string };

const mentionSeparator = /[\s，。、！？；：．,.;:!?()（）【】「」『』《》“”‘’"'\[\]]/u;

function mentionStarts(body: string): number[] {
  if (!/[@＠]/u.test(body)) return [];
  const protectedRanges = fieldChatProtectedRanges(body);
  return Array.from(body.matchAll(/[@＠]/gu), match => match.index).filter(start =>
    (!start || mentionSeparator.test(body[start - 1])) && !/[@＠]/u.test(body[start + 1] ?? '')
    && !protectedRanges.some(([from, to]) => from <= start && start < to));
}

export function findFieldChatMentions(body: string, labels: readonly string[]): MentionRange[] {
  if (!labels.length) return [];
  const choices = [...new Set(labels)].filter(Boolean).sort((a, b) => b.length - a.length);
  const ranges: MentionRange[] = [];
  for (const start of mentionStarts(body)) {
    if (start < (ranges.at(-1)?.end ?? 0)) continue;
    const label = choices.find(value => {
      const end = start + 1 + value.length;
      return body.startsWith(value, start + 1) && (end === body.length || mentionSeparator.test(body[end]));
    });
    if (label) ranges.push({ start, end: start + 1 + label.length, label });
  }
  return ranges;
}

function originalBase(label: string) {
  return /^(.*)（[^（）]+）$/u.exec(label)?.[1] ?? label;
}

type HallReference = { label: string; target?: FieldMarkTarget };
export type FieldChatHallPiece = { kind: 'text'; text: string } | { kind: 'hall'; reference: HallReference };

export function fieldChatHallContent(
  message: Pick<FieldChatMessage, 'body' | 'marks' | 'mark' | 'mentionLabels' | 'hallMentionLabels'>,
  venueByHall: ReadonlyMap<string, string>,
): { pieces: FieldChatHallPiece[]; tags: string[]; leading: HallReference[] } {
  const marks = message.marks ?? (message.mark ? [message.mark] : []);
  const hallMarks = marks.filter(mark => mark.boothId === null);
  const names = (mark: FieldMarkTarget) => {
    const venue = venueByHall.get(mark.hallId);
    return venue ? [mark.hallName, `${mark.hallName}（${venue}）`] : [mark.hallName];
  };

  // The server appends hall labels after user/all/venue mentions. Keep the member
  // label even when it has exactly the same text as a hall in the same message.
  const tags = [...message.mentionLabels];
  const hallLabels = message.hallMentionLabels ?? hallMarks.flatMap(mark => {
    const label = message.mentionLabels.find(item => names(mark).includes(item));
    return label ? [label] : [];
  });
  if (!hallLabels.length && !hallMarks.length) {
    return { pieces: message.body ? [{ kind: 'text', text: message.body }] : [], tags, leading: [] };
  }
  const qualifiedNames = new Map<string, string[]>();
  if (message.body.includes('（')) {
    for (const start of mentionStarts(message.body)) {
      const match = /^([^@＠（）\r\n]+)（([^（）\r\n]+)）/u.exec(message.body.slice(start + 1));
      if (!match) continue;
      const name = match[1];
      const forms = qualifiedNames.get(name) ?? [];
      forms.push(`${name}（${match[2]}）`);
      qualifiedNames.set(name, forms);
    }
  }
  const refs: HallReference[] = [];
  const tokens = new Map<string, HallReference>();
  for (const label of hallLabels) {
    const index = tags.lastIndexOf(label);
    if (index >= 0) tags.splice(index, 1);
  }
  for (const label of new Set(hallLabels)) {
    let matching = hallMarks.filter(mark => names(mark).includes(label));
    const base = originalBase(label);
    if (!matching.length && label !== base && hallLabels.filter(item => originalBase(item) === base).length === 1) {
      // A venue can be renamed after sending. The mark preserves the hall name
      // at send time. Use it only when both sides have one unambiguous match.
      matching = hallMarks.filter(mark => mark.hallName === base);
    }
    const target = matching.length === 1 ? matching[0] : undefined;
    const ref = { label, target };
    refs.push(ref);
    // A same-named member uses the bare name. The composer qualifies the hall
    // with its venue; prefer that spelling when the message has both targets.
    const aliases = target ? (label === target.hallName ? names(target).slice(1) : []) : (qualifiedNames.get(label) ?? []);
    if (!tags.includes(label) || !findFieldChatMentions(message.body, aliases).length) tokens.set(label, ref);
    for (const alias of aliases) tokens.set(alias, ref);
  }
  const unmatchedMarks = hallMarks.filter(mark => !refs.some(ref => ref.target === mark));
  for (const target of unmatchedMarks) {
    // Two renamed venues may leave identically named hall marks with no exact
    // label-to-map pairing. Display the saved mentions without guessing a map.
    if (refs.some(ref => !ref.target && originalBase(ref.label) === target.hallName)) continue;
    const label = hallMarks.some(mark => mark.hallId !== target.hallId && mark.hallName === target.hallName)
        ? names(target).at(-1)! : target.hallName;
    const ref = { label, target };
    refs.push(ref);
    // Older explicit marks can have a manually typed @name and no hall notification.
    if (!tags.includes(label) && !tokens.has(label) && hallMarks.filter(mark => names(mark).includes(label)).length === 1) {
      tokens.set(label, ref);
    }
  }

  const pieces: FieldChatHallPiece[] = [];
  const shown = new Set<HallReference>();
  let cursor = 0;
  for (const range of findFieldChatMentions(message.body, [...tokens.keys()])) {
    if (cursor < range.start) pieces.push({ kind: 'text', text: message.body.slice(cursor, range.start) });
    const ref = tokens.get(range.label)!;
    pieces.push({ kind: 'hall', reference: ref });
    shown.add(ref);
    cursor = range.end;
  }
  if (cursor < message.body.length) pieces.push({ kind: 'text', text: message.body.slice(cursor) });
  return { pieces, tags, leading: refs.filter(ref => !shown.has(ref)) };
}
