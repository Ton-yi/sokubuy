import { normalizeBoothPrefix } from './booths.ts';
import type { BoothCell } from './types.ts';

const latinPrefixes = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'];
const hiraganaPrefixes = [...'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'];
const katakanaPrefixes = hiraganaPrefixes.map(letter => String.fromCodePoint(letter.codePointAt(0)! + 0x60));
export const mapPrefixOrder: readonly string[] = [...latinPrefixes, ...hiraganaPrefixes, ...katakanaPrefixes];
// Keep small and voiced kana distinct while placing the entire hiragana family before katakana.
const hiraganaCollation = [...'あぁいぃうぅゔえぇおぉかがゕきぎくぐけげゖこごさざしじすずせぜそぞただちぢっつづてでとどなにぬねのはばぱひびぴふぶぷへべぺほぼぽまみむめもやゃゆゅよょらりるれろわゎゐゑをん'];
const katakanaCollation = [...hiraganaCollation.map(letter => String.fromCodePoint(letter.codePointAt(0)! + 0x60)), ...'ヷヸヹヺー'];
const prefixCollation = [...latinPrefixes, ...hiraganaCollation, ...katakanaCollation];
const prefixRanks = new Map(prefixCollation.map((prefix, index) => [prefix, index]));

export function normalizeMapPrefix(prefix: string): string {
  return normalizeBoothPrefix(prefix);
}

function comparePrefixCharacter(a: string, b: string): number {
  const first = prefixRanks.get(a);
  const second = prefixRanks.get(b);
  if (first !== undefined) return second === undefined ? -1 : first - second;
  if (second !== undefined) return 1;
  const family = (letter: string) => {
    if (/[ㄱ-ㅣ]/u.test(letter)) return 0;
    if (/[가-힣]/u.test(letter)) return 1;
    return 2;
  };
  return family(a) - family(b) || a.codePointAt(0)! - b.codePointAt(0)!;
}

export function compareMapPrefixes(a: string, b: string): number {
  const first = [...normalizeMapPrefix(a)];
  const second = [...normalizeMapPrefix(b)];
  for (let index = 0; index < Math.min(first.length, second.length); index += 1) {
    const difference = comparePrefixCharacter(first[index], second[index]);
    if (difference) return difference;
  }
  return first.length - second.length;
}

export function compareMapBoothCells(a: BoothCell, b: BoothCell): number {
  return compareMapPrefixes(a.prefix, b.prefix) || a.number - b.number || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Move exactly one step in the generated prefix sequence, without skipping used values. */
export function stepMapPrefix(prefix: string, direction: 1 | -1): string | undefined {
  const normalized = normalizeMapPrefix(prefix);
  const index = mapPrefixOrder.indexOf(normalized);
  if (index >= 0) {
    return mapPrefixOrder[index + direction] ?? (direction === 1 ? latinPrefixes[0].repeat(2) : undefined);
  }
  const digits = [...normalized].map(letter => latinPrefixes.indexOf(letter));
  if (digits.length < 2 || digits.some(digit => digit < 0)) return undefined;
  if (direction === 1) return nextFreeMapPrefix([], normalized);

  const lastDigit = latinPrefixes.length - 1;
  for (let position = digits.length - 1; position >= 0; position -= 1) {
    if (digits[position] > 0) {
      digits[position] -= 1;
      return digits.map(digit => latinPrefixes[digit]).join('');
    }
    digits[position] = lastDigit;
  }
  return digits.length === 2 ? mapPrefixOrder.at(-1) : latinPrefixes[lastDigit].repeat(digits.length - 1);
}

/** The single-character sequence continues as AA, AB, AC, … when exhausted. */
export function nextFreeMapPrefix(usedPrefixes: Iterable<string>, after?: string): string {
  const used = new Set([...usedPrefixes].map(normalizeMapPrefix));
  const normalizedAfter = after === undefined ? undefined : normalizeMapPrefix(after);
  const afterIndex = normalizedAfter === undefined ? -1 : mapPrefixOrder.indexOf(normalizedAfter);
  const nextSingle = normalizedAfter !== undefined && [...normalizedAfter].length === 1
    ? mapPrefixOrder.findIndex(prefix => compareMapPrefixes(prefix, normalizedAfter) > 0) : -1;
  const start = normalizedAfter === undefined ? 0 : afterIndex >= 0 ? afterIndex + 1 : nextSingle >= 0 ? nextSingle : mapPrefixOrder.length;
  for (let index = start; index < mapPrefixOrder.length; index += 1) {
    if (!used.has(mapPrefixOrder[index])) return mapPrefixOrder[index];
  }
  const afterLatin = normalizedAfter !== undefined && [...normalizedAfter].every(letter => latinPrefixes.includes(letter)) && normalizedAfter.length > 1;
  function increment(digits: number[]): boolean {
    let position = digits.length - 1;
    while (position >= 0 && digits[position] === latinPrefixes.length - 1) {
      digits[position] = 0;
      position -= 1;
    }
    if (position < 0) return false;
    digits[position] += 1;
    return true;
  }
  for (let length = afterLatin ? normalizedAfter.length : 2; ; length += 1) {
    const digits = afterLatin && length === normalizedAfter.length
      ? [...normalizedAfter].map(letter => latinPrefixes.indexOf(letter)) : Array.from({ length }, () => 0);
    if (afterLatin && length === normalizedAfter.length && !increment(digits)) continue;
    while (true) {
      const prefix = digits.map(digit => latinPrefixes[digit]).join('');
      if (!used.has(prefix)) return prefix;
      if (!increment(digits)) break;
    }
  }
}

export function selectOrderedMapBoothRange(cells: readonly BoothCell[], anchorId: string, targetId: string): readonly string[] {
  const anchor = cells.find(cell => cell.id === anchorId);
  const target = cells.find(cell => cell.id === targetId);
  if (!target) return [];
  if (!anchor) return [target.id];
  const samePrefix = normalizeMapPrefix(anchor.prefix) === normalizeMapPrefix(target.prefix);
  const sameNumber = anchor.number === target.number;
  const [first, last] = compareMapBoothCells(anchor, target) <= 0 ? [anchor, target] : [target, anchor];
  return cells.filter(cell => {
    if (samePrefix) return normalizeMapPrefix(cell.prefix) === normalizeMapPrefix(anchor.prefix) && cell.number >= Math.min(anchor.number, target.number) && cell.number <= Math.max(anchor.number, target.number);
    if (sameNumber) return cell.number === anchor.number && compareMapPrefixes(cell.prefix, first.prefix) >= 0 && compareMapPrefixes(cell.prefix, last.prefix) <= 0;
    const prefixAfterStart = compareMapPrefixes(cell.prefix, first.prefix);
    const prefixBeforeEnd = compareMapPrefixes(cell.prefix, last.prefix);
    return prefixAfterStart >= 0 && prefixBeforeEnd <= 0 && (prefixAfterStart > 0 || cell.number >= first.number) && (prefixBeforeEnd < 0 || cell.number <= last.number);
  }).sort(compareMapBoothCells).map(cell => cell.id);
}

export function applyMapBoothRange(cells: readonly BoothCell[], currentIds: readonly string[], anchorId: string, targetId: string,
  operation: 'add' | 'remove'): readonly string[] {
  const range = new Set(selectOrderedMapBoothRange(cells, anchorId, targetId));
  const selected = new Set(currentIds);
  for (const id of range) {
    if (operation === 'add') selected.add(id);
    else selected.delete(id);
  }
  return cells.filter(cell => selected.has(cell.id)).sort(compareMapBoothCells).map(cell => cell.id);
}
