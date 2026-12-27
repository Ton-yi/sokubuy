import { BOOTH_PREFIX_CHAR_CLASS, normalizeBoothCodeInput, normalizeTolerantBoothCodeInput } from '../domain/booths.ts';
import type { NumberingRule } from '../domain/types.ts';
import { compareMapPrefixes, stepMapPrefix } from '../domain/map-order.ts';
import type { TaskEntryBooth, TaskEntryHall } from './task-entry.ts';

const noBooths: readonly TaskEntryBooth[] = [];
const prefixAndNumber = `^([${BOOTH_PREFIX_CHAR_CLASS}]+)-?([0-9]+)`;
const singleCode = new RegExp(prefixAndNumber + '([A-Za-z]?)$', 'u');
const suffixPair = new RegExp(prefixAndNumber + '[aA](?:[+.·・/,、&-](?:(?:\\1-?)?\\2)?)?[bB]$', 'u');
const hallAndCode = new RegExp('^([東东][1-8]?|[西南][1-4]?)[-·・/]?(?=[' + BOOTH_PREFIX_CHAR_CLASS + ']+-?[0-9]+)([' + BOOTH_PREFIX_CHAR_CLASS + ']+-?[0-9]+.*)$', 'u');
const incrementPairs = [
  String.raw`[+.·・/-]\1-?([0-9]+)$`,
  String.raw`[+.·・/-]([0-9]+)$`,
  String.raw`\1-?([0-9]+)$`,
].map(ending => new RegExp(prefixAndNumber + ending, 'u'));

export function cleanTaskEntryBoothLookup(raw: string) {
  const normalized = normalizeBoothCodeInput(raw);
  const dayMatch = /(?:([1-4])日目|day([1-4]))/iu.exec(normalized);
  const dayOrdinal = dayMatch ? Number(dayMatch[1] ?? dayMatch[2]) : null;
  const cleanedCode = normalized
    .replace(/\([月火水木金土日]\)|[月火水木金土日]曜日|[1-4]日目|day[1-4]/giu, '')
    .replace(/[“”"「」『』()【】\[\]〈〉《》]|ブロック|ホール|スペース|地区|館|馆|エリア/gu, '');
  const hall = hallAndCode.exec(cleanedCode);
  return { cleanedCode, hallHint: hall?.[1] ?? null, strippedCode: hall?.[2] ?? null, dayOrdinal };
}

export function splitTaskEntryBoothInput(value: string) {
  const input = value.trimStart();
  let codeEnd = input.length;
  const boundaries = [...input.matchAll(/\s/gu)].map(match => match.index);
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
      if (!/^[+.·・/,、&-]/u.test(normalizeBoothCodeInput(input.slice(end)))) break;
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

type Layout = {
  positions: Map<string, number>;
  codes: Map<string, number[]>;
  numbers: Map<string, number[]>;
  search: string[];
  postings: Map<string, number[]>;
  bigrams: Map<string, number[]>;
  width: number;
  prefixes: string;
};

type DynamicKeys = {
  names: Map<number, string>;
  joinedIds: Map<string, number>;
  joinedCodes: Map<string, number>;
};

export type HallBoothIndex = ReturnType<typeof createHallIndex>;
export type CatalogLookupIndex = ReturnType<typeof createCatalogIndex>;
const hallIndexes = new WeakMap<readonly TaskEntryBooth[], HallBoothIndex>();
const catalogIndexes = new WeakMap<readonly TaskEntryHall[], CatalogLookupIndex>();

function addPosition(map: Map<string, number[]>, key: string, pos: number) {
  const bucket = map.get(key);
  if (bucket) bucket.push(pos);
  else map.set(key, [pos]);
}

function addUniquePosition(map: Map<string, number[]>, key: string, pos: number) {
  const bucket = map.get(key);
  if (bucket) {
    if (bucket[bucket.length - 1] !== pos) bucket.push(pos);
  } else {
    map.set(key, [pos]);
  }
}

function prefixRanges(set: Set<string>) {
  const ranges: string[] = [];
  let first = '', last = '';
  for (const prefix of [...set].sort(compareMapPrefixes)) {
    if (last && stepMapPrefix(last, 1) !== prefix) {
      ranges.push(first === last ? first : first + '–' + last);
      first = '';
    }
    first ||= prefix;
    last = prefix;
  }
  if (last) ranges.push(first === last ? first : first + '–' + last);
  return ranges.join('、');
}

function indexDynamic(keys: DynamicKeys, booth: TaskEntryBooth, pos: number) {
  const joined = booth.joinedBooth;
  if (joined && joined.boothIds[0] === booth.id) {
    keys.joinedIds.set(joined.id, pos);
    keys.joinedCodes.set(normalizeBoothCodeInput(joined.code), pos);
  }
  const name = [booth.boothName, joined?.boothName].filter(Boolean).join('\n');
  if (name) keys.names.set(pos, normalizeBoothCodeInput(name).toLowerCase());
  else keys.names.delete(pos);
}

// Store slots instead of object references. A metadata edit can share all physical
// ID, number, code and substring indexes, while old React snapshots remain valid.
function createHallIndex(booths: readonly TaskEntryBooth[], layout: Layout, dynamic: DynamicKeys) {
  const at = (pos?: number) => pos === undefined ? undefined : booths[pos];
  const rows = (positions?: number[]) => positions?.map(pos => booths[pos]) ?? [];
  return {
    layout, dynamic,
    byId: { get: (id: string) => at(layout.positions.get(id) ?? dynamic.joinedIds.get(id)) },
    byExactCode: {
      get: (code: string) => at(layout.codes.get(normalizeBoothCodeInput(code))?.[0]),
      all: (normalized: string) => rows(layout.codes.get(normalized)),
    },
    byJoinedCode: { get: (code: string) => at(dynamic.joinedCodes.get(code)) },
    byPrefixNumber: { get: (prefix: string, number: number) => rows(layout.numbers.get(prefix + ':' + number)) },
    prefixRanges: layout.prefixes,
    suggestions(code: string) {
      const compact = code.replace('-', '');
      let candidates: number[] | undefined;
      if (compact.length >= 2) {
        for (let i = 0; i <= compact.length - 2; i += 1) {
          const bucket = layout.bigrams.get(compact.slice(i, i + 2));
          if (!bucket) { candidates = []; break; }
          if (!candidates || bucket.length < candidates.length) candidates = bucket;
        }
      } else {
        for (const ch of compact) {
          const bucket = layout.postings.get(ch);
          if (!bucket) { candidates = []; break; }
          if (!candidates || bucket.length < candidates.length) candidates = bucket;
        }
      }
      if (!candidates || (compact.length === 1 && candidates.length === booths.length)) return booths;
      const hits = compact.length <= 2 ? candidates : candidates.filter(pos => layout.search[pos].includes(compact));
      const needle = code.toLowerCase();
      const extra: number[] = [];
      for (const [pos, name] of dynamic.names) {
        if (name.includes(needle) && !layout.search[pos].includes(compact)) extra.push(pos);
      }
      return rows(extra.length ? hits.concat(extra).sort((a, b) => a - b) : hits);
    },
  };
}

export function hallBoothIndex(booths: readonly TaskEntryBooth[]): HallBoothIndex {
  const cached = hallIndexes.get(booths);
  if (cached) return cached;
  const layout: Layout = { positions: new Map(), codes: new Map(), numbers: new Map(),
    search: [], postings: new Map(), bigrams: new Map(), width: Infinity, prefixes: '' };
  const dynamic: DynamicKeys = { names: new Map(), joinedIds: new Map(), joinedCodes: new Map() };
  const prefixes = new Set<string>();
  booths.forEach((booth, pos) => {
    layout.positions.set(booth.id, pos);
    const code = normalizeBoothCodeInput(booth.code);
    addPosition(layout.codes, code, pos);
    addPosition(layout.numbers, booth.prefix + ':' + booth.number, pos);
    const compact = code.replace('-', '');
    layout.search.push(compact);
    for (let i = 0; i < compact.length; i += 1) {
      addUniquePosition(layout.postings, compact[i], pos);
      if (i + 1 < compact.length) addUniquePosition(layout.bigrams, compact.slice(i, i + 2), pos);
    }
    const digits = singleCode.exec(code)?.[2];
    if (digits) layout.width = Math.min(layout.width, digits.length);
    if (booth.prefix) prefixes.add(booth.prefix);
    if (booth.boothName || booth.joinedBooth) indexDynamic(dynamic, booth, pos);
  });
  if (!Number.isFinite(layout.width)) layout.width = 2;
  layout.prefixes = prefixRanges(prefixes);
  const index = createHallIndex(booths, layout, dynamic);
  hallIndexes.set(booths, index);
  return index;
}

function createCatalogIndex(halls: readonly TaskEntryHall[], physical?: Map<string, number>) {
  const byMap = new Map<string, TaskEntryHall>();
  const positions = physical ?? new Map<string, number>();
  const joined = new Map<string, number>();
  halls.forEach((hall, i) => {
    if (hall.mapId) byMap.set(hall.mapId, hall);
    const index = hallBoothIndex(hall.booths);
    if (!physical) for (const id of index.layout.positions.keys()) positions.set(id, i);
    for (const id of index.dynamic.joinedIds.keys()) joined.set(id, i);
  });
  return {
    positions, byMap,
    byId: {
      get(id: string) {
        const pos = positions.get(id) ?? joined.get(id);
        if (pos === undefined) return;
        const hall = halls[pos];
        const booth = hallBoothIndex(hall.booths).byId.get(id);
        if (booth) return { hall, booth };
      },
    },
  };
}

export function catalogLookupIndex({ halls }: { halls: readonly TaskEntryHall[] }) {
  let index = catalogIndexes.get(halls);
  if (!index) {
    index = createCatalogIndex(halls);
    catalogIndexes.set(halls, index);
  }
  return index;
}

export function indexPatchedHalls(before: TaskEntryHall[], after: TaskEntryHall[], changed: Map<TaskEntryHall, Set<number>>) {
  after.forEach((hall, i) => {
    const slots = changed.get(before[i]);
    if (!slots) return;
    const { layout, dynamic } = hallBoothIndex(before[i].booths);
    const keys = { names: new Map(dynamic.names), joinedIds: new Map(dynamic.joinedIds), joinedCodes: new Map(dynamic.joinedCodes) };
    for (const pos of slots) {
      const old = before[i].booths[pos].joinedBooth;
      if (old && old.boothIds[0] === before[i].booths[pos].id) {
        keys.joinedIds.delete(old.id);
        keys.joinedCodes.delete(normalizeBoothCodeInput(old.code));
      }
      indexDynamic(keys, hall.booths[pos], pos);
    }
    hallIndexes.set(hall.booths, createHallIndex(hall.booths, layout, keys));
  });
  catalogIndexes.set(after, createCatalogIndex(after, catalogLookupIndex({ halls: before }).positions));
}

function findPair(booths: readonly TaskEntryBooth[], prefix: string, n1: number, n2: number, suffixes: boolean): JoinedMatch | undefined {
  if (!Number.isSafeInteger(n1) || !Number.isSafeInteger(n2) || (!suffixes && Math.abs(n1 - n2) !== 1)) return;
  const low = Math.min(n1, n2);
  const high = Math.max(n1, n2);
  const { byPrefixNumber } = hallBoothIndex(booths);
  const left = byPrefixNumber.get(prefix, low).filter(booth => booth.suffix === (suffixes ? 'a' : ''));
  const right = byPrefixNumber.get(prefix, high).filter(booth => booth.suffix === (suffixes ? 'b' : ''));
  if (left.length !== 1 || right.length !== 1 || left[0].id === right[0].id
    || !left[0].cellId || left[0].cellId !== right[0].cellId) return;
  return { left: left[0], right: right[0], code: formatJoinedBoothCode(left[0], right[0]) };
}

export function taskEntryBoothCandidates(booths: readonly TaskEntryBooth[], query: string, numbering?: NumberingRule): BoothCandidates {
  const code = normalizeTolerantBoothCodeInput(query);
  if (!code) return { suggestions: booths };

  const index = hallBoothIndex(booths);
  const parsed = singleCode.exec(code);
  const digits = parsed?.[2] ?? '';
  const width = numbering?.numberWidth ?? (parsed && !parsed[3] ? index.layout.width : 0);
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
  const sameNumber = parsed ? index.byPrefixNumber.get(parsed[1], number).filter(booth =>
    parsed[3] || digits === String(number) || digits === String(number).padStart(width, '0')
      || splits.length > 0 || singleCode.exec(booth.code)?.[2] === digits) : noBooths;
  const exact = index.byExactCode.all(code);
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
  return { match: undefined, suggestions: index.suggestions(code) };
}
