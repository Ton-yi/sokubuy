export const APPEARANCE_STORAGE_KEY = 'sokubuy.appearance.v1';

export const APPEARANCE_THEMES = ['pine', 'sky', 'terracotta', 'indigo'] as const;
export type AppearanceTheme = (typeof APPEARANCE_THEMES)[number];

export const APPEARANCE_MODES = ['light', 'dark', 'system'] as const;
export type AppearanceMode = (typeof APPEARANCE_MODES)[number];
export type ResolvedColorMode = 'light' | 'dark';

export const APPEARANCE_SCENES = ['crisp', 'expressive'] as const;
export type AppearanceScene = (typeof APPEARANCE_SCENES)[number];

export type AppearancePreferences = {
  readonly theme: AppearanceTheme;
  readonly mode: AppearanceMode;
};

export type AppearanceSnapshot = AppearancePreferences & {
  readonly resolvedMode: ResolvedColorMode;
  readonly scene: AppearanceScene;
};

export const DEFAULT_APPEARANCE_PREFERENCES: AppearancePreferences = Object.freeze({
  theme: 'pine',
  mode: 'system',
});

export const APPEARANCE_THEME_META: Record<
  AppearanceTheme,
  { readonly label: string; readonly note: string; readonly swatchVar: string }
> = {
  pine: {
    label: '松绿',
    note: '默认 · 呼应图标松针绿',
    swatchVar: '--ui-swatch-pine',
  },
  sky: {
    label: '晴空蓝',
    note: '清爽现代日系蓝',
    swatchVar: '--ui-swatch-sky',
  },
  terracotta: {
    label: '暖陶',
    note: '备前烧与和纸温润色',
    swatchVar: '--ui-swatch-terracotta',
  },
  indigo: {
    label: '靛蓝',
    note: '蓝染沉稳职人靛',
    swatchVar: '--ui-swatch-indigo',
  },
};

export const APPEARANCE_MODE_META: Record<
  AppearanceMode,
  { readonly label: string; readonly shortLabel: string }
> = {
  light: { label: '浅色', shortLabel: '浅色' },
  dark: { label: '深色', shortLabel: '深色' },
  system: { label: '跟随系统', shortLabel: '系统' },
};

export const APPEARANCE_SCENE_META: Record<
  AppearanceScene,
  { readonly code: 'A' | 'C'; readonly label: string; readonly english: string; readonly context: string }
> = {
  crisp: {
    code: 'A',
    label: '清透精密',
    english: 'Crisp Glass',
    context: '工作区默认',
  },
  expressive: {
    code: 'C',
    label: '表现柔塑',
    english: 'Expressive Soft',
    context: '手机现场默认',
  },
};

/** Legacy mobile field theme-color preserved until #field migrates to dynamic themes. */
export const LEGACY_FIELD_THEME_COLOR = '#1f463d';

/** Exact sRGB hex equivalents of `--ui-canvas` OKLCH values for `meta[name="theme-color"]`. */
export const APPEARANCE_CANVAS_THEME_COLORS: Record<
  AppearanceTheme,
  Record<ResolvedColorMode, string>
> = {
  pine: { light: '#f1f5f1', dark: '#080c08' },
  sky: { light: '#f0f5f8', dark: '#070c0f' },
  terracotta: { light: '#f8f3ef', dark: '#0e0a07' },
  indigo: { light: '#f1f4f9', dark: '#080b0f' },
};

const FIELD_SCENE_HASH_PATTERN = /^#(?:field|fixture)(?:$|[/?#])/i;
const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

export function isAppearanceTheme(value: unknown): value is AppearanceTheme {
  return isOneOf(value, APPEARANCE_THEMES);
}

export function isAppearanceMode(value: unknown): value is AppearanceMode {
  return isOneOf(value, APPEARANCE_MODES);
}

export function isAppearanceScene(value: unknown): value is AppearanceScene {
  return isOneOf(value, APPEARANCE_SCENES);
}

export function parseAppearancePreferences(input: unknown): AppearancePreferences {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return DEFAULT_APPEARANCE_PREFERENCES;
  }
  const record = input as Record<string, unknown>;
  return {
    theme: isAppearanceTheme(record.theme) ? record.theme : DEFAULT_APPEARANCE_PREFERENCES.theme,
    mode: isAppearanceMode(record.mode) ? record.mode : DEFAULT_APPEARANCE_PREFERENCES.mode,
  };
}

export function serializeAppearancePreferences(preferences: AppearancePreferences): string {
  return JSON.stringify({
    theme: preferences.theme,
    mode: preferences.mode,
  });
}

export function resolveColorMode(mode: AppearanceMode, systemPrefersDark: boolean): ResolvedColorMode {
  if (mode === 'light' || mode === 'dark') return mode;
  return systemPrefersDark ? 'dark' : 'light';
}

export function resolveSceneForHash(hash: string): AppearanceScene {
  return FIELD_SCENE_HASH_PATTERN.test(hash.trim()) ? 'expressive' : 'crisp';
}

export function buildAppearanceSnapshot(
  preferences: AppearancePreferences,
  systemPrefersDark: boolean,
  hash: string,
): AppearanceSnapshot {
  return {
    theme: preferences.theme,
    mode: preferences.mode,
    resolvedMode: resolveColorMode(preferences.mode, systemPrefersDark),
    scene: resolveSceneForHash(hash),
  };
}

export function applyAppearanceAttributes(
  target: { dataset: Record<string, string | undefined> },
  snapshot: AppearanceSnapshot,
): void {
  target.dataset.uiTheme = snapshot.theme;
  target.dataset.uiMode = snapshot.mode;
  target.dataset.uiResolvedMode = snapshot.resolvedMode;
  target.dataset.uiScene = snapshot.scene;
}

export function resolveThemeColor(snapshot: AppearanceSnapshot): string {
  if (snapshot.scene === 'expressive') return LEGACY_FIELD_THEME_COLOR;
  return APPEARANCE_CANVAS_THEME_COLORS[snapshot.theme][snapshot.resolvedMode];
}

export function applyThemeColorMeta(
  doc:
    | {
        querySelector?: (
          selector: string,
        ) => { setAttribute: (name: string, value: string) => void } | null;
      }
    | null
    | undefined,
  snapshot: AppearanceSnapshot,
): void {
  if (!doc || typeof doc.querySelector !== 'function') return;
  const meta = doc.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', resolveThemeColor(snapshot));
}

function getBrowserStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredAppearance(
  storage?: Pick<Storage, 'getItem'> | null,
): AppearancePreferences {
  try {
    const resolvedStorage = storage === undefined ? getBrowserStorage() : storage;
    if (!resolvedStorage) return DEFAULT_APPEARANCE_PREFERENCES;
    const raw = resolvedStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE_PREFERENCES;
    return parseAppearancePreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_APPEARANCE_PREFERENCES;
  }
}

export function writeStoredAppearance(
  preferences: AppearancePreferences,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const resolvedStorage = storage === undefined ? getBrowserStorage() : storage;
    if (!resolvedStorage) return;
    resolvedStorage.setItem(APPEARANCE_STORAGE_KEY, serializeAppearancePreferences(preferences));
  } catch {
    // Ignore storage getter, quota, or private-mode restriction errors; keep in-memory state working.
  }
}

/* --------------------------------------------------------------------------
   Reactive Browser Store (Single Source of Truth for React + DOM)
   -------------------------------------------------------------------------- */

const SERVER_FALLBACK_SNAPSHOT: AppearanceSnapshot = Object.freeze({
  theme: DEFAULT_APPEARANCE_PREFERENCES.theme,
  mode: DEFAULT_APPEARANCE_PREFERENCES.mode,
  resolvedMode: 'light',
  scene: 'crisp',
});

let currentSnapshot: AppearanceSnapshot | null = null;
let environmentCleanup: (() => void) | null = null;
const listeners = new Set<() => void>();

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(DARK_MEDIA_QUERY).matches;
}

function getCurrentHash(): string {
  if (typeof window === 'undefined') return '';
  return window.location.hash;
}

function snapshotEquals(a: AppearanceSnapshot | null, b: AppearanceSnapshot): boolean {
  return (
    a !== null &&
    a.theme === b.theme &&
    a.mode === b.mode &&
    a.resolvedMode === b.resolvedMode &&
    a.scene === b.scene
  );
}

function commitSnapshot(next: AppearanceSnapshot, notify: boolean): AppearanceSnapshot {
  const changed = !snapshotEquals(currentSnapshot, next);
  if (changed) {
    currentSnapshot = Object.freeze(next);
  }
  const active = currentSnapshot ?? Object.freeze(next);
  if (typeof document !== 'undefined' && document.documentElement) {
    applyAppearanceAttributes(document.documentElement, active);
    applyThemeColorMeta(document, active);
  }
  if (changed && notify) {
    for (const listener of listeners) listener();
  }
  return active;
}

export function getServerAppearanceSnapshot(): AppearanceSnapshot {
  return SERVER_FALLBACK_SNAPSHOT;
}

export function getAppearanceSnapshot(): AppearanceSnapshot {
  if (typeof window === 'undefined') return SERVER_FALLBACK_SNAPSHOT;
  if (currentSnapshot) return currentSnapshot;
  const initial = buildAppearanceSnapshot(
    readStoredAppearance(),
    getSystemPrefersDark(),
    getCurrentHash(),
  );
  return commitSnapshot(initial, false);
}

export function setAppearancePreferences(patch: Partial<AppearancePreferences>): AppearanceSnapshot {
  const prev = getAppearanceSnapshot();
  const nextPrefs = parseAppearancePreferences({
    theme: patch.theme ?? prev.theme,
    mode: patch.mode ?? prev.mode,
  });
  writeStoredAppearance(nextPrefs);
  const next = buildAppearanceSnapshot(nextPrefs, getSystemPrefersDark(), getCurrentHash());
  return commitSnapshot(next, true);
}

export function setAppearanceTheme(theme: AppearanceTheme): AppearanceSnapshot {
  return setAppearancePreferences({ theme });
}

export function setAppearanceMode(mode: AppearanceMode): AppearanceSnapshot {
  return setAppearancePreferences({ mode });
}

export function resetAppearancePreferences(): AppearanceSnapshot {
  return setAppearancePreferences(DEFAULT_APPEARANCE_PREFERENCES);
}

export function syncAppearanceFromEnvironment(hashOverride?: string): AppearanceSnapshot {
  const base = currentSnapshot
    ? { theme: currentSnapshot.theme, mode: currentSnapshot.mode }
    : readStoredAppearance();
  const next = buildAppearanceSnapshot(
    base,
    getSystemPrefersDark(),
    hashOverride ?? getCurrentHash(),
  );
  return commitSnapshot(next, true);
}

export function initAppearance(): () => void {
  if (typeof window === 'undefined') return () => {};
  const initial = buildAppearanceSnapshot(
    readStoredAppearance(),
    getSystemPrefersDark(),
    getCurrentHash(),
  );
  commitSnapshot(initial, true);

  if (environmentCleanup) return environmentCleanup;

  const mediaQuery =
    typeof window.matchMedia === 'function' ? window.matchMedia(DARK_MEDIA_QUERY) : null;
  const onMediaChange = () => {
    syncAppearanceFromEnvironment();
  };
  const onLocationChange = () => {
    syncAppearanceFromEnvironment();
  };
  const onStorageChange = (event: StorageEvent) => {
    if (event.key !== null && event.key !== APPEARANCE_STORAGE_KEY) return;
    const prefs = readStoredAppearance();
    const next = buildAppearanceSnapshot(prefs, getSystemPrefersDark(), getCurrentHash());
    commitSnapshot(next, true);
  };

  mediaQuery?.addEventListener('change', onMediaChange);
  window.addEventListener('hashchange', onLocationChange);
  window.addEventListener('popstate', onLocationChange);
  window.addEventListener('storage', onStorageChange);

  environmentCleanup = () => {
    mediaQuery?.removeEventListener('change', onMediaChange);
    window.removeEventListener('hashchange', onLocationChange);
    window.removeEventListener('popstate', onLocationChange);
    window.removeEventListener('storage', onStorageChange);
    environmentCleanup = null;
  };
  return environmentCleanup;
}

export function subscribeAppearance(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window !== 'undefined' && !environmentCleanup) {
    initAppearance();
  }
  return () => {
    listeners.delete(listener);
  };
}
