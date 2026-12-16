import { useEffect, useMemo, useRef } from 'react';
import type { SupportedLocale } from '../../i18n/index.ts';
import type { ImageAspectSize } from '../../lib/ux-lab-crop.ts';
import type { UxLabArtworkMotif, UxLabPalette, UxLabTeam, UxLabTeamRole } from '../../lib/ux-lab-types.ts';
import type { UxLabMessageKey } from './i18n.ts';

/* ---------- Blob URL registry (client only; every DOM API is guarded for SSR) ---------- */

/** Blob URLs minted by D2 uploads that have not been revoked yet. */
const liveUrls = new Set<string>();

export function createMediaUrl(file: Blob): string | undefined {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined;
  const url = URL.createObjectURL(file);
  liveUrls.add(url);
  return url;
}

export function revokeMediaUrl(url: string | null | undefined): void {
  if (!url || !liveUrls.has(url)) return;
  liveUrls.delete(url);
  URL.revokeObjectURL(url);
}

/** Revokes every D2 blob URL that is no longer referenced (e.g. after a lab reset). */
export function sweepMediaUrls(keep: Iterable<string>): void {
  const kept = new Set(keep);
  for (const url of [...liveUrls]) {
    if (!kept.has(url)) revokeMediaUrl(url);
  }
}

export function collectTeamMediaUrls(team: UxLabTeam | null | undefined): string[] {
  if (!team) return [];
  const urls = [team.iconCustomUrl, team.bannerCustomUrl, ...team.gallery.map(item => item.customUrl)];
  return urls.filter((url): url is string => typeof url === 'string' && url.length > 0);
}

/** Resolves the natural pixel size of an already-created image URL. */
export function measureImage(url: string): Promise<ImageAspectSize> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') {
      reject(new Error('image_unsupported'));
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      } else {
        reject(new Error('image_empty'));
      }
    };
    img.onerror = () => reject(new Error('image_decode'));
    img.src = url;
  });
}

export interface MediaSession {
  /** Creates a blob URL owned by this session (revoked on unmount unless committed). */
  create: (file: Blob) => string | undefined;
  /** Creates an owned URL and resolves the image's natural size; revokes it if decoding fails. */
  load: (file: File) => Promise<{ url: string; size: ImageAspectSize }>;
  /** Revokes a URL only if this session created it; committed team URLs stay valid until save. */
  release: (url?: string | null) => void;
  /** Hands ownership of these URLs to the saved team so unmount keeps them alive. */
  commit: (keep: readonly string[]) => void;
}

/** Tracks blob URLs created inside one editor session so cancel / replace never leaks memory. */
export function useMediaSession(): MediaSession {
  const owned = useRef(new Set<string>());
  const kept = useRef(new Set<string>());

  useEffect(() => {
    const ownedUrls = owned.current;
    const keptUrls = kept.current;
    return () => {
      for (const url of ownedUrls) {
        if (!keptUrls.has(url)) revokeMediaUrl(url);
      }
      ownedUrls.clear();
    };
  }, []);

  return useMemo<MediaSession>(() => {
    const create = (file: Blob) => {
      const url = createMediaUrl(file);
      if (url) owned.current.add(url);
      return url;
    };
    const release = (url?: string | null) => {
      if (!url || !owned.current.has(url)) return;
      owned.current.delete(url);
      revokeMediaUrl(url);
    };
    return {
      create,
      release,
      load: async file => {
        const url = create(file);
        if (!url) throw new Error('object_url_unsupported');
        try {
          return { url, size: await measureImage(url) };
        } catch (error) {
          release(url);
          throw error;
        }
      },
      commit: keep => {
        for (const url of keep) kept.current.add(url);
      },
    };
  }, []);
}

/* ---------- Small shared helpers ---------- */

export function pickLocalized(locale: SupportedLocale, zh: string, ja: string): string {
  const primary = locale === 'ja' ? ja : zh;
  const fallback = locale === 'ja' ? zh : ja;
  return primary.trim() ? primary : fallback;
}

export function canEditTeam(role: UxLabTeamRole): boolean {
  return role === 'owner' || role === 'manager';
}

export function createLocalId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export const D2_PALETTES: readonly UxLabPalette[] = ['pine', 'sky', 'terracotta', 'indigo'];
export const D2_MOTIFS: readonly UxLabArtworkMotif[] = ['comiket', 'comitia', 'vocalo', 'music', 'shrine', 'grid'];

export function motifMessageKey(motif: UxLabArtworkMotif): UxLabMessageKey {
  return `d2.motif.${motif}` as UxLabMessageKey;
}

export function paletteMessageKey(palette: UxLabPalette): UxLabMessageKey {
  return `d2.palette.${palette}` as UxLabMessageKey;
}

/** First one or two visible characters for the 1:1 initial icon. */
export function iconInitialOf(team: Pick<UxLabTeam, 'iconInitial' | 'name'>): string {
  const initial = team.iconInitial.trim();
  if (initial) return [...initial].slice(0, 2).join('');
  return [...team.name.trim()][0] ?? 'ソ';
}
