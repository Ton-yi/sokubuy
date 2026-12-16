import { useEffect, useRef, useState } from 'react';

function canCreateObjectUrl(): boolean {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
}

/** Preview URL for one local file. Revoked when the file changes or the component unmounts. */
export function useObjectUrl(file: Blob | null | undefined): string | undefined {
  const [entry, setEntry] = useState<{ file: Blob; url: string }>();
  useEffect(() => {
    if (!file || !canCreateObjectUrl()) { setEntry(undefined); return; }
    const url = URL.createObjectURL(file);
    setEntry({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return entry && entry.file === file ? entry.url : undefined;
}

/**
 * Preview URLs for local draft files keyed by a stable item id. Each URL is created once per
 * id and revoked as soon as the id leaves the list, plus once more on unmount.
 */
export function useObjectUrls(entries: readonly { id: string; file: Blob }[]): ReadonlyMap<string, string> {
  const cache = useRef(new Map<string, { file: Blob; url: string }>());
  const [, setVersion] = useState(0);
  const signature = entries.map(entry => entry.id).join('\u0001');
  const latest = useRef(entries);
  latest.current = entries;

  useEffect(() => {
    if (!canCreateObjectUrl()) return;
    const current = cache.current;
    const wanted = new Map(latest.current.map(entry => [entry.id, entry.file] as const));
    let changed = false;
    for (const [id, hit] of current) {
      if (wanted.get(id) !== hit.file) { URL.revokeObjectURL(hit.url); current.delete(id); changed = true; }
    }
    for (const [id, file] of wanted) {
      if (!current.has(id)) { current.set(id, { file, url: URL.createObjectURL(file) }); changed = true; }
    }
    if (changed) setVersion(v => v + 1);
  }, [signature]);

  useEffect(() => () => {
    for (const hit of cache.current.values()) URL.revokeObjectURL(hit.url);
    cache.current.clear();
  }, []);

  const result = new Map<string, string>();
  for (const entry of entries) {
    const hit = cache.current.get(entry.id);
    if (hit && hit.file === entry.file) result.set(entry.id, hit.url);
  }
  return result;
}
