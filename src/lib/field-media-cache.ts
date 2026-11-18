import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';
import type { FieldPhoto } from './field-photos.ts';

type Entry<T> = { expires: number; value?: T; pending?: Promise<T | undefined> };

/** Reuse only successful values while their storage signatures still have time to live. */
export class FieldMediaCache<T> {
  private entries = new Map<string, Entry<T>>();
  private readonly lifetime: number;
  private readonly capacity: number;

  constructor(lifetime: number, capacity: number) {
    this.lifetime = lifetime;
    this.capacity = capacity;
  }

  peek(key: string) {
    const entry = this.entries.get(key);
    return entry && entry.expires > Date.now() ? entry.value : undefined;
  }

  forget(keys: readonly string[]) {
    for (const key of keys) this.entries.delete(key);
  }

  async read(keys: readonly string[], fetch: (missing: string[], signal: AbortSignal) => Promise<Map<string,T>>) {
    const unique = [...new Set(keys)];
    const now = Date.now();
    const missing = unique.filter(key => {
      const entry = this.entries.get(key);
      return !entry || entry.expires <= now;
    });
    if (missing.length) {
      const batch = withFieldRequestDeadline(new AbortController().signal, signal => fetch(missing, signal));
      for (const key of missing) {
        const entry: Entry<T> = { expires: now + this.lifetime };
        entry.pending = batch.then(values => {
          const value = values.get(key);
          if (value !== undefined) entry.value = value;
          return value;
        }).finally(() => {
          entry.pending = undefined;
          if (entry.value === undefined && this.entries.get(key) === entry) this.entries.delete(key);
        });
        this.entries.delete(key);
        this.entries.set(key, entry);
      }
    }
    // Capture promises before eviction so even an unusually large gallery can finish.
    const result = unique.map(async key => {
      const entry = this.entries.get(key);
      return [key, await (entry?.pending ?? entry?.value)] as const;
    });
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
    return new Map((await Promise.all(result)).flatMap(([key,value]) => value === undefined ? [] : [[key,value] as const]));
  }
}

type Scope = { client: SupabaseClient; teamId: string; eventId: string; userId: string };
type Media = { urls: FieldMediaCache<string>; albums: FieldMediaCache<FieldPhoto[]> };
const scopes = new WeakMap<SupabaseClient, Map<string, Media>>();
const scopeKey = (scope: Scope) => JSON.stringify([scope.userId, scope.teamId, scope.eventId]);

export function fieldMediaCache(scope: Scope) {
  let byScope = scopes.get(scope.client);
  if (!byScope) { byScope = new Map(); scopes.set(scope.client, byScope); }
  const key = scopeKey(scope);
  let cache = byScope.get(key);
  if (!cache) {
    cache = { urls: new FieldMediaCache<string>(80_000, 384), albums: new FieldMediaCache<FieldPhoto[]>(40_000, 64) };
    byScope.set(key, cache);
  }
  return cache;
}

export function clearFieldMediaCache(scope: Scope) {
  scopes.get(scope.client)?.delete(scopeKey(scope));
}
