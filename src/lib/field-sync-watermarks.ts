import type { SupabaseClient } from '@supabase/supabase-js';
import { mapRequestBearer } from './map-request-auth.ts';

export type FieldSyncWatermarks = {
  event_revision: number;
  schedule_revision: number;
  field_data_watermark: string;
  marks_watermark: string;
  routes_watermark: string;
  deferrals_watermark: string;
};

export type FieldSyncWatermarksFetchResult =
  | { status: 'ok'; watermarks: FieldSyncWatermarks }
  | { status: 'access_lost' }
  | { status: 'unsupported' }
  | { status: 'error'; error: unknown };

export type FieldSyncWatermarkDiff = {
  fieldDataChanged: boolean;
  marksChanged: boolean;
  routesChanged: boolean;
  deferralsChanged: boolean;
  anyChanged: boolean;
};

export type FieldSyncTriggerKind = 'poll' | 'realtime' | 'local_mutation' | 'manual';

export const ALL_FIELD_SYNC_CHANGED: Readonly<FieldSyncWatermarkDiff> = Object.freeze({
  fieldDataChanged: true,
  marksChanged: true,
  routesChanged: true,
  deferralsChanged: true,
  anyChanged: true,
});

const NO_FIELD_SYNC_CHANGED: Readonly<FieldSyncWatermarkDiff> = Object.freeze({
  fieldDataChanged: false,
  marksChanged: false,
  routesChanged: false,
  deferralsChanged: false,
  anyChanged: false,
});

function walkErrorChain(root: unknown, predicate: (node: Record<string, unknown>, raw: object) => boolean): boolean {
  const seen = new Set<object>();
  const queue: unknown[] = [root];
  let steps = 0;
  while (queue.length > 0 && steps < 16) {
    steps++;
    const current = queue.shift();
    if (!current || typeof current !== 'object') continue;
    if (seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    if (predicate(record, current)) return true;
    if ('cause' in record && record.cause !== undefined) queue.push(record.cause);
    if ('error' in record && record.error !== undefined && typeof record.error === 'object') queue.push(record.error);
    if ('originalError' in record && record.originalError !== undefined) queue.push(record.originalError);
  }
  return false;
}

function normalizedErrorCode(record: Record<string, unknown>): string | undefined {
  const raw = typeof record.code === 'string'
    ? record.code
    : typeof record.error_code === 'string'
      ? record.error_code
      : undefined;
  return raw?.trim();
}

export function isAccessDeniedError(error: unknown): boolean {
  return walkErrorChain(error, (record, raw) => {
    if (record.accessLost === true) return true;
    const ctorName = typeof raw.constructor?.name === 'string' ? raw.constructor.name : '';
    const errName = typeof record.name === 'string' ? record.name : '';
    if (
      errName === 'FieldMapUnavailableError'
      || errName === 'FieldReadAccessError'
      || ctorName === 'FieldMapUnavailableError'
      || ctorName === 'FieldReadAccessError'
    ) {
      return true;
    }
    const code = normalizedErrorCode(record)?.toLowerCase();
    if (code === '42501' || code === 'insufficient_privilege') return true;
    if (typeof record.error === 'string' && record.error.trim().toLowerCase() === 'insufficient_privilege') return true;
    if (typeof record.message === 'string' && /\binsufficient_privilege\b/i.test(record.message)) return true;
    return false;
  });
}

export const isAccessLostError = isAccessDeniedError;

export function isSessionAccountChangedError(error: unknown): boolean {
  return error instanceof Error && /登录账号已变化|请选择有效的登录账号/.test(error.message);
}

export function isWatermarkRpcMissingError(error: unknown): boolean {
  return walkErrorChain(error, record => {
    const code = normalizedErrorCode(record)?.toUpperCase();
    if (code === '42883' || code === 'PGRST202') return true;
    if (
      typeof record.message === 'string'
      && /\bget_field_sync_watermarks\b/i.test(record.message)
      && /schema cache|could not find|does not exist|not found|missing/i.test(record.message)
    ) {
      return true;
    }
    return false;
  });
}

function parseNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function parseWatermarkString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function parseFieldSyncWatermarks(raw: unknown): FieldSyncWatermarks | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const eventRevision = parseNonNegativeInt(row.event_revision);
  const scheduleRevision = parseNonNegativeInt(row.schedule_revision);
  const fieldData = parseWatermarkString(row.field_data_watermark);
  const marks = parseWatermarkString(row.marks_watermark);
  const routes = parseWatermarkString(row.routes_watermark);
  const deferrals = parseWatermarkString(row.deferrals_watermark);
  if (
    eventRevision === null
    || scheduleRevision === null
    || fieldData === null
    || marks === null
    || routes === null
    || deferrals === null
  ) {
    return null;
  }
  return {
    event_revision: eventRevision,
    schedule_revision: scheduleRevision,
    field_data_watermark: fieldData,
    marks_watermark: marks,
    routes_watermark: routes,
    deferrals_watermark: deferrals,
  };
}

export async function fetchFieldSyncWatermarks(
  client: SupabaseClient,
  teamId: string,
  eventId: string,
  signal?: AbortSignal,
  expectedUserId?: string,
): Promise<FieldSyncWatermarksFetchResult> {
  if (signal?.aborted) {
    return { status: 'error', error: signal.reason ?? new Error('Aborted') };
  }
  try {
    const bearer = expectedUserId ? await mapRequestBearer(client, expectedUserId, signal) : undefined;
    let request = client.rpc('get_field_sync_watermarks', {
      p_team_id: teamId,
      p_event_id: eventId,
    });
    if (bearer) request = request.setHeader('Authorization', bearer);
    if (signal) request = request.abortSignal(signal);
    const { data, error } = await request;
    if (expectedUserId) await mapRequestBearer(client, expectedUserId, signal);
    if (error) {
      if (isAccessDeniedError(error)) return { status: 'access_lost' };
      if (isWatermarkRpcMissingError(error)) return { status: 'unsupported' };
      return { status: 'error', error };
    }
    const watermarks = parseFieldSyncWatermarks(data);
    if (!watermarks) {
      return { status: 'error', error: new Error('Invalid field sync watermarks payload.') };
    }
    return { status: 'ok', watermarks };
  } catch (error) {
    if (isAccessDeniedError(error)) return { status: 'access_lost' };
    if (isWatermarkRpcMissingError(error)) return { status: 'unsupported' };
    return { status: 'error', error };
  }
}

export function diffFieldSyncWatermarks(
  prev: FieldSyncWatermarks | null,
  next: FieldSyncWatermarks,
): FieldSyncWatermarkDiff {
  if (!prev) return { ...ALL_FIELD_SYNC_CHANGED };
  const fieldDataChanged = prev.field_data_watermark !== next.field_data_watermark
    || prev.event_revision !== next.event_revision;
  const marksChanged = prev.marks_watermark !== next.marks_watermark;
  const routesChanged = prev.routes_watermark !== next.routes_watermark;
  const deferralsChanged = prev.deferrals_watermark !== next.deferrals_watermark
    || prev.schedule_revision !== next.schedule_revision;
  const anyChanged = fieldDataChanged || marksChanged || routesChanged || deferralsChanged;
  return {
    fieldDataChanged,
    marksChanged,
    routesChanged,
    deferralsChanged,
    anyChanged,
  };
}

export const FIELD_SYNC_TIMEOUT_BACKOFF_MS = [30_000, 60_000, 90_000] as const;

export function isNetworkOrTimeoutError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  return walkErrorChain(error, (record, raw) => {
    const name = typeof record.name === 'string' ? record.name : (typeof raw.constructor?.name === 'string' ? raw.constructor.name : '');
    if (name === 'AbortError' || name === 'TimeoutError' || name === 'TypeError') return true;
    const code = normalizedErrorCode(record)?.toUpperCase();
    if (code === '57014' || code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === 'ECONNABORTED') return true;
    const status = Number(record.status ?? record.statusCode);
    if (status === 408 || status === 502 || status === 503 || status === 504 || status === 522 || status === 524) return true;
    if (typeof record.message === 'string' && /timeout|timed out|超时|超時|network|failed to fetch|load failed|err_internet|offline|aborted/i.test(record.message)) {
      return true;
    }
    return false;
  });
}

export function computeWatermarkPollDelayMs(input: {
  baseIntervalMs: number;
  consecutiveTimeoutErrors: number;
  backoffStepsMs?: readonly number[];
  jitterMinMs?: number;
  jitterMaxMs?: number;
  random?: () => number;
}): number {
  const steps = input.backoffStepsMs && input.backoffStepsMs.length > 0
    ? input.backoffStepsMs
    : FIELD_SYNC_TIMEOUT_BACKOFF_MS;
  const effectiveBaseMs = input.consecutiveTimeoutErrors > 0
    ? steps[Math.min(input.consecutiveTimeoutErrors - 1, steps.length - 1)]
    : input.baseIntervalMs;
  return computeJitteredIntervalMs(
    effectiveBaseMs,
    input.jitterMinMs ?? 1000,
    input.jitterMaxMs ?? 2000,
    input.random ?? Math.random,
  );
}

export function computeJitteredIntervalMs(
  baseMs: number,
  jitterMinMs = 1000,
  jitterMaxMs = 2000,
  random: () => number = Math.random,
): number {
  const safeBase = Number.isFinite(baseMs) ? Math.max(0, baseMs) : 0;
  const safeMinInput = Number.isFinite(jitterMinMs) ? Math.max(0, jitterMinMs) : 0;
  const safeMaxInput = Number.isFinite(jitterMaxMs) ? Math.max(0, jitterMaxMs) : 0;
  const min = Math.min(safeMinInput, safeMaxInput);
  const max = Math.max(safeMinInput, safeMaxInput);
  const rawRandom = random();
  const unit = Number.isFinite(rawRandom) ? Math.min(1, Math.max(0, rawRandom)) : 0;
  return Math.round(safeBase + min + unit * (max - min));
}

export function shouldRunFullFieldSync(input: {
  prev: FieldSyncWatermarks | null;
  next?: FieldSyncWatermarks | null;
  unsupported?: boolean;
  dirty?: boolean;
  trigger?: FieldSyncTriggerKind;
}): boolean {
  if (input.trigger === 'realtime' || input.trigger === 'local_mutation' || input.trigger === 'manual') {
    return true;
  }
  if (input.unsupported || input.dirty || !input.prev || !input.next) {
    return true;
  }
  return diffFieldSyncWatermarks(input.prev, input.next).anyChanged;
}

export type FieldSyncWatermarkPollerOptions = {
  client: SupabaseClient;
  teamId: string;
  eventId: string;
  expectedUserId?: string;
  enabled?: boolean;
  seedInitialBaseline?: boolean;
  baseIntervalMs?: number;
  jitterMinMs?: number;
  jitterMaxMs?: number;
  maxConsecutiveErrors?: number;
  backoffStepsMs?: readonly number[];
  random?: () => number;
  canPoll?: () => boolean;
  onSync: (diff: FieldSyncWatermarkDiff, watermarks: FieldSyncWatermarks | null) => Promise<void> | void;
  onAccessLost?: () => void;
  onUnsupported?: () => void;
  setTimeoutFn?: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout> | undefined) => void;
};

export type FieldSyncWatermarkPoller = {
  start(): void;
  stop(): void;
  setEnabled(enabled: boolean): void;
  pollNow(): Promise<void>;
  invalidate(): void;
  resetBackoff(): void;
  recordLocalMutation(): void;
  isAccessLost(): boolean;
  isUnsupported(): boolean;
  getConsecutiveTimeoutErrors(): number;
  getLastWatermarks(): FieldSyncWatermarks | null;
};

export function createFieldSyncWatermarkPoller(options: FieldSyncWatermarkPollerOptions): FieldSyncWatermarkPoller {
  const {
    client,
    teamId,
    eventId,
    expectedUserId,
    seedInitialBaseline = false,
    baseIntervalMs = 7_000,
    jitterMinMs = 1_000,
    jitterMaxMs = 2_000,
    maxConsecutiveErrors = 3,
    backoffStepsMs = FIELD_SYNC_TIMEOUT_BACKOFF_MS,
    random = Math.random,
    canPoll = () => true,
    onSync,
    onAccessLost,
    onUnsupported,
    setTimeoutFn = (fn, delay) => setTimeout(fn, delay),
    clearTimeoutFn = timer => { if (timer !== undefined) clearTimeout(timer); },
  } = options;

  let enabled = options.enabled ?? true;
  let running = false;
  let accessLost = false;
  let unsupported = false;
  let inFlight = false;
  let dirty = false;
  let consecutiveErrors = 0;
  let consecutiveTimeoutErrors = 0;
  let mutationEpoch = 0;
  let lastWatermarks: FieldSyncWatermarks | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activeRequest: AbortController | undefined;

  function clearScheduled() {
    if (timer !== undefined) {
      clearTimeoutFn(timer);
      timer = undefined;
    }
  }

  function haltForAccessLost() {
    if (accessLost) return;
    accessLost = true;
    running = false;
    clearScheduled();
    activeRequest?.abort();
    activeRequest = undefined;
    onAccessLost?.();
  }

  function scheduleNext() {
    clearScheduled();
    if (!running || !enabled || accessLost) return;
    const delay = computeWatermarkPollDelayMs({
      baseIntervalMs,
      consecutiveTimeoutErrors,
      backoffStepsMs,
      jitterMinMs,
      jitterMaxMs,
      random,
    });
    timer = setTimeoutFn(() => {
      timer = undefined;
      void pollOnce();
    }, delay);
  }

  async function pollOnce(): Promise<void> {
    if (accessLost || !enabled) {
      clearScheduled();
      return;
    }
    if (inFlight) return;
    if (!canPoll()) {
      scheduleNext();
      return;
    }

    inFlight = true;
    const controller = new AbortController();
    activeRequest = controller;
    const epochAtStart = mutationEpoch;
    const wasDirty = dirty;

    try {
      if (unsupported) {
        await onSync({ ...ALL_FIELD_SYNC_CHANGED }, null);
        if (!controller.signal.aborted && mutationEpoch === epochAtStart) {
          dirty = false;
        }
        return;
      }

      const result = await fetchFieldSyncWatermarks(client, teamId, eventId, controller.signal, expectedUserId);
      if (controller.signal.aborted || accessLost) return;

      if (result.status === 'access_lost') {
        haltForAccessLost();
        return;
      }

      if (result.status === 'unsupported') {
        if (!unsupported) {
          unsupported = true;
          onUnsupported?.();
        }
        await onSync({ ...ALL_FIELD_SYNC_CHANGED }, null);
        if (!controller.signal.aborted && mutationEpoch === epochAtStart) {
          dirty = false;
        }
        return;
      }

      if (result.status === 'error') {
        consecutiveErrors++;
        if (isNetworkOrTimeoutError(result.error)) {
          consecutiveTimeoutErrors++;
        }
        if (consecutiveErrors >= Math.max(1, maxConsecutiveErrors)) {
          dirty = true;
          await onSync({ ...ALL_FIELD_SYNC_CHANGED }, null);
        }
        return;
      }

      consecutiveErrors = 0;
      consecutiveTimeoutErrors = 0;
      const next = result.watermarks;
      if (seedInitialBaseline && lastWatermarks === null && !wasDirty && mutationEpoch === epochAtStart) {
        lastWatermarks = next;
        return;
      }
      const baseDiff = diffFieldSyncWatermarks(lastWatermarks, next);
      const effectiveDiff: FieldSyncWatermarkDiff = (wasDirty || mutationEpoch !== epochAtStart)
        ? { ...ALL_FIELD_SYNC_CHANGED }
        : baseDiff.anyChanged
          ? baseDiff
          : { ...NO_FIELD_SYNC_CHANGED };

      if (effectiveDiff.anyChanged) {
        await onSync(effectiveDiff, next);
      }
      if (!controller.signal.aborted && !accessLost) {
        lastWatermarks = next;
        if (mutationEpoch === epochAtStart) {
          dirty = false;
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && isAccessDeniedError(error)) {
        haltForAccessLost();
      } else if (!controller.signal.aborted) {
        if (isNetworkOrTimeoutError(error)) {
          consecutiveTimeoutErrors++;
        }
        dirty = true;
        mutationEpoch++;
      }
    } finally {
      if (activeRequest === controller) activeRequest = undefined;
      inFlight = false;
      if (running && enabled && !accessLost) {
        scheduleNext();
      }
    }
  }

  return {
    start() {
      if (accessLost || !enabled) return;
      running = true;
      if (!inFlight && timer === undefined) {
        scheduleNext();
      }
    },
    stop() {
      running = false;
      clearScheduled();
      activeRequest?.abort();
      activeRequest = undefined;
    },
    setEnabled(nextEnabled: boolean) {
      enabled = nextEnabled;
      if (!enabled || accessLost) {
        clearScheduled();
        activeRequest?.abort();
        activeRequest = undefined;
      } else if (running && !inFlight && timer === undefined) {
        scheduleNext();
      }
    },
    async pollNow() {
      if (accessLost || !enabled) return;
      clearScheduled();
      await pollOnce();
    },
    invalidate() {
      dirty = true;
      mutationEpoch++;
    },
    resetBackoff() {
      const hadBackoff = consecutiveTimeoutErrors > 0;
      consecutiveTimeoutErrors = 0;
      consecutiveErrors = 0;
      if (hadBackoff && running && enabled && !accessLost && !inFlight) {
        scheduleNext();
      }
    },
    recordLocalMutation() {
      dirty = true;
      mutationEpoch++;
    },
    isAccessLost() {
      return accessLost;
    },
    isUnsupported() {
      return unsupported;
    },
    getConsecutiveTimeoutErrors() {
      return consecutiveTimeoutErrors;
    },
    getLastWatermarks() {
      return lastWatermarks ? { ...lastWatermarks } : null;
    },
  };
}
