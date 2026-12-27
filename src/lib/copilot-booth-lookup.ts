import type { SupabaseClient } from '@supabase/supabase-js';
import type { TaskManagementScope } from './task-management.ts';
import {
  ensureDayBoothDictionariesLoaded, loadTaskEntryBoothMeta, loadTaskEntryCatalog,
  type TaskEntryBooth, type TaskEntryCatalog, type TaskEntryHall,
} from './task-entry.ts';
import { catalogLookupIndex, cleanTaskEntryBoothLookup, formatJoinedBoothCode, taskEntryBoothCandidates } from './task-entry-booth.ts';
import { rpcAsMember } from './member-operations.ts';
import type { CopilotBoothCandidate, CopilotBoothMatch, CopilotProposal } from './ai-copilot.ts';

export type ResolvedProposalBooth = { hall: TaskEntryHall; booth: TaskEntryBooth; joinedPartner?: TaskEntryBooth; resolvedCode: string };

export type CopilotRealtimeBoothLookupInput = {
  teamId: string;
  eventId: string;
  eventDay?: string | null;
  hallName?: string | null;
  boothCode: string;
  boothName?: string | null;
};

export type CopilotRealtimeBoothLookupResult = {
  match: CopilotBoothMatch | null;
  candidates: CopilotBoothCandidate[];
  unavailable?: boolean;
};

function readBoothCandidate(value: unknown): CopilotBoothCandidate | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const text = (key: string) => typeof row[key] === 'string' ? row[key].trim() || null : null;
  const boothId = text('boothId'), boothCode = text('boothCode');
  if (!boothId || !boothCode) return null;
  const reason = text('reason');
  return {
    boothId, boothCode, joinedBoothId: text('joinedBoothId'), hallId: text('hallId'),
    hallName: text('hallName'), eventDay: text('eventDay'), existingBoothName: text('existingBoothName'),
    ...(reason === 'exact' || reason === 'tolerant' || reason === 'hall_stripped' || reason === 'homoglyph'
      || reason === 'circle_lookup' || reason === 'nearby' ? { reason } : {}),
  };
}

const REALTIME_LOOKUP_TTL_MS = 15_000;
const REALTIME_LOOKUP_MAX_CACHE = 128;
const realtimeLookupCache = new WeakMap<SupabaseClient, Map<string, { at: number; promise: Promise<CopilotRealtimeBoothLookupResult> }>>();

function raceAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      cause => { signal.removeEventListener('abort', onAbort); reject(cause); },
    );
  });
}

export async function lookupCopilotBoothRealtime(
  client: SupabaseClient,
  userId: string,
  input: CopilotRealtimeBoothLookupInput,
  signal?: AbortSignal,
): Promise<CopilotRealtimeBoothLookupResult> {
  const empty: CopilotRealtimeBoothLookupResult = { match: null, candidates: [] };
  signal?.throwIfAborted();
  const teamId = input.teamId?.trim() ?? '';
  const eventId = input.eventId?.trim() ?? '';
  const boothCode = input.boothCode?.trim() || null;
  const boothName = input.boothName?.trim() || null;
  if (!teamId || !eventId || (!boothCode && !boothName)) return empty;
  const eventDay = input.eventDay?.trim() || null;
  const hallName = input.hallName?.trim() || null;
  const key = JSON.stringify([userId, teamId, eventId, eventDay, hallName, boothCode, boothName]);
  let cache = realtimeLookupCache.get(client);
  if (!cache) { cache = new Map(); realtimeLookupCache.set(client, cache); }
  const now = Date.now();
  const hitEntry = cache.get(key);
  let shared = hitEntry && now - hitEntry.at < REALTIME_LOOKUP_TTL_MS ? hitEntry.promise : null;
  if (!shared) {
    if (cache.size >= REALTIME_LOOKUP_MAX_CACHE) cache.delete(cache.keys().next().value!);
    const run = (async (): Promise<CopilotRealtimeBoothLookupResult> => {
      try {
        const { data, error } = await rpcAsMember(client, userId, 'ai_copilot_lookup_booth', {
          p_team_id: teamId, p_event_id: eventId, p_event_day: eventDay,
          p_hall_name: hallName, p_booth_code: boothCode, p_circle_name: boothName,
        });
        if (error || !data || typeof data !== 'object') return { match: null, candidates: [], unavailable: true };
        const hit = data.matched === true && data.match?.matched !== false && readBoothCandidate(data.match);
        if (hit) return { match: { ...hit, matched: true }, candidates: [] };
        const candidates: CopilotBoothCandidate[] = [];
        for (const row of Array.isArray(data.candidates) ? data.candidates : []) {
          const item = readBoothCandidate(row);
          if (item && !candidates.some(c => c.boothId === item.boothId && c.joinedBoothId === item.joinedBoothId)) candidates.push(item);
          if (candidates.length === 3) break;
        }
        return { match: null, candidates };
      } catch {
        return { match: null, candidates: [], unavailable: true };
      }
    })();
    cache.set(key, { at: now, promise: run });
    run.then(res => { if (res.unavailable && cache!.get(key)?.promise === run) cache!.delete(key); });
    shared = run;
  }
  const result = await raceAbort(shared, signal);
  signal?.throwIfAborted();
  return result;
}

function normalizeJoinedResolution(
  index: ReturnType<typeof catalogLookupIndex>, hall: TaskEntryHall, booth: TaskEntryBooth, explicitPartnerId?: string | null,
): ResolvedProposalBooth {
  const jb = booth.joinedBooth;
  if (jb) {
    const left = index.byId.get(jb.boothIds[0])?.booth ?? booth;
    const right = index.byId.get(jb.boothIds[1])?.booth;
    return { hall, booth: left, joinedPartner: right?.id !== left.id ? right : undefined, resolvedCode: jb.code };
  }
  if (explicitPartnerId && explicitPartnerId !== booth.id) {
    const partner = index.byId.get(explicitPartnerId);
    if (partner?.hall === hall && partner.booth.cellId === booth.cellId) {
      return { hall, booth, joinedPartner: partner.booth, resolvedCode: formatJoinedBoothCode(booth, partner.booth) };
    }
  }
  return { hall, booth, resolvedCode: booth.code };
}

function matchesHall(h: TaskEntryHall, hint: string) {
  const key = (s: string) => s.normalize('NFKC').toLowerCase().replace(/东/g, '東').replace(/ホール|[館馆\s]/gu, '');
  const target = key(hint);
  if (!target) return false;
  const name = key(h.name);
  if (name.includes(target)) return true;
  if (/^[東西南][1-8]$/u.test(target) && name.includes(target[0]) && name.includes(target[1])) return true;
  // 東京ビッグサイト is shared by west and south halls as well.
  return !/^[東西南]\d?$/u.test(target) && key(h.venueName).includes(target);
}

function matchHalls(index: ReturnType<typeof catalogLookupIndex>, halls: readonly TaskEntryHall[], rawCode: string) {
  const matches = new Map<string, ResolvedProposalBooth>();
  for (const hall of halls) {
    const { joined, match } = taskEntryBoothCandidates(hall.booths, rawCode, hall.numbering);
    const resolved = joined ? { hall, booth: joined.left, joinedPartner: joined.right, resolvedCode: joined.code }
      : match ? normalizeJoinedResolution(index, hall, match) : null;
    if (resolved) matches.set(resolved.booth.id, resolved);
  }
  return matches;
}

export function findCatalogBoothForProposal(
  catalog: TaskEntryCatalog, proposal: Pick<CopilotProposal, 'boothCode' | 'hallName' | 'eventDay' | 'boothMatch'>,
): ResolvedProposalBooth | null {
  const index = catalogLookupIndex(catalog);
  const requestedDay = proposal.eventDay?.trim() || null;
  const found = proposal.boothMatch?.boothId && index.byId.get(proposal.boothMatch.boothId);
  if (found && (!requestedDay || found.hall.day === requestedDay)) {
    return normalizeJoinedResolution(index, found.hall, found.booth, proposal.boothMatch?.joinedBoothId);
  }
  const rawCode = proposal.boothCode?.trim() ?? '';
  if (!rawCode) return null;
  const lookup = cleanTaskEntryBoothLookup(rawCode);
  let targetDay = requestedDay;
  if (!targetDay && lookup.dayOrdinal !== null) {
    const days = [...new Set(catalog.halls.map(h => h.day).filter((d): d is string => Boolean(d)))].sort();
    targetDay = days[lookup.dayOrdinal - 1] ?? '__UNRESOLVED_DAY__';
  }
  const explicitHall = proposal.hallName?.trim() || null;
  const hallHint = lookup.hallHint || explicitHall;
  const eligibleHalls = catalog.halls.filter(h => h.boothsLoaded !== false && h.booths.length && (!targetDay || h.day === targetDay));
  const preferred = hallHint ? eligibleHalls.filter(h => matchesHall(h, hallHint)) : [];
  for (const code of new Set([rawCode, lookup.cleanedCode, lookup.strippedCode])) {
    if (!code) continue;
    const strictHall = Boolean(explicitHall || code === lookup.strippedCode || (lookup.hallHint && /\d$/.test(lookup.hallHint)));
    const scope = strictHall ? preferred : eligibleHalls;
    const matches = matchHalls(index, scope, code);
    if (!matches.size) continue;
    const hits = [...matches.values()];
    if (hits.length === 1) return hits[0];
    const narrowed = hits.filter(hit => preferred.includes(hit.hall));
    return narrowed.length === 1 ? narrowed[0] : null;
  }
  return null;
}

export async function resolveProposalCatalogBooth(
  scope: TaskManagementScope, proposal: CopilotProposal, signal: AbortSignal, catalogs?: Map<string, TaskEntryCatalog>,
) {
  const resolvedDay = proposal.eventDay?.trim() || proposal.boothMatch?.eventDay?.trim() || undefined;
  if (!resolvedDay && proposal.boothMatch?.boothId) {
    const meta = await loadTaskEntryBoothMeta(scope, proposal.boothMatch.boothId, signal);
    if (meta?.mapId) {
      const catalog = await loadTaskEntryCatalog(scope, signal, { activeDay: meta.day ?? undefined, mapIds: new Set([meta.mapId]), loadAllDays: false });
      const resolved = findCatalogBoothForProposal(catalog, { ...proposal, eventDay: proposal.eventDay ?? meta.day });
      if (resolved) return { catalog, resolved };
    }
  }
  const key = JSON.stringify([scope.teamId, scope.eventId, resolvedDay]);
  let catalog = catalogs?.get(key) ?? await loadTaskEntryCatalog(scope, signal, { ...(resolvedDay ? { activeDay: resolvedDay } : {}), loadAllDays: false });
  catalogs?.set(key, catalog);
  if (resolvedDay) return { catalog, resolved: findCatalogBoothForProposal(catalog, { ...proposal, eventDay: resolvedDay }) };
  const hydrate = async (halls: readonly TaskEntryHall[]) => {
    for (const day of new Set(halls.filter(h => h.boothsLoaded === false).map(h => h.day))) {
      catalog = await ensureDayBoothDictionariesLoaded(catalog, scope, day, signal);
      catalogs?.set(key, catalog);
    }
  };
  const rawCode = proposal.boothCode?.trim() ?? '';
  const lookup = cleanTaskEntryBoothLookup(rawCode);
  const hint = proposal.hallName?.trim() || lookup.hallHint;
  const hintHalls = hint ? catalog.halls.filter(h => matchesHall(h, hint)) : [];
  await hydrate(hintHalls);
  if (hint && hintHalls.length) {
    const halls = catalog.halls.filter(h => h.boothsLoaded !== false && h.booths.length && matchesHall(h, hint));
    for (const code of new Set([rawCode, lookup.cleanedCode])) {
      const matches = matchHalls(catalogLookupIndex(catalog), halls, code);
      if (matches.size) return { catalog, resolved: matches.size === 1 ? [...matches.values()][0] : null };
    }
    // A numbered hall cannot be a literal booth prefix. Bare 東/西/南 can.
    if (lookup.strippedCode && /\d$/.test(lookup.hallHint ?? '')) {
      const matches = matchHalls(catalogLookupIndex(catalog), halls, lookup.strippedCode);
      return { catalog, resolved: matches.size === 1 ? [...matches.values()][0] : null };
    }
  }
  await hydrate(catalog.halls);
  return { catalog, resolved: findCatalogBoothForProposal(catalog, proposal) };
}
