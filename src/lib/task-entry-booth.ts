import type { TaskEntryBooth } from './task-entry.ts';

const noBooths: readonly TaskEntryBooth[] = [];
const normalizeBooth = (value: string) => value.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/gu, '-').replace(/\s/gu, '');

type JoinedMatch = { left: TaskEntryBooth; right: TaskEntryBooth; code: string };
type BoothCandidates = {
  match?: TaskEntryBooth;
  joined?: JoinedMatch;
  joinedRequested?: boolean;
  suggestions: readonly TaskEntryBooth[];
};

export function taskEntryBoothCandidates(booths: readonly TaskEntryBooth[], query: string): BoothCandidates {
  const code = normalizeBooth(query);
  if (!code) return { suggestions: booths };

  const parsed = /^([A-Za-zぁ-ゖァ-ヺー]+)-?(\d+)(ab|[a-z])?$/u.exec(code);
  const sameNumber = parsed ? booths.filter(booth => booth.prefix === parsed[1] && booth.number === Number(parsed[2])) : noBooths;
  if (parsed?.[3] === 'ab') {
    const left = sameNumber.filter(booth => booth.suffix === 'a');
    const right = sameNumber.filter(booth => booth.suffix === 'b');
    if (left.length !== 1 || right.length !== 1 || !left[0].cellId || left[0].cellId !== right[0].cellId) {
      return { joinedRequested: true, suggestions: noBooths };
    }
    return { joinedRequested: true, joined: { left: left[0], right: right[0], code: `${left[0].code}b` }, suggestions: noBooths };
  }

  const exact = booths.filter(booth => normalizeBooth(booth.code) === code);
  const matchingSuffix = parsed?.[3] ? sameNumber.filter(booth => booth.suffix === parsed[3]) : sameNumber;
  const match = exact.length === 1 ? exact[0] : exact.length === 0 && matchingSuffix.length === 1 ? matchingSuffix[0] : undefined;
  const suggestions = exact.length ? exact : matchingSuffix.length ? matchingSuffix : booths.filter(booth => {
    const canonical = normalizeBooth(booth.code);
    return canonical.includes(code) || canonical.replace('-', '').includes(code.replace('-', ''));
  });
  return { match, suggestions };
}
