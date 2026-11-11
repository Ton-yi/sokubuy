type Refresh = (signal: AbortSignal) => Promise<void>;

export function createFieldRefresh(read: Refresh) {
  let active: { request: AbortController; done: Promise<void> } | undefined;
  let queued: Promise<void> | undefined;
  let generation = 0;

  function refresh(): Promise<void> {
    if (queued) return queued;
    if (active) {
      const currentGeneration = generation;
      const runNext = () => {
        if (currentGeneration !== generation) return;
        queued = undefined;
        return refresh();
      };
      queued = active.done.then(runNext, runNext);
      return queued;
    }
    const request = new AbortController();
    const done = Promise.resolve().then(() => {
      if (!request.signal.aborted) return read(request.signal);
    }).finally(() => {
      if (active?.request === request) active = undefined;
    });
    active = { request, done };
    return done;
  }

  return {
    refresh,
    stop() {
      generation++;
      active?.request.abort();
      active = undefined;
      queued = undefined;
    },
  };
}
