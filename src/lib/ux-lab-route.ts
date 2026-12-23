import type { SupportedLocale } from '../i18n/index.ts';

export type UxLabTab = 'nextgen' | 'd1' | 'd2' | 'presence';
export type UxLabStudioId = 'command' | 'studio' | 'maps' | 'tasks' | 'field' | 'settlement';
export type D1Scheme = 'a' | 'b' | 'c';

export interface UxLabHashState {
  active: boolean;
  tab: UxLabTab;
  scheme: D1Scheme;
  teamId: string | null;
}

const VALID_TABS: readonly UxLabTab[] = ['nextgen', 'd1', 'd2', 'presence'];
const VALID_STUDIOS: readonly UxLabStudioId[] = ['command', 'studio', 'maps', 'tasks', 'field', 'settlement'];
const VALID_SCHEMES: readonly D1Scheme[] = ['a', 'b', 'c'];

/**
 * Matches `#ux-lab` or `#ux-lab?...` strictly without colliding with `#lab` or other hashes.
 */
export function isUxLabHash(hash: string): boolean {
  if (typeof hash !== 'string') return false;
  const base = hash.split('?')[0];
  return base === '#ux-lab';
}

export function parseUxLabHash(hash: string): UxLabHashState {
  if (!isUxLabHash(hash)) {
    return { active: false, tab: 'd1', scheme: 'a', teamId: null };
  }
  const qIdx = hash.indexOf('?');
  if (qIdx < 0) {
    return { active: true, tab: 'd1', scheme: 'a', teamId: null };
  }
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  const rawTab = params.get('tab');
  const rawScheme = params.get('scheme');
  const rawTeam = params.get('team')?.trim() ?? '';

  const tab: UxLabTab = VALID_TABS.includes(rawTab as UxLabTab) ? (rawTab as UxLabTab) : 'd1';
  const scheme: D1Scheme = VALID_SCHEMES.includes(rawScheme as D1Scheme) ? (rawScheme as D1Scheme) : 'a';
  const teamId = rawTeam && /^[a-z0-9-]+$/i.test(rawTeam) ? rawTeam : null;

  return { active: true, tab, scheme, teamId };
}

/**
 * Resolves the initial landing tab when opening `#ux-lab` in the browser:
 * bare `#ux-lab` spotlights the Next-Gen Panoramic Lab (`nextgen`), while explicit
 * `?tab=d1|d2|presence` links still land directly on the archived prototypes.
 */
export function resolveUxLabLandingTab(hash: string): UxLabTab {
  if (!isUxLabHash(hash)) return 'nextgen';
  const qIdx = hash.indexOf('?');
  if (qIdx < 0) return 'nextgen';
  const rawTab = new URLSearchParams(hash.slice(qIdx + 1)).get('tab');
  if (rawTab && VALID_TABS.includes(rawTab as UxLabTab)) return rawTab as UxLabTab;
  return 'nextgen';
}

export function parseUxLabStudio(hash: string): UxLabStudioId {
  if (!isUxLabHash(hash)) return 'command';
  const qIdx = hash.indexOf('?');
  if (qIdx < 0) return 'command';
  const rawStudio = new URLSearchParams(hash.slice(qIdx + 1)).get('studio');
  return rawStudio && VALID_STUDIOS.includes(rawStudio as UxLabStudioId)
    ? (rawStudio as UxLabStudioId)
    : 'command';
}

export function formatUxLabHash(options?: {
  tab?: UxLabTab;
  studio?: UxLabStudioId;
  scheme?: D1Scheme;
  teamId?: string | null;
  lang?: SupportedLocale;
}): string {
  if (!options) return '#ux-lab';
  const params = new URLSearchParams();
  if (options.tab && VALID_TABS.includes(options.tab)) params.set('tab', options.tab);
  if (options.studio && VALID_STUDIOS.includes(options.studio)) params.set('studio', options.studio);
  if (options.scheme && VALID_SCHEMES.includes(options.scheme)) params.set('scheme', options.scheme);
  if (options.teamId && /^[a-z0-9-]+$/i.test(options.teamId)) params.set('team', options.teamId);
  if (options.lang) params.set('lang', options.lang);
  const query = params.toString();
  return query ? `#ux-lab?${query}` : '#ux-lab';
}
