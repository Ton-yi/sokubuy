import Dexie, { type Table } from 'dexie';

export type BoothTuple = [id: string, code: string, prefix: string, number: number, suffix: string, cellId: string];
export type BoothDictionaryEntry = { mapId: string; templateVersionId: string; booths: BoothTuple[] };
export type DictionaryRequest = { mapId: string; templateVersionId: string; boothCount: number };
export class DictionaryMismatch extends Error {}

// Only static coordinates belong here. Names, tasks, images and customer data are scoped to each RPC.
const hot = new Map<string, BoothDictionaryEntry>();
const desired = new Map<string, DictionaryRequest>();
const pending = new Map<string, Promise<BoothDictionaryEntry>>();
let table: Table<BoothDictionaryEntry, string> | undefined;
let memoryOnly = false;

async function storage<T>(run: (store: Table<BoothDictionaryEntry, string>) => Promise<T>) {
  if (memoryOnly) return;
  try {
    if (!globalThis.indexedDB) return;
    if (!table) {
      const db = new Dexie('sokubuy.map-booth-dictionary.v1');
      db.version(1).stores({ dictionaries: 'mapId' });
      table = db.table('dictionaries');
    }
    return await run(table);
  } catch {
    // Blocked IndexedDB and quota failures must not prevent ordering.
    memoryOnly = true;
  }
}

export async function resetBoothDictionaryCache() {
  hot.clear();
  pending.clear();
  desired.clear();
  memoryOnly = false;
  await storage(store => store.clear());
}

export function boothDictionaryVersions() {
  return new Map([...hot].map(([id, value]) => [id, value.templateVersionId]));
}

export function peekHotBoothDictionary(mapId: string, templateVersionId: string): BoothDictionaryEntry | undefined {
  const entry = hot.get(mapId);
  return entry && entry.templateVersionId === templateVersionId ? entry : undefined;
}

function matches(value: BoothDictionaryEntry | undefined, request: DictionaryRequest): value is BoothDictionaryEntry {
  return value?.mapId === request.mapId && value.templateVersionId === request.templateVersionId
    && Array.isArray(value.booths) && value.booths.length === request.boothCount;
}

function validTuples(entry: BoothDictionaryEntry) {
  const ids = new Set<string>();
  for (const row of entry.booths) {
    if (!Array.isArray(row) || row.length !== 6 || typeof row[0] !== 'string' || ids.has(row[0])
      || typeof row[1] !== 'string' || typeof row[2] !== 'string' || !Number.isSafeInteger(row[3])
      || typeof row[4] !== 'string' || typeof row[5] !== 'string') return false;
    ids.add(row[0]);
  }
  return true;
}

export async function discardBoothDictionary(mapId: string) {
  hot.delete(mapId);
  desired.delete(mapId);
  await storage(store => store.delete(mapId));
}

async function readColdBatch(
  requests: DictionaryRequest[], signal: AbortSignal,
  fetchBatch: (ids: string[]) => Promise<BoothDictionaryEntry[]>,
) {
  const stored = await storage(store => store.bulkGet(requests.map(r => r.mapId)));
  signal.throwIfAborted();
  const result = new Map<string, BoothDictionaryEntry>();
  const missing: DictionaryRequest[] = [];
  const stale: string[] = [];
  const current = (request: DictionaryRequest) => desired.get(request.mapId) === request;
  for (const [i, request] of requests.entries()) {
    const entry = stored?.[i];
    if (matches(entry, request) && validTuples(entry)) {
      result.set(request.mapId, entry);
      if (current(request)) hot.set(request.mapId, entry);
    } else {
      if (entry && current(request)) stale.push(request.mapId);
      missing.push(request);
    }
  }
  if (!missing.length) return result;
  if (stale.length) await storage(store => store.bulkDelete(stale));
  const values = await fetchBatch(missing.map(r => r.mapId));
  signal.throwIfAborted();
  const fetched = new Map(values.map(value => [value?.mapId, value]));
  const writes: BoothDictionaryEntry[] = [];
  for (const request of missing) {
    const value = fetched.get(request.mapId);
    if (!matches(value, request) || !validTuples(value)) throw new DictionaryMismatch();
    result.set(request.mapId, value);
    // A slower, older request may still supply its own reader, but must never
    // overwrite a newer map version in either cache.
    if (current(request)) writes.push(value);
  }
  for (const value of writes) hot.set(value.mapId, value);
  // mapId is the primary key. A replacement cannot leave older versions behind.
  if (writes.length) await storage(store => store.bulkPut(writes));
  return result;
}

export async function loadBoothDictionaries(
  requests: DictionaryRequest[], scope: string, signal: AbortSignal,
  fetchBatch: (ids: string[]) => Promise<BoothDictionaryEntry[]>,
  retrySharedAbort = true,
): Promise<Map<string, BoothDictionaryEntry>> {
  signal.throwIfAborted();
  const result = new Map<string, BoothDictionaryEntry>();
  const cold: DictionaryRequest[] = [];
  const waiting = new Map<string, Promise<BoothDictionaryEntry>>();
  const key = (r: DictionaryRequest) => JSON.stringify([scope, r.mapId, r.templateVersionId, r.boothCount]);
  for (const request of requests) {
    const { mapId } = request;
    const cached = hot.get(mapId);
    if (matches(cached, request)) {
      result.set(mapId, cached);
      continue;
    }
    const flight = pending.get(key(request));
    if (flight) waiting.set(mapId, flight);
    else {
      hot.delete(mapId);
      desired.set(mapId, request);
      cold.push(request);
    }
  }

  const sharing = waiting.size > 0;
  if (cold.length) {
    // Install per-map flights before awaiting IndexedDB, including for overlapping batches.
    const batch = readColdBatch(cold, signal, fetchBatch);
    for (const request of cold) {
      const id = key(request);
      const flight = batch.then(entries => entries.get(request.mapId)!).finally(() => {
        if (pending.get(id) === flight) pending.delete(id);
        if (desired.get(request.mapId) === request) desired.delete(request.mapId);
      });
      pending.set(id, flight);
      waiting.set(request.mapId, flight);
    }
  }
  try {
    await Promise.all([...waiting].map(async ([id, flight]) => result.set(id, await flight)));
  } catch (cause) {
    // Another component may have unmounted while we shared its request.
    if (sharing && retrySharedAbort && !signal.aborted && cause instanceof Error && cause.name === 'AbortError') {
      return loadBoothDictionaries(requests, scope, signal, fetchBatch, false);
    }
    throw cause;
  }
  signal.throwIfAborted();
  return result;
}
