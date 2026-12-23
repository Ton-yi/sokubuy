import type { SupportedLocale } from './index.ts';
import type { ShowcaseCopy } from './showcase-types.ts';
import { showcaseZh } from './showcase-zh.ts';
import { showcaseJa } from './showcase-ja.ts';
import { showcaseEn } from './showcase-en.ts';

function pickText(candidate: string | undefined, fallback: string): string {
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate : fallback;
}

function mergeWithFallback<T>(base: T, override: T | undefined): T {
  if (override === undefined || override === null) return base;
  if (typeof base === 'string') {
    return pickText(typeof override === 'string' ? override : undefined, base) as T;
  }
  if (Array.isArray(base)) {
    const arr = Array.isArray(override) ? override : [];
    return base.map((item, idx) => mergeWithFallback(item, arr[idx])) as T;
  }
  if (typeof base === 'object' && base !== null) {
    const src = typeof override === 'object' && override !== null ? (override as Record<string, unknown>) : {};
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(base as Record<string, unknown>)) {
      out[key] = mergeWithFallback(value, src[key]);
    }
    return out as T;
  }
  return base;
}

const resolvedJaCopy: ShowcaseCopy = mergeWithFallback(showcaseZh, showcaseJa);
const resolvedEnCopy: ShowcaseCopy = mergeWithFallback(showcaseZh, showcaseEn);

export function resolveShowcaseCopy(locale: SupportedLocale): ShowcaseCopy {
  if (locale === 'ja') return resolvedJaCopy;
  if (locale === 'en') return resolvedEnCopy;
  return showcaseZh;
}
