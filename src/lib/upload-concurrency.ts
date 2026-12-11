export const UPLOAD_IMAGE_CONCURRENCY = 3;

/**
 * Runs async `worker` across `items` with a strict upper bound on concurrent workers while
 * preserving exact output ordering. Stops scheduling new items on the first error or abort while
 * letting already-started sibling workers settle cleanly.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  signal?.throwIfAborted();
  if (!items.length) return [];
  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown;

  async function runWorker() {
    while (!failed && !signal?.aborted) {
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index], index);
      } catch (cause) {
        if (!failed) {
          failed = true;
          firstError = cause;
        }
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, runWorker));
  signal?.throwIfAborted();
  if (failed) throw firstError;
  return results;
}
