// 跨部署动态分包恢复：新版本上线后，旧分页按需加载的分包（含 CSS）可能已从服务器移除。
// 首次失败时自动保留完整 URL（含 #field/... 等 hash）重新加载一次；同一地址短时间内再次失败
// 则不再重载，交由 RouteErrorBoundary 显示恢复卡片，避免无限重载。
// 本模块不依赖 React／CSS，所有浏览器全局对象均经过守卫，可由 node --test 直接导入。

export const CHUNK_RELOAD_GUARD_KEY = 'sokubuy.chunk-reload-guard.v1';
export const CHUNK_RELOAD_COOLDOWN_MS = 25_000;

export type ChunkReloadStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type ChunkReloadGuardRecord = {
  href: string;
  timestamp: number;
};

export type ChunkLoadRecoveryOptions = {
  /** 未传入时使用 window.sessionStorage；传入 null 表示存储不可用。 */
  storage?: ChunkReloadStorage | null;
  /** 未传入时使用 window.location.href。 */
  href?: string;
  now?: number;
  cooldownMs?: number;
  /** 未传入时使用 window.location.reload()，保留当前完整 URL。 */
  reload?: () => void;
  /** 未传入时检查 navigator.onLine；离线时绝不触发无意义的重载循环。 */
  online?: boolean;
  event?: { preventDefault?: () => void };
};

export type ChunkLoadRecoveryInstallOptions = Omit<ChunkLoadRecoveryOptions, 'event' | 'href' | 'now'> & {
  /** 未传入时使用 window。 */
  target?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
};

const CHUNK_ERROR_PATTERNS: readonly RegExp[] = [
  /ChunkLoadError/i,
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /Loading (?:CSS )?chunk .*failed/i,
  /Unable to preload CSS/i,
];

const NESTED_ERROR_KEYS = ['payload', 'reason', 'error', 'cause'] as const;
const MAX_INSPECT_DEPTH = 3;

function matchesChunkPattern(text: string): boolean {
  return CHUNK_ERROR_PATTERNS.some(pattern => pattern.test(text));
}

function readProperty(value: object, key: string): unknown {
  try {
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function inspectChunkError(value: unknown, depth: number, seen: Set<object>): boolean {
  if (typeof value === 'string') return matchesChunkPattern(value);
  if (value === null || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);

  const name = readProperty(value, 'name');
  if (typeof name === 'string' && (name.toLowerCase() === 'chunkloaderror' || matchesChunkPattern(name))) return true;
  const message = readProperty(value, 'message');
  if (typeof message === 'string' && matchesChunkPattern(message)) return true;

  if (depth >= MAX_INSPECT_DEPTH) return false;
  for (const key of NESTED_ERROR_KEYS) {
    const nested = readProperty(value, key);
    if (nested !== undefined && nested !== value && inspectChunkError(nested, depth + 1, seen)) return true;
  }
  return false;
}

/** 识别跨部署后动态分包／CSS 预加载失败的错误，可直接传入 vite:preloadError、unhandledrejection 等事件对象。 */
export function isChunkLoadError(error: unknown): boolean {
  return inspectChunkError(error, 0, new Set());
}

function resolveDefaultStorage(): ChunkReloadStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function resolveStorage(storage: ChunkReloadStorage | null | undefined): ChunkReloadStorage | null {
  return storage === undefined ? resolveDefaultStorage() : storage;
}

function resolveCurrentHref(): string | undefined {
  try {
    if (typeof window === 'undefined') return undefined;
    const href = window.location?.href;
    return typeof href === 'string' && href ? href : undefined;
  } catch {
    return undefined;
  }
}

function resolveDefaultReload(): (() => void) | undefined {
  try {
    if (typeof window === 'undefined' || !window.location || typeof window.location.reload !== 'function') return undefined;
  } catch {
    return undefined;
  }
  return () => window.location.reload();
}

function parseGuardRecord(raw: string | null): ChunkReloadGuardRecord | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const { href, timestamp } = parsed as Record<string, unknown>;
    if (typeof href !== 'string' || typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null;
    return { href, timestamp };
  } catch {
    return null;
  }
}

function isGuardActive(record: ChunkReloadGuardRecord, now: number, cooldownMs: number): boolean {
  const elapsed = now - record.timestamp;
  return elapsed >= 0 && elapsed < cooldownMs;
}

/** 读取仍在冷却期内的重载记录；无记录、记录损坏、已过期或存储不可用时返回 null。 */
export function readChunkReloadGuard(
  storage: ChunkReloadStorage | null | undefined,
  now: number = Date.now(),
  cooldownMs: number = CHUNK_RELOAD_COOLDOWN_MS,
): ChunkReloadGuardRecord | null {
  const target = resolveStorage(storage);
  if (!target) return null;
  let raw: string | null;
  try {
    raw = target.getItem(CHUNK_RELOAD_GUARD_KEY);
  } catch {
    return null;
  }
  const record = parseGuardRecord(raw);
  return record && isGuardActive(record, now, cooldownMs) ? record : null;
}

/** 清除重载记录（用户主动重新加载前调用）。存储不可用时静默忽略。 */
export function clearChunkReloadGuard(storage?: ChunkReloadStorage | null): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.removeItem(CHUNK_RELOAD_GUARD_KEY);
  } catch {
    // 存储被禁用时没有可清除的记录。
  }
}

/** 仅在记录已过期或损坏时清除，保留冷却期内的记录。 */
export function pruneExpiredChunkReloadGuard(
  storage?: ChunkReloadStorage | null,
  now: number = Date.now(),
  cooldownMs: number = CHUNK_RELOAD_COOLDOWN_MS,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    const raw = target.getItem(CHUNK_RELOAD_GUARD_KEY);
    if (raw === null) return;
    const record = parseGuardRecord(raw);
    if (!record || !isGuardActive(record, now, cooldownMs)) target.removeItem(CHUNK_RELOAD_GUARD_KEY);
  } catch {
    // 存储被禁用时无需清理。
  }
}

/** 恢复卡片是否提供「返回工作区」：登录页、个人档案首页与客户免登录页没有可返回的工作区。 */
export function shouldShowReturnWorkspace(hash: string): boolean {
  const value = (hash ?? '').trim();
  if (!value || value === '#' || value === '#environment' || value === '#login') return false;
  if (value.startsWith('#p/') || value.startsWith('#i/') || value.startsWith('#portal=') || value.startsWith('#intake=')) return false;
  return true;
}

/**
 * 尝试以一次保留 URL 的重新加载恢复分包失败。
 * 返回 true 表示已安排重载；返回 false 表示未重载（存储不可用、冷却期内同一地址已重载过等），
 * 此时不会阻止事件默认行为，错误继续冒泡给 RouteErrorBoundary。
 */
export function attemptChunkLoadRecovery(options: ChunkLoadRecoveryOptions = {}): boolean {
  const isOnline = options.online ?? (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  if (!isOnline) return false;
  const storage = resolveStorage(options.storage);
  // 无法记录重载次数时绝不盲目重载，避免无限循环。
  if (!storage) return false;
  const href = options.href ?? resolveCurrentHref();
  if (!href) return false;
  const reload = options.reload ?? resolveDefaultReload();
  if (!reload) return false;
  const now = options.now ?? Date.now();
  const cooldownMs = options.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS;

  let raw: string | null;
  try {
    raw = storage.getItem(CHUNK_RELOAD_GUARD_KEY);
  } catch {
    return false;
  }
  const previous = parseGuardRecord(raw);
  if (previous && previous.href === href && isGuardActive(previous, now, cooldownMs)) return false;

  const serialized = JSON.stringify({ href, timestamp: now } satisfies ChunkReloadGuardRecord);
  try {
    storage.setItem(CHUNK_RELOAD_GUARD_KEY, serialized);
    // 部分隐私模式会静默丢弃写入：读回确认，确保下次加载能看到记录。
    if (storage.getItem(CHUNK_RELOAD_GUARD_KEY) !== serialized) return false;
  } catch {
    return false;
  }

  options.event?.preventDefault?.();
  reload();
  return true;
}

const COOLDOWN_SLACK_MS = 250;

/**
 * 在 window 注册 vite:preloadError 监听，并在冷却期结束后及 pageshow（含往返缓存恢复）时清理过期记录，
 * 避免长驻分页在下一次部署时被旧记录误判为已重载。返回清理函数。
 */
export function installChunkLoadRecovery(options: ChunkLoadRecoveryInstallOptions = {}): () => void {
  const { target: targetOption, ...recovery } = options;
  const resolvedTarget = targetOption !== undefined ? targetOption : typeof window === 'undefined' ? null : window;
  if (!resolvedTarget) return () => {};
  const target = resolvedTarget;

  const cooldownMs = recovery.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS;
  const prune = () => pruneExpiredChunkReloadGuard(recovery.storage, Date.now(), cooldownMs);

  const onPreloadError = (event: Event) => {
    attemptChunkLoadRecovery({ ...recovery, cooldownMs, event });
  };
  const onPageShow = () => prune();

  target.addEventListener('vite:preloadError', onPreloadError);
  target.addEventListener('pageshow', onPageShow);
  prune();
  const timer: ReturnType<typeof setTimeout> = setTimeout(prune, cooldownMs + COOLDOWN_SLACK_MS);
  // Node 测试环境下不让清理计时器阻止进程退出；浏览器计时器没有 unref。
  if (typeof timer === 'object' && timer !== null) (timer as unknown as { unref?: () => void }).unref?.();

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    target.removeEventListener('vite:preloadError', onPreloadError);
    target.removeEventListener('pageshow', onPageShow);
  };
}
