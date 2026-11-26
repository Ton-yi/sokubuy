import { BOOTH_PREFIX_CHAR_CLASS, normalizeBoothCodeInput } from '../domain/booths.ts';
import type { NumberingRule } from '../domain/types.ts';
import type { TaskEntryBooth } from './task-entry.ts';

const noBooths: readonly TaskEntryBooth[] = [];
const prefixAndNumber = `^([${BOOTH_PREFIX_CHAR_CLASS}]+)-?([0-9]+)`;
const singleCode = new RegExp(prefixAndNumber + '([a-z]?)$', 'u');
const suffixPair = new RegExp(prefixAndNumber + 'ab$', 'u');
const incrementPairs = [
  String.raw`[+.·・/-]\1-?([0-9]+)$`,
  String.raw`[+.·・/-]([0-9]+)$`,
  String.raw`\1-?([0-9]+)$`,
].map(ending => new RegExp(prefixAndNumber + ending, 'u'));

export function splitTaskEntryBoothInput(value: string) {
  const input = value.trimStart();
  let codeEnd = input.length;
  const boundaries = [...input.matchAll(/[ \u3000]/gu)].map(match => match.index);
  for (const end of [...boundaries, input.length]) {
    const normalized = normalizeBoothCodeInput(input.slice(0, end));
    if (suffixPair.test(normalized) || incrementPairs.some(pattern => pattern.test(normalized))) {
      codeEnd = end;
      break;
    }
    if (singleCode.test(normalized) && codeEnd === input.length) {
      codeEnd = end;
      // Allow spaces around an explicit joining separator. Otherwise the first
      // complete single booth owns the remaining text as its circle name.
      if (!/^[+.·・/-]/u.test(normalizeBoothCodeInput(input.slice(end)))) break;
    }
  }
  const suffix = input.slice(codeEnd);
  const name = suffix.slice(1);
  return { code: input.slice(0, codeEnd), suffix, boothName: name.trim() ? name : undefined };
}

type JoinedMatch = { left: TaskEntryBooth; right: TaskEntryBooth; code: string };
type BoothCandidates = {
  match?: TaskEntryBooth;
  joined?: JoinedMatch;
  joinedRequested?: boolean;
  suggestions: readonly TaskEntryBooth[];
};

type CodeHalf = Pick<TaskEntryBooth, 'code' | 'suffix'>;

export function formatJoinedBoothCode(left: CodeHalf, right: CodeHalf): string {
  if (left.suffix === 'a' && right.suffix === 'b' && left.code.slice(0, -1) === right.code.slice(0, -1)) return left.code + 'b';
  return left.code + '·' + right.code.replace(/^\D+/u, '');
}

function findPair(booths: readonly TaskEntryBooth[], prefix: string, n1: number, n2: number, suffixes: boolean): JoinedMatch | undefined {
  if (!Number.isSafeInteger(n1) || !Number.isSafeInteger(n2) || (!suffixes && Math.abs(n1 - n2) !== 1)) return;
  const low = Math.min(n1, n2);
  const high = Math.max(n1, n2);
  const left = booths.filter(booth => booth.prefix === prefix && booth.number === low && booth.suffix === (suffixes ? 'a' : ''));
  const right = booths.filter(booth => booth.prefix === prefix && booth.number === high && booth.suffix === (suffixes ? 'b' : ''));
  if (left.length !== 1 || right.length !== 1 || left[0].id === right[0].id
    || !left[0].cellId || left[0].cellId !== right[0].cellId) return;
  return { left: left[0], right: right[0], code: formatJoinedBoothCode(left[0], right[0]) };
}

function inferredWidth(booths: readonly TaskEntryBooth[]) {
  // Without catalog rules, the shortest published digit field bounds padding.
  let shortest = Infinity;
  for (const booth of booths) {
    const digits = singleCode.exec(booth.code)?.[2];
    if (digits) shortest = Math.min(shortest, digits.length);
  }
  return Number.isFinite(shortest) ? shortest : 2;
}

export function taskEntryBoothCandidates(booths: readonly TaskEntryBooth[], query: string, numbering?: NumberingRule): BoothCandidates {
  const code = normalizeBoothCodeInput(query);
  if (!code) return { suggestions: booths };

  const parsed = singleCode.exec(code);
  const digits = parsed?.[2] ?? '';
  const width = numbering?.numberWidth ?? (parsed && !parsed[3] ? inferredWidth(booths) : 0);
  const splits: [number, number][] = [];
  if (parsed && !parsed[3] && digits.length >= 2 * width && digits.length <= 32) {
    for (let k = Math.floor(digits.length / 2); k <= Math.ceil(digits.length / 2); k++) {
      const first = digits.slice(0, k), second = digits.slice(k);
      const a = Number(first), b = Number(second);
      if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && Math.abs(a - b) === 1
        && first === String(a).padStart(width, '0') && second === String(b).padStart(width, '0')) splits.push([a, b]);
    }
  }
  const number = Number(digits);
  const sameNumber = parsed ? booths.filter(booth => booth.prefix === parsed[1] && booth.number === number
    && (parsed[3] || digits === String(number) || digits === String(number).padStart(width, '0') || splits.length > 0
      || singleCode.exec(booth.code)?.[2] === digits)) : noBooths;
  const exact = booths.filter(booth => normalizeBoothCodeInput(booth.code) === code);
  const matchingSuffix = sameNumber.filter(booth => booth.suffix === parsed?.[3]);
  const singles = exact.length ? exact : matchingSuffix;
  if (singles.length) return { match: singles.length === 1 ? singles[0] : undefined, suggestions: singles };

  const suffix = suffixPair.exec(code);
  const explicit = suffix ?? incrementPairs.map(pattern => pattern.exec(code)).find(Boolean);
  if (explicit) {
    const joined = findPair(booths, explicit[1], Number(explicit[2]), Number(suffix ? explicit[2] : explicit[3]), Boolean(suffix));
    return { joinedRequested: true, ...(joined && { joined }), suggestions: noBooths };
  }
  if (parsed && splits.length) {
    const matches = splits.map(([a, b]) => findPair(booths, parsed[1], a, b, false)).filter(pair => pair !== undefined);
    if (matches.length === 1) return { joinedRequested: true, joined: matches[0], suggestions: noBooths };
  }
  // An omitted suffix can still suggest the legacy halves when no physical
  // pair or standalone booth matched the full input.
  if (parsed && !parsed[3] && sameNumber.length) {
    return { match: sameNumber.length === 1 ? sameNumber[0] : undefined, suggestions: sameNumber };
  }
  const suggestions = booths.filter(booth => {
    const canonical = normalizeBoothCodeInput(booth.code);
    return canonical.includes(code) || canonical.replace('-', '').includes(code.replace('-', ''));
  });
  return { match: undefined, suggestions };
}
