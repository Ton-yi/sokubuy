import { normalizeBoothCodeInput } from '../domain/booths.ts';
import type { BoothUnit, NumberingRule } from '../domain/types.ts';
import type { FieldJoinedBooth } from './field-joined-booths.ts';
import type { TaskEntryBooth, TaskEntryJoinedBooth } from './task-entry.ts';
import { hallBoothIndex, splitTaskEntryBoothInput, taskEntryBoothCandidates } from './task-entry-booth.ts';

export type FieldTempBoothOption = {
  id: string;
  code: string;
  isJoined: boolean;
  boothName: string | null;
  halfCodes?: readonly [string, string];
};

export type FieldTempBoothSearchResult = {
  options: FieldTempBoothOption[];
  exactMatch?: FieldTempBoothOption;
  matchedJoinedUncreated?: boolean;
  hint?: string;
};

export function buildFieldTempEntryBooths(
  units: readonly BoothUnit[],
  joinedBooths: ReadonlyMap<string, FieldJoinedBooth>,
  boothMetaIndex?: ReadonlyMap<string, { boothName?: string | null }>,
): TaskEntryBooth[] {
  const byHalf = new Map<string, TaskEntryJoinedBooth>();
  for (const { id, code, halves: [left, right] } of joinedBooths.values()) {
    const joined: TaskEntryJoinedBooth = {
      id, code, hasTasks: true, boothName: boothMetaIndex?.get(id)?.boothName ?? null,
      boothIds: [left.id, right.id], boothCodes: [left.code, right.code],
    };
    byHalf.set(left.id, joined);
    byHalf.set(right.id, joined);
  }

  const booths = units.map(({ id, code, prefix, number, suffix, cellId }) => {
    const joinedBooth = byHalf.get(id);
    return {
      id, code, prefix, number, suffix, cellId, joinedBooth,
      boothName: joinedBooth ? null : boothMetaIndex?.get(id)?.boothName ?? null,
    };
  });
  // Warm the shared WeakMap once for this array, before the first keystroke.
  hallBoothIndex(booths);
  return booths;
}

function singleOption(booth: TaskEntryBooth): FieldTempBoothOption {
  return { id: booth.id, code: booth.code, isJoined: false, boothName: booth.boothName ?? null };
}

function boothOption(booth: TaskEntryBooth): FieldTempBoothOption {
  const joined = booth.joinedBooth;
  if (!joined?.hasTasks) return singleOption(booth);
  return {
    id: joined.id, code: joined.code, isJoined: true,
    boothName: joined.boothName ?? null, halfCodes: joined.boothCodes,
  };
}

export function resolveFieldTempBoothSearch(
  booths: readonly TaskEntryBooth[], query: string, numbering?: NumberingRule, limit = 80,
): FieldTempBoothSearchResult {
  const codeQuery = normalizeBoothCodeInput(splitTaskEntryBoothInput(query).code || query.trim());
  const candidates = taskEntryBoothCandidates(booths, codeQuery, numbering);
  const max = Math.max(0, Math.floor(limit));
  if (candidates.joined) {
    const { left, right } = candidates.joined;
    const joined = left.joinedBooth;
    if (joined?.hasTasks && joined.boothIds.includes(left.id) && joined.boothIds.includes(right.id)) {
      const exactMatch = boothOption(left);
      return { exactMatch, options: max ? [exactMatch] : [] };
    }
    return {
      exactMatch: undefined, matchedJoinedUncreated: true,
      options: [singleOption(left), singleOption(right)].slice(0, max),
      hint: '此摊位尚未合摊，请选择对应半摊。',
    };
  }

  const options = new Map<string, FieldTempBoothOption>();
  for (const booth of candidates.suggestions) {
    if (options.size >= max) break;
    const option = boothOption(booth);
    options.set(option.id, option);
  }
  return { exactMatch: candidates.match && boothOption(candidates.match), options: [...options.values()] };
}

export function computeMobileBoothDockMetrics(
  viewport: { offsetTop: number; height: number },
  containerTop: number,
  originTop: number,
  containerBottom?: number,
) {
  const top = Math.max(0, Math.round(viewport.offsetTop - containerTop));
  const visibleBottom = containerBottom !== undefined && Number.isFinite(containerBottom)
    ? Math.min(viewport.offsetTop + viewport.height, containerBottom)
    : viewport.offsetTop + viewport.height;
  const height = Math.max(0, Math.round(visibleBottom - (containerTop + top)));
  const fromOffsetY = Math.round(originTop - (containerTop + top));
  return { top, height, fromOffsetY };
}
