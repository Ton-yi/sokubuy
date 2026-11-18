export type FieldChatBooth = {
  code: string;
  mapId: string | null;
  boothId?: string;
  eventDay: string | null;
  hallName: string;
  venueName?: string;
  boothName?: string;
  groupId?: string;
  aliases?: readonly string[];
  status: 'pending' | 'partial' | 'complete' | 'unavailable' | 'empty';
};

export type FieldChatBoothContext = { eventDay?: string | null; mapId?: string | null };
export type FieldChatBoothToken = { kind: 'text'; text: string }
  | { kind: 'booth'; text: string; booth: FieldChatBooth };
export type FieldChatBoothPick = { start: number; end: number; booth: FieldChatBooth };

type FieldChatBoothIndex = {
  entries: readonly FieldChatBooth[];
  exact: ReadonlyMap<string, readonly FieldChatBooth[]>;
  compact: ReadonlyMap<string, readonly FieldChatBooth[]>;
};

const scopedReference = String.raw`[@＠]{2}\[([^\]\s]{1,960})\]\(([^()\s]{1,2400})\)`;
const candidateCode = String.raw`(?:[@＠]{2})?[A-Za-zＡ-Ｚａ-ｚぁ-ゖァ-ヺー\u3099-\u309A\uFF66-\uFF9F]+[-‐‑‒–—―−﹣－]?[0-9０-９]+[A-Za-zＡ-Ｚａ-ｚ]{0,2}`;
const candidateNumber = String.raw`(?:[@＠]{2})?[0-9０-９]+`;
const candidateTokens = new RegExp([scopedReference, candidateCode, candidateNumber].join('|'), 'gu');
const protectedText = /(?:[a-z][a-z\d+.-]*:\/\/|www\.|mailto:)[^\s<>"，。、！？；：「」『』]+|[\p{L}\p{N}._%+-]+[@＠][\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu;
const wordNeighbor = /[A-Za-zＡ-Ｚａ-ｚ0-9０-９_@＠]/u;
const fractionSeparator = /[.,:：/／．，﹣－\u2010-\u2015\u2212-]/u;
const numberAffix = /[￥¥$％%円元年月日時时分秒]/u;
const boothCodeParts = /^([A-Za-zぁ-ゖァ-ヺー]+)-?(\d+)(ab|[a-z])?$/u;
const leadingProseKana = /^[ぁ-ゖァ-ヺー\u3099-\u309A\uFF66-\uFF9F]+(?=[A-Za-zＡ-Ｚａ-ｚ])/u;
const collator = new Intl.Collator('ja', { numeric: true });

export function fieldChatProtectedRanges(text: string): [number, number][] {
  return Array.from(text.matchAll(protectedText), match => [match.index, match.index + match[0].length]);
}

export function normalizeFieldChatBoothCode(value: string) {
  return value.normalize('NFKC').replace(/[\u2010-\u2015\u2212\uFE63\uFF0D]/gu, '-').replace(/\s/gu, '');
}

function compactBoothCode(normalized: string) {
  const parts = boothCodeParts.exec(normalized);
  return parts ? [parts[1], parts[2].replace(/^0+(?=\d)/u, ''), parts[3] ?? ''].join('/') : normalized;
}

export function fieldChatBoothKey(booth: FieldChatBooth) {
  const code = normalizeFieldChatBoothCode(booth.code);
  if (booth.mapId) return JSON.stringify([booth.mapId, code]);
  if (booth.groupId) return JSON.stringify(['group', booth.groupId]);
  return JSON.stringify([null, booth.eventDay, booth.venueName ?? '', booth.hallName, code]);
}

export function createFieldChatBoothIndex(booths: readonly FieldChatBooth[]): FieldChatBoothIndex {
  const entries = [...new Map(booths.map(booth => [fieldChatBoothKey(booth), booth])).values()];
  const exact = new Map<string, FieldChatBooth[]>();
  const compact = new Map<string, FieldChatBooth[]>();
  for (const booth of entries) {
    const codes = new Set([booth.code, ...(booth.aliases ?? [])].map(normalizeFieldChatBoothCode));
    for (const code of codes) addToIndex(exact, code, booth);
    for (const code of new Set([...codes].map(compactBoothCode))) addToIndex(compact, code, booth);
  }
  return { entries, exact, compact };
}

function addToIndex(index: Map<string, FieldChatBooth[]>, code: string, booth: FieldChatBooth) {
  const candidates = index.get(code);
  if (candidates) candidates.push(booth);
  else index.set(code, [booth]);
}

function matchingCandidates(index: FieldChatBoothIndex, code: string) {
  const normalized = normalizeFieldChatBoothCode(code);
  return [index.exact.get(normalized) ?? [], index.compact.get(compactBoothCode(normalized)) ?? []];
}

export function resolveFieldChatBooth(
  index: FieldChatBoothIndex, code: string, context?: FieldChatBoothContext,
): FieldChatBooth | undefined {
  const matches = matchingCandidates(index, code);
  const dayMatches = context?.eventDay === undefined ? [] : matches.map(group =>
    group.filter(booth => booth.eventDay === context.eventDay));
  const room = [...dayMatches, ...matches].find(group => group.length) ?? [];
  if (room.length === 1) return room[0];
  if (!context?.mapId) return undefined;
  const mapMatches = room.filter(booth => booth.mapId === context.mapId);
  return mapMatches.length === 1 ? mapMatches[0] : undefined;
}

function matchesPicker(booth: FieldChatBooth, query: string) {
  if (!query) return 0;
  const compact = query.replaceAll('-', '').toLowerCase();
  const codes = [booth.code, ...(booth.aliases ?? [])].map(normalizeFieldChatBoothCode);
  if (codes.includes(query)) return 0;
  if (codes.some(code => compactBoothCode(code).toLowerCase() === compactBoothCode(query).toLowerCase())) return 1;
  if (codes.some(code => code.replaceAll('-', '').toLowerCase().startsWith(compact))) return 2;
  if (codes.some(code => code.replaceAll('-', '').toLowerCase().includes(compact))) return 3;
  const name = [booth.boothName, booth.hallName, booth.venueName].filter(Boolean).join(' ');
  return normalizeFieldChatBoothCode(name).toLowerCase().includes(query.toLowerCase()) ? 4 : -1;
}

export function filterFieldChatBooths(
  index: FieldChatBoothIndex, input: string, context?: FieldChatBoothContext, limit = 60,
): FieldChatBooth[] {
  const query = normalizeFieldChatBoothCode(input);
  const results = index.entries.flatMap(booth => {
    const rank = matchesPicker(booth, query);
    const dayRank = context?.eventDay === undefined || booth.eventDay === context.eventDay ? 0 : 1;
    const mapRank = context?.mapId && booth.mapId !== context.mapId ? 1 : 0;
    return rank < 0 ? [] : [{ booth, rank, dayRank, mapRank }];
  });
  return results.sort((a, b) => Number(a.booth.status === 'empty') - Number(b.booth.status === 'empty')
    || a.rank - b.rank || a.dayRank - b.dayRank || a.mapRank - b.mapRank
    || collator.compare(a.booth.code, b.booth.code) || collator.compare(a.booth.hallName, b.booth.hallName)
    || (a.booth.eventDay ?? '').localeCompare(b.booth.eventDay ?? ''))
    .slice(0, Math.max(0, limit)).map(result => result.booth);
}

export function findFieldChatBoothQuery(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const query = /[@＠]{2}([^\s@＠[\]()（）【】「」『』"'，、。！？：；,:;!?]*)$/u.exec(before);
  if (!query || wordNeighbor.test(before[query.index - 1] ?? '')
    || fieldChatProtectedRanges(before).some(([, end]) => end > query.index)) return undefined;
  const tail = /^[^\s@＠[\]()（）【】「」『』"'，、。！？：；,:;!?]*/u.exec(text.slice(cursor))?.[0] ?? '';
  return { start: query.index, end: before.length + tail.length, text: query[1] };
}

function encodeReferencePart(part: string) {
  return encodeURIComponent(part).replace(/\(/gu, '%28').replace(/\)/gu, '%29');
}

function decodeReferencePart(part: string) {
  try { return decodeURIComponent(part); }
  catch { return part; }
}

export function serializeFieldChatBoothReference(booth: FieldChatBooth) {
  const locator = booth.mapId ?? 'group:' + fieldChatBoothKey(booth);
  return '@@[' + encodeReferencePart(booth.code) + '](' + encodeReferencePart(locator) + ')';
}

export function fieldChatBoothPlainText(text: string) {
  return text.replace(new RegExp(scopedReference, 'gu'), (_match, code: string) => decodeReferencePart(code));
}

function resolveScopedReference(index: FieldChatBoothIndex, code: string, locator: string) {
  const groupLocator = locator.startsWith('group:') ? locator.slice(6) : undefined;
  for (const candidates of matchingCandidates(index, code)) {
    const matches = candidates.filter(booth => groupLocator === undefined ? booth.mapId === locator
      : !booth.mapId && fieldChatBoothKey(booth) === groupLocator);
    if (matches.length) return matches.length === 1 ? matches[0] : undefined;
  }
  return undefined;
}

function cleanCodeNeighbors(text: string, start: number, end: number) {
  return !wordNeighbor.test(text[start - 1] ?? '') && !wordNeighbor.test(text[end] ?? '');
}

function isolatedNumber(text: string, start: number, end: number) {
  const before = text[start - 1] ?? '';
  const after = text[end] ?? '';
  const digit = /[0-9０-９]/u;
  return !numberAffix.test(before) && !numberAffix.test(after)
    && !(fractionSeparator.test(before) && digit.test(text[start - 2] ?? ''))
    && !(fractionSeparator.test(after) && digit.test(text[end + 1] ?? ''));
}

export function splitFieldChatBoothText(
  text: string, index: FieldChatBoothIndex, context?: FieldChatBoothContext,
): FieldChatBoothToken[] {
  const tokens: FieldChatBoothToken[] = [];
  const protectedRanges = fieldChatProtectedRanges(text);
  function pushText(value: string) {
    if (!value) return;
    const previous = tokens[tokens.length - 1];
    if (previous?.kind === 'text') previous.text += value;
    else tokens.push({ kind: 'text', text: value });
  }

  let cursor = 0;
  for (const match of text.matchAll(candidateTokens)) {
    const [raw, encodedCode, encodedLocator] = match;
    const start = match.index;
    const end = start + raw.length;
    const protectedRange = protectedRanges.some(([left, right]) => left < end && right > start);
    if (encodedCode && encodedLocator) {
      const code = decodeReferencePart(encodedCode);
      const booth = protectedRange ? undefined : resolveScopedReference(index, code, decodeReferencePart(encodedLocator));
      pushText(text.slice(cursor, start));
      if (booth) tokens.push({ kind: 'booth', text: code, booth });
      else pushText(code);
      cursor = end;
      continue;
    }
    if (protectedRange || !cleanCodeNeighbors(text, start, end)) continue;
    let code = raw.replace(/^[@＠]{2}/u, '');
    // Published maps have a prefix, but a manually relocated task may have a
    // numeric label. Only link known standalone numbers, not dates or amounts.
    if (raw === code && /^[0-9０-９]+$/u.test(code) && !isolatedNumber(text, start, end)) continue;
    let booth = resolveFieldChatBooth(index, code, context);
    let codeStart = start;
    // Japanese particles can meet a Latin booth code without a space. Try the
    // Latin suffix only when the entire candidate is absent from the catalog.
    const prose = !booth && !matchingCandidates(index, code).some(group => group.length)
      ? leadingProseKana.exec(raw)?.[0] : undefined;
    if (prose) {
      code = raw.slice(prose.length);
      booth = resolveFieldChatBooth(index, code, context);
      codeStart += prose.length;
    }
    if (!booth) continue;
    pushText(text.slice(cursor, codeStart));
    tokens.push({ kind: 'booth', text: code, booth });
    cursor = end;
  }
  pushText(text.slice(cursor));
  return tokens;
}

export function rebaseFieldChatBoothPicks(
  picks: readonly FieldChatBoothPick[], start: number, end: number, replacementLength: number,
): FieldChatBoothPick[] {
  const delta = replacementLength - (end - start);
  return picks.flatMap(pick => {
    if (pick.end <= start) return [pick];
    if (pick.start >= end) return [{ ...pick, start: pick.start + delta, end: pick.end + delta }];
    return [];
  });
}

export function editFieldChatBoothPicks(picks: readonly FieldChatBoothPick[], previous: string, next: string) {
  if (!picks.length || previous === next) return [...picks];
  let start = 0;
  const minimumLength = Math.min(previous.length, next.length);
  while (start < minimumLength && previous[start] === next[start]) start++;
  let previousEnd = previous.length;
  let nextEnd = next.length;
  while (previousEnd > start && nextEnd > start && previous[previousEnd - 1] === next[nextEnd - 1]) {
    previousEnd--;
    nextEnd--;
  }
  return rebaseFieldChatBoothPicks(picks, start, previousEnd, nextEnd - start);
}

export function serializeFieldChatBoothBody(text: string, picks: readonly FieldChatBoothPick[]) {
  let result = '';
  let cursor = 0;
  for (const pick of [...picks].sort((a, b) => a.start - b.start)) {
    if (pick.start < cursor || pick.end <= pick.start || pick.end > text.length) continue;
    const code = text.slice(pick.start, pick.end).replace(/^[@＠]{2}/u, '');
    if (normalizeFieldChatBoothCode(code) !== normalizeFieldChatBoothCode(pick.booth.code)
      || !cleanCodeNeighbors(text, pick.start, pick.end)) continue;
    result += text.slice(cursor, pick.start) + serializeFieldChatBoothReference(pick.booth);
    cursor = pick.end;
  }
  return result + text.slice(cursor);
}
