import { resolveBoothPrefix, type BoothLookupHall } from '../tweet-ai-autofill/providers.ts';

export {
  cleanBoothLookupText, looksLikeBoothCode, normalizeTolerantBoothCode, sanitizeBoothAndCircleFields,
} from '../tweet-ai-autofill/providers.ts';

export type CopilotHallSummary = BoothLookupHall;
type BoothProbe = { boothCode: string; hallName: string; hallId: string | null; eventDay: string | null };

// Mirror private.booth_homoglyph_prefixes. No case or script folding is allowed
// outside this list, and even a unique visual alternative needs confirmation.
const alternatives = new Map<string, string[]>();
for (const [sources, targets] of [
  ['人入ΛΔ', 'A'], ['ロ口〇0', 'ODロ口'], ['Ｉ丨l1', 'I'], ['Ｂ8', 'B'], ['Ｃ⊂', 'C'],
  ['Ｅヨ', 'E'], ['Ｈ', 'H'], ['エ', '工H'], ['工', 'エ'], ['Ｋ', 'K'], ['Ｍ', 'M'],
  ['Ｎ', 'N'], ['Ｐ', 'P'], ['Ｓ5', 'S'], ['Ｔ丁', 'T'], ['Ｖ', 'V'], ['Ｗ', 'W'],
  ['Ｘ×', 'X'], ['Ｙ', 'Y'], ['Ｚ2', 'Z'],
]) {
  for (const source of sources) alternatives.set(source, [...targets].filter(c => c !== source));
}
for (const group of ['シツ', 'ソン', 'カ力', 'タ夕', 'ハ八', 'ニ二', 'ト卜', 'チ千', 'ヌ又', 'マア',
  'めぬ', 'わねれ', 'るろ', 'さち', 'はほ', 'いり']) {
  for (const source of group) alternatives.set(source, [...group].filter(c => c !== source));
}

export function guardBoothAgainstEventHalls(
  input: { boothCode: string | null; hallName: string | null; eventDay: string | null; dayOrdinal?: number | null },
  halls: readonly CopilotHallSummary[],
  validDays?: readonly string[],
) {
  const { prefix, probeCode, probeHalls, ...resolved } = resolveBoothPrefix(input, halls, validDays);
  const homoglyphProbes: BoothProbe[] = [];
  if (!prefix) return { ...resolved, homoglyphProbes };
  for (const replacement of alternatives.get(prefix) ?? []) {
    for (const hall of probeHalls) {
      if (!hall.prefixes?.includes(replacement)) continue;
      homoglyphProbes.push({
        boothCode: replacement + probeCode.slice(prefix.length),
        hallName: hall.name, hallId: hall.hallId ?? hall.id ?? null, eventDay: hall.day ?? resolved.resolvedDay,
      });
      if (homoglyphProbes.length === 3) return { ...resolved, homoglyphProbes };
    }
  }
  return { ...resolved, homoglyphProbes };
}
