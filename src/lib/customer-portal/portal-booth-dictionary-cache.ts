import { Dexie, type Table } from 'dexie';
import { BOOTH_PREFIX_CHAR_CLASS, normalizeBoothCodeInput } from '../../domain/booths.ts';
import type { NumberingRule } from '../../domain/types.ts';
import { taskEntryBoothCandidates } from '../task-entry-booth.ts';
import { CustomerPortalAccessError } from './errors.ts';
import { asRecord, isNonNegativeSafeInt } from './codec.ts';
import type {
  CustomerPortalCatalog, CustomerPortalCatalogBooth, CustomerPortalCatalogHall,
  CustomerPortalSparseHall, PortalBoothDictionaryEntry,
} from './types.ts';

type Entry = PortalBoothDictionaryEntry;
type Booth = CustomerPortalCatalogBooth;
type Version = Pick<Entry, 'mapId' | 'templateVersionId'> & Pick<CustomerPortalSparseHall, 'boothCount' | 'activeBooths'>;
const invalid = '摊位字典资料无法识别，请刷新页面重试。';

export class PortalDictionaryMismatch extends Error {
  constructor() { super('展厅地图已更新，请刷新页面重试。'); }
}

export function decodePortalBoothDictionary(value: unknown): Entry[] {
  if (!Array.isArray(value)) throw new Error(invalid);
  const maps = new Set<string>();
  return value.map((item): Entry => {
    const { mapId, templateVersionId, booths } = asRecord(item, invalid);
    if (typeof mapId !== 'string' || !mapId || maps.has(mapId)
      || typeof templateVersionId !== 'string' || !templateVersionId || !Array.isArray(booths)) throw new Error(invalid);
    maps.add(mapId);
    const seen = new Set<string>();
    const tuples = booths.map((tuple): Entry['booths'][number] => {
      if (!Array.isArray(tuple) || tuple.length !== 6) throw new Error(invalid);
      const [id, code, prefix, number, suffix, cellId] = tuple;
      if (typeof id !== 'string' || !id || seen.has(id) || typeof code !== 'string' || !code
        || typeof prefix !== 'string' || !isNonNegativeSafeInt(number)
        || typeof suffix !== 'string' || typeof cellId !== 'string') throw new Error(invalid);
      seen.add(id);
      return [id, code, prefix, number, suffix, cellId];
    });
    return { mapId, templateVersionId, booths: tuples };
  });
}

function matches(entry: Entry | undefined, hall: Pick<CustomerPortalSparseHall, keyof Version>): entry is Entry {
  if (!entry || entry.mapId !== hall.mapId || entry.templateVersionId !== hall.templateVersionId
    || entry.booths.length !== hall.boothCount) return false;
  // A matching count alone cannot guarantee the active overlay can be applied.
  // Reject missing IDs before either cache accepts the dictionary.
  if (!hall.activeBooths.length) return true;
  const { positions } = layoutFor(staticRows(entry));
  return hall.activeBooths.every(booth => positions.has(booth.id));
}

// Only immutable map data crosses the persistence boundary. No link, token or active metadata.
let store: Table<Entry, [string, string]> | undefined;
function persistentStore() {
  try {
    if (!store && typeof indexedDB !== 'undefined') {
      const db = new Dexie('sokubuy.portal-booth-dictionary.v1');
      db.version(1).stores({ maps: '[mapId+templateVersionId],mapId' });
      store = db.table('maps');
    }
    return store;
  } catch { return undefined; }
}

const hot = new Map<string, Entry>();
const pending = new Map<string, Promise<Map<string, Entry>>>();

export async function clearPortalBoothDictionaryCacheForTests() {
  hot.clear();
  pending.clear();
  await persistentStore()?.clear();
}

async function loadBatch(versions: Version[], fetchMaps: (ids: string[]) => Promise<unknown>) {
  const table = persistentStore();
  const result = new Map<string, Entry>();
  if (table) {
    try {
      const stored = await table.bulkGet(versions.map(v => [v.mapId, v.templateVersionId]));
      stored.forEach((row, i) => {
        if (!row) return;
        try {
          const [entry] = decodePortalBoothDictionary([row]);
          if (matches(entry, versions[i])) result.set(entry.mapId, entry);
        } catch { /* A malformed local row is a cache miss. */ }
      });
    } catch { /* IndexedDB blocked or unavailable. */ }
  }
  const missing = versions.filter(v => !result.has(v.mapId));
  if (missing.length) {
    const ids = missing.map(v => v.mapId);
    const fetched = new Map(decodePortalBoothDictionary(await fetchMaps(ids)).map(entry => [entry.mapId, entry]));
    // One hall can change mid-request. Retain the other verified maps so the
    // retry only needs the mismatched hall. Never store unrequested rows.
    const entries: Entry[] = [];
    for (const version of missing) {
      const entry = fetched.get(version.mapId);
      if (matches(entry, version)) entries.push(entry);
    }
    if (table) {
      try {
        await table.db.transaction('rw', table, async () => {
          await table.where('mapId').anyOf(ids).delete();
          if (entries.length) await table.bulkPut(entries);
        });
      } catch { /* Keep the page cache usable even after quota errors. */ }
    }
    for (const entry of entries) result.set(entry.mapId, entry);
  }
  // Build static search data before React renders. Yield between halls on a
  // cold load so the UI stays responsive while a large batch is indexed.
  let start = performance.now();
  for (const entry of result.values()) {
    if (typeof window !== 'undefined' && performance.now() - start > 10) {
      await new Promise(resolve => setTimeout(resolve, 0));
      start = performance.now();
    }
    const base = staticRows(entry);
    layoutFor(base).search ??= buildSearch(base);
    hot.set(entry.mapId, entry);
  }
  return result;
}

export async function loadPortalBoothDictionaries(
  halls: readonly (CustomerPortalSparseHall | CustomerPortalCatalogHall)[],
  fetchMaps: (ids: string[]) => Promise<unknown>,
): Promise<Map<string, Entry>> {
  const result = new Map<string, Entry>();
  const missing: Version[] = [];
  const waits: Promise<void>[] = [];
  const seen = new Set<string>();
  for (const hall of halls) {
    if (!('activeBooths' in hall) || !hall.mapId || !hall.templateVersionId) continue;
    const { mapId, templateVersionId, boothCount, activeBooths } = hall;
    if (seen.has(mapId)) continue;
    seen.add(mapId);
    const cached = hot.get(mapId);
    if (matches(cached, hall)) {
      result.set(mapId, cached);
      continue;
    }
    hot.delete(mapId);
    const flight = pending.get(mapId);
    if (!flight) {
      missing.push({ mapId, templateVersionId, boothCount, activeBooths });
    } else {
      waits.push(flight.then(entries => {
        const entry = entries.get(mapId);
        if (!matches(entry, hall)) throw new PortalDictionaryMismatch();
        result.set(mapId, entry);
      }, cause => {
        // A shared RPC authenticates the caller that started it. A waiting
        // link must confirm its own access before invalidating its session.
        if (cause instanceof CustomerPortalAccessError) throw new PortalDictionaryMismatch();
        throw cause;
      }));
    }
  }
  if (missing.length) {
    // Reserve all missing maps before the first await, including during a cold IndexedDB read.
    const batch = loadBatch(missing, fetchMaps).finally(() => {
      for (const { mapId } of missing) {
        if (pending.get(mapId) === batch) pending.delete(mapId);
      }
    });
    for (const version of missing) pending.set(version.mapId, batch);
    waits.push(batch.then(entries => {
      if (entries.size !== missing.length) throw new PortalDictionaryMismatch();
      for (const [mapId, entry] of entries) result.set(mapId, entry);
    }));
  }
  await Promise.all(waits);
  return result;
}

// Positions, not active booth objects, are reusable across snapshots.
type Layout = {
  positions: Map<string, number>;
  prefixes: number[];
  search?: ReturnType<typeof buildSearch>;
};
const layouts = new WeakMap<readonly Booth[], Layout>();
const emptyRows = new WeakMap<Entry, Booth[]>();
const overlays = new WeakMap<readonly Booth[], readonly Booth[]>();
const emptyLayout: Layout = { positions: new Map(), prefixes: [] };

function layoutFor(rows: readonly Booth[]) {
  if (!rows.length) return emptyLayout;
  let layout = layouts.get(rows);
  if (!layout) {
    const positions = new Map<string, number>();
    const prefixes = new Map<string, number>();
    rows.forEach(({ id, prefix }, i) => {
      positions.set(id, i);
      if (!prefixes.has(prefix)) prefixes.set(prefix, i);
    });
    layout = { positions, prefixes: [...prefixes.values()] };
    layouts.set(rows, layout);
  }
  return layout;
}

function staticRows(entry: Entry): Booth[] {
  let base = emptyRows.get(entry);
  if (!base) {
    const products: never[] = [];
    Object.freeze(products);
    base = entry.booths.map(([id, code, prefix, number, suffix, cellId]) => Object.freeze({
      id, code, prefix, number, suffix, cellId, hasIndependentTasks: false,
      boothName: null, boothInfoUrl: null, hasCatalogImages: false, existingProducts: products,
    }));
    emptyRows.set(entry, base);
    overlays.set(base, []);
    Object.freeze(base);
  }
  return base;
}

export function restorePortalBooths(hall: CustomerPortalSparseHall, entry: Entry | undefined): Booth[] {
  if (!matches(entry, hall)) throw new PortalDictionaryMismatch();
  const base = staticRows(entry);
  if (!hall.activeBooths.length) return base;
  const layout = layoutFor(base);
  const rows = base.slice();
  const active = hall.activeBooths.map(meta => {
    const position = layout.positions.get(meta.id);
    if (position === undefined) throw new PortalDictionaryMismatch();
    const booth = { ...base[position], ...meta };
    rows[position] = booth;
    return booth;
  });
  layouts.set(rows, layout);
  overlays.set(rows, active);
  return rows;
}

const suggestionLimit = 80; // TaskEntryCombobox displays the first 80 in publication order.
const singleCode = new RegExp('^([' + BOOTH_PREFIX_CHAR_CLASS + ']+)-?([0-9]+)([a-z]?)$', 'u');
const leadingNumber = new RegExp('^([' + BOOTH_PREFIX_CHAR_CLASS + ']+)-?([0-9]+)', 'u');

function append(index: Map<string, number[]>, key: string, i: number, limit = Infinity) {
  const bucket = index.get(key);
  if (!bucket) index.set(key, [i]);
  else if (bucket.length < limit && bucket.at(-1) !== i) bucket.push(i);
}

function buildSearch(rows: readonly Booth[]) {
  const exact = new Map<string, number[]>();
  const numbers = new Map<string, number[]>();
  const contains = new Map<string, number[]>();
  let width = Infinity;
  rows.forEach((row, i) => {
    const code = normalizeBoothCodeInput(row.code);
    append(exact, code, i);
    append(numbers, row.prefix + ':' + row.number, i);
    const digits = singleCode.exec(row.code)?.[2];
    if (digits) width = Math.min(width, digits.length);
    const compact = code.replace('-', '');
    for (let start = 0; start < compact.length; start++) {
      for (let end = start + 1; end <= compact.length; end++) {
        append(contains, compact.slice(start, end), i, suggestionLimit);
      }
    }
  });
  return { exact, numbers, contains, width: Number.isFinite(width) ? width : 2 };
}

function buildBoothIndex(rows: readonly Booth[]) {
  const layout = layoutFor(rows);
  const search = layout.search ??= buildSearch(rows);
  const byJoinedCode = new Map<string, Booth>();
  for (const row of overlays.get(rows) ?? rows) {
    if (row.joinedBooth) byJoinedCode.set(normalizeBoothCodeInput(row.joinedBooth.code), row);
  }
  function byId(id: string) {
    const position = layout.positions.get(id);
    return position === undefined ? undefined : rows[position];
  }
  function rule(numbering?: NumberingRule): NumberingRule {
    return numbering ?? { format: 'hyphenated', numberWidth: search.width };
  }
  // Narrow to the only possible whole numbers and split pairs. Delegate ambiguity,
  // padding, suffix and same-cell rules to the shared parser on this small set.
  function shortlist(code: string, includeSuggestions = false) {
    const positions = new Set(search.exact.get(code));
    if (includeSuggestions && !positions.size) {
      for (const i of search.contains.get(code.replace('-', '')) ?? []) positions.add(i);
    }
    const parsed = leadingNumber.exec(code);
    if (parsed) {
      const [, prefix, digits] = parsed;
      const add = (value: string) => {
        for (const i of search.numbers.get(prefix + ':' + Number(value)) ?? []) positions.add(i);
      };
      add(digits);
      const second = /[0-9]+$/u.exec(code.slice(parsed[0].length));
      if (second) add(second[0]);
      if (parsed[0] === code && digits.length <= 32) {
        for (let k = Math.floor(digits.length / 2); k <= Math.ceil(digits.length / 2); k++) {
          add(digits.slice(0, k));
          add(digits.slice(k));
        }
      }
    }
    return [...positions].sort((a, b) => a - b).map(i => rows[i]);
  }
  function candidates(query: string, numbering?: NumberingRule): ReturnType<typeof taskEntryBoothCandidates> {
    const code = normalizeBoothCodeInput(query);
    if (!code) return { suggestions: rows.slice(0, suggestionLimit) };
    const compact = code.replace('-', '');
    if (!compact) return { suggestions: rows.slice(0, suggestionLimit) };
    if (!leadingNumber.test(code) && !search.exact.has(code)) {
      return { suggestions: (search.contains.get(compact) ?? []).map(i => rows[i]) };
    }
    const result = taskEntryBoothCandidates(shortlist(code, true), code, rule(numbering));
    return { ...result, suggestions: result.suggestions.slice(0, suggestionLimit) };
  }
  function forAi(query: string, ids: readonly string[]) {
    const code = normalizeBoothCodeInput(query);
    const selected = new Set(shortlist(code));
    const add = (id: string) => {
      const row = byId(id);
      if (row) selected.add(row);
    };
    const joined = byJoinedCode.get(code);
    if (joined) selected.add(joined);
    for (const id of ids) add(id);
    for (const row of selected) row.joinedBooth?.boothIds.forEach(add);
    return [...selected].sort((a, b) => layout.positions.get(a.id)! - layout.positions.get(b.id)!);
  }
  return { byId, candidates, forAi, rule };
}

const indexes = new WeakMap<readonly Booth[], ReturnType<typeof buildBoothIndex>>();
export function portalBoothIndex(rows: readonly Booth[]) {
  let index = indexes.get(rows);
  if (!index) {
    index = buildBoothIndex(rows);
    indexes.set(rows, index);
  }
  return index;
}

// The same physical hall can occur on multiple days. Cache only offsets, never
// active records, in the cross-poll lookup. A changed map invalidates the offsets.
const locations = new WeakMap<Layout, { layouts: Layout[]; hallById: Map<string, number> }>();
export function portalCatalogIndex(catalog: CustomerPortalCatalog, frozenDays: readonly (string | null)[]) {
  const halls = catalog.halls;
  const current = halls.map(h => layoutFor(h.booths));
  const anchor = current.find(layout => layout !== emptyLayout);
  let physical = anchor && locations.get(anchor);
  if (!physical || current.length !== physical.layouts.length || current.some((layout, i) => layout !== physical!.layouts[i])) {
    const hallById = new Map<string, number>();
    current.forEach((layout, i) => {
      for (const id of layout.positions.keys()) hallById.set(id, i);
    });
    physical = { layouts: current, hallById };
    if (anchor) locations.set(anchor, physical);
  }
  const joined = new Map<string, Booth>();
  const byDay = new Map<string | null, CustomerPortalCatalogHall[]>();
  const byHall = new Map<string, CustomerPortalCatalogHall>();
  const usable: CustomerPortalCatalogHall[] = [];
  const frozen = new Set(frozenDays);
  const hallKey = (id: string, day?: string | null) => JSON.stringify([id, day ?? null]);
  for (const hall of halls) {
    for (const row of overlays.get(hall.booths) ?? hall.booths) {
      if (row.joinedBooth) joined.set(row.joinedBooth.id, row);
    }
    const hasBoothsOrDeferred = hall.booths.length > 0 || (hall.boothsLoaded === false && (hall.boothCount ?? 0) > 0);
    if (!hall.canAdd || !hasBoothsOrDeferred || frozen.has(hall.day)) continue;
    usable.push(hall);
    if (!byDay.has(hall.day)) byDay.set(hall.day, []);
    byDay.get(hall.day)!.push(hall);
    if (!byHall.has(hall.id)) byHall.set(hall.id, hall);
    byHall.set(hallKey(hall.id, hall.day), hall);
  }
  function locate(id: string) {
    const i = physical!.hallById.get(id);
    if (i === undefined) return;
    const hall = halls[i];
    return { hall, booth: hall.booths[current[i].positions.get(id)!] };
  }
  function usableHall(id?: string, day?: string | null) {
    return id ? byHall.get(day === undefined ? id : hallKey(id, day)) : undefined;
  }
  // The desktop and mobile groupers only need task locations and one row per
  // displayed prefix. Passing the entire map would rescan it on each render.
  function forTasks(ids: Iterable<string>) {
    const selected = current.map(layout => new Set(layout.prefixes));
    for (const id of ids) {
      const i = physical!.hallById.get(id);
      if (i !== undefined) selected[i].add(current[i].positions.get(id)!);
    }
    return { ...catalog, customers: [], halls: halls.map((hall, i) => ({
      ...hall, booths: [...selected[i]].map(pos => hall.booths[pos]),
    })) };
  }
  // Keep every eligible hall for the adapter's day/name ambiguity checks but
  // pass only plausible code/ID matches and their joined partners.
  function forAi(code?: string | null, boothId?: string | null, partnerId?: string | null) {
    const ids = [boothId, partnerId, partnerId && joined.get(partnerId)?.id].filter((id): id is string => !!id);
    const subset = usable.map(hall => {
      const index = portalBoothIndex(hall.booths);
      return { ...hall, numbering: index.rule(hall.numbering), booths: index.forAi(code ?? '', ids) };
    });
    return { ...catalog, halls: subset };
  }
  return { usable, byDay, usableHall, locate, joined, forTasks, forAi };
}
