import { useSyncExternalStore } from 'react';

export const SUPPORTED_LOCALES = ['zh-CN', 'ja', 'en'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const RESERVED_LOCALES = ['zh-TW'] as const;
export type ReservedLocale = (typeof RESERVED_LOCALES)[number];

export type AppLocale = SupportedLocale | ReservedLocale;

export const DEFAULT_LOCALE: SupportedLocale = 'zh-CN';
export const LOCALE_STORAGE_KEY = 'sokubuy.locale.v1';

export type MessageCatalog = Readonly<Record<string, string>>;
export type MessageOverrides<C extends MessageCatalog> = Partial<Record<keyof C, string | null | undefined>>;
export type MessageParams = Readonly<Record<string, string | number>>;

export type ResolveLocaleInput = {
  pathname?: string;
  search?: string;
  hash?: string;
  storage?: Pick<Storage, 'getItem'> | null;
  languages?: readonly string[] | null;
};

export function normalizeLocale(raw: unknown): SupportedLocale | null {
  if (typeof raw !== 'string') return null;
  const tag = raw.trim().replace(/_/g, '-').toLowerCase();
  if (!tag) return null;
  if (tag === 'ja' || tag.startsWith('ja-')) return 'ja';
  if (tag === 'en' || tag.startsWith('en-')) return 'en';
  if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-CN';
  return null;
}

export function localeToPathPrefix(locale: SupportedLocale): '/zh' | '/ja' | '/en' {
  return locale === 'zh-CN' ? '/zh' : `/${locale}`;
}

export function extractPathLocale(pathname: string): { locale: SupportedLocale; prefix: string; rest: string } | null {
  const match = /^\/(ja|en|zh-cn|zh)(?=\/|$)/i.exec(pathname);
  if (!match) return null;
  const prefix = match[0];
  const tag = match[1].toLowerCase();
  const locale = tag === 'ja' || tag === 'en' ? tag : 'zh-CN';
  return { locale, prefix, rest: pathname.slice(prefix.length) };
}

export function readPathnameLocale(pathname: string): SupportedLocale | null {
  return extractPathLocale(pathname)?.locale ?? null;
}

/** Language switches preserve unprefixed URLs, including the OAuth callback root. */
export function replacePathLocalePrefix(pathname: string, next: SupportedLocale): string {
  const path = extractPathLocale(pathname);
  return path ? localeToPathPrefix(next) + path.rest : pathname;
}

/** Explicitly localized share links can also add a missing prefix. */
export function withPathLocalePrefix(pathname: string, locale: SupportedLocale): string {
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const rest = extractPathLocale(path)?.rest ?? path;
  return localeToPathPrefix(locale) + (rest === '/' ? '' : rest);
}

function readLangParam(queryString: string): SupportedLocale | null {
  if (!queryString) return null;
  const query = queryString.startsWith('?') ? queryString.slice(1) : queryString;
  if (!query) return null;
  const params = new URLSearchParams(query);
  return normalizeLocale(params.get('lang'));
}

function readHashLangParam(hash: string): SupportedLocale | null {
  const queryIndex = hash.indexOf('?');
  if (queryIndex < 0) return null;
  return readLangParam(hash.slice(queryIndex + 1));
}

function getBrowserStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readStoredLocale(storage?: Pick<Storage, 'getItem'> | null): SupportedLocale | null {
  try {
    const resolved = storage === undefined ? getBrowserStorage() : storage;
    if (!resolved || typeof resolved.getItem !== 'function') return null;
    return normalizeLocale(resolved.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeStoredLocale(locale: SupportedLocale, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const resolved = storage === undefined ? getBrowserStorage() : storage;
    if (!resolved || typeof resolved.setItem !== 'function') return;
    resolved.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Keep in-memory locale active when browser storage is unavailable.
  }
}

function getNavigatorLanguages(): readonly string[] {
  const nav = typeof window !== 'undefined'
    ? window.navigator
    : (typeof navigator !== 'undefined' ? navigator : undefined);
  if (!nav) return [];
  if (Array.isArray(nav.languages) && nav.languages.length > 0) {
    return nav.languages;
  }
  return nav.language ? [nav.language] : [];
}

/**
 * Resolves the active locale in strict precedence:
 * 1. Leading language path segment
 * 2. `?lang=` URL parameter (search query, then hash query)
 * 3. `localStorage` saved preference
 * 4. `navigator.languages` detection
 * 5. Default `'zh-CN'`
 */
export function resolveLocale(input: ResolveLocaleInput = {}): SupportedLocale {
  const pathname = input.pathname ?? (typeof window !== 'undefined' ? window.location?.pathname ?? '' : '');
  const search = input.search ?? (typeof window !== 'undefined' ? window.location?.search ?? '' : '');
  const hash = input.hash ?? (typeof window !== 'undefined' ? window.location?.hash ?? '' : '');

  const fromUrl = readPathnameLocale(pathname) ?? readLangParam(search) ?? readHashLangParam(hash);
  if (fromUrl) return fromUrl;

  const fromStorage = readStoredLocale(input.storage);
  if (fromStorage) return fromStorage;

  const languages = input.languages !== undefined ? (input.languages ?? []) : getNavigatorLanguages();
  for (const candidate of languages) {
    const matched = normalizeLocale(candidate);
    if (matched) return matched;
  }

  return DEFAULT_LOCALE;
}

export function applyDocumentLocale(
  locale: SupportedLocale,
  doc?: { documentElement?: { lang: string } | null } | null,
): void {
  const target = doc === undefined ? (typeof document !== 'undefined' ? document : null) : doc;
  if (target?.documentElement) {
    target.documentElement.lang = locale;
  }
}

function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

/**
 * Resolves a message key with guaranteed fallback to the `'zh-CN'` baseline.
 * Never returns `undefined`, blank strings, or raw lookup keys.
 */
export function resolveMessage<C extends MessageCatalog>(
  baseZh: C,
  overrides: MessageOverrides<C> | undefined,
  key: keyof C,
  params?: MessageParams,
): string {
  const candidate = overrides?.[key];
  const raw = typeof candidate === 'string' && candidate.trim().length > 0
    ? candidate
    : baseZh[key];
  return interpolate(typeof raw === 'string' ? raw : '', params);
}

export function createScopedTranslator<C extends MessageCatalog>(
  baseZh: C,
  catalogs: Partial<Record<SupportedLocale, MessageOverrides<C>>>,
) {
  const cache = new Map<SupportedLocale, (key: keyof C, params?: MessageParams) => string>();
  return (locale: SupportedLocale) => {
    let translator = cache.get(locale);
    if (!translator) {
      const overrides = locale === 'zh-CN' ? undefined : catalogs[locale];
      translator = (key: keyof C, params?: MessageParams) => resolveMessage(baseZh, overrides, key, params);
      cache.set(locale, translator);
    }
    return translator;
  };
}

/* --------------------------------------------------------------------------
 * Reactive Locale Store (works identically in browser and Node SSR tests)
 * -------------------------------------------------------------------------- */

let currentLocale: SupportedLocale | null = null;
let environmentCleanup: (() => void) | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

function commitLocale(next: SupportedLocale, notify: boolean): SupportedLocale {
  const changed = currentLocale !== next;
  currentLocale = next;
  applyDocumentLocale(next);
  if (changed && notify) notifyListeners();
  return next;
}

function syncUrlLocale(next: SupportedLocale): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function' || !window.location?.href) return;
  try {
    const url = new URL(window.location.href);
    let mutated = false;
    const nextPathname = replacePathLocalePrefix(url.pathname, next);
    if (nextPathname !== url.pathname) {
      url.pathname = nextPathname;
      mutated = true;
    }
    if (url.searchParams.has('lang')) {
      url.searchParams.set('lang', next);
      mutated = true;
    }
    const qIdx = url.hash.indexOf('?');
    if (qIdx >= 0) {
      const hashBase = url.hash.slice(0, qIdx);
      const hashParams = new URLSearchParams(url.hash.slice(qIdx + 1));
      if (hashParams.has('lang')) {
        hashParams.set('lang', next);
        const serialized = hashParams.toString();
        url.hash = serialized ? `${hashBase}?${serialized}` : hashBase;
        mutated = true;
      }
    }
    if (mutated) {
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    }
  } catch {
    // Ignore history restrictions in sandboxed environments.
  }
}

export function getLocale(): SupportedLocale {
  if (currentLocale !== null) return currentLocale;
  const initial = typeof window === 'undefined' ? DEFAULT_LOCALE : resolveLocale();
  return commitLocale(initial, false);
}

export function setLocale(next: SupportedLocale): SupportedLocale {
  const normalized = normalizeLocale(next) ?? DEFAULT_LOCALE;
  writeStoredLocale(normalized);
  syncUrlLocale(normalized);
  return commitLocale(normalized, true);
}

export function initLocale(): () => void {
  const initial = typeof window === 'undefined' ? DEFAULT_LOCALE : resolveLocale();
  commitLocale(initial, true);
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  if (environmentCleanup) return environmentCleanup;

  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== LOCALE_STORAGE_KEY) return;
    commitLocale(resolveLocale(), true);
  };
  const onLocationChange = () => {
    const fromUrl = readPathnameLocale(window.location?.pathname ?? '')
      ?? readLangParam(window.location?.search ?? '') ?? readHashLangParam(window.location?.hash ?? '');
    if (fromUrl) commitLocale(fromUrl, true);
  };

  window.addEventListener('storage', onStorage);
  window.addEventListener('hashchange', onLocationChange);
  window.addEventListener('popstate', onLocationChange);

  environmentCleanup = () => {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('hashchange', onLocationChange);
      window.removeEventListener('popstate', onLocationChange);
    }
    environmentCleanup = null;
  };
  return environmentCleanup;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window !== 'undefined' && !environmentCleanup) {
    initLocale();
  }
  return () => {
    listeners.delete(listener);
  };
}

export function useLocale(): {
  locale: SupportedLocale;
  setLocale: (next: SupportedLocale) => SupportedLocale;
} {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  return { locale, setLocale };
}
