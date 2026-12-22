import { normalizeSlugInput } from './clean-routes.ts';
import { dualAspectBannerCropsEqual, type DualAspectBannerCrop } from './dual-aspect-crop.ts';
import type {
  SaveTeamProfileInput, SaveTeamProfileResult, TeamBannerMotif, TeamGalleryDraftItem, TeamPalette, TeamProfile,
} from './team-profile.ts';
import type { TeamRole } from './workspace-selection.ts';

/** Pure flow rules for the D2 team create / edit drawer. No React, no network. */

export const DEFAULT_TEAM_PALETTE: TeamPalette = 'pine';
export const DEFAULT_TEAM_MOTIF: TeamBannerMotif = 'comiket';

export interface TeamProfileDraftFields {
  shortCode: string;
  summary: string;
  palette: TeamPalette;
  bannerMotif: TeamBannerMotif;
  iconInitial: string;
  bioMarkdown: string;
  iconFile: File | null;
  bannerFile: File | null;
  bannerCrop: DualAspectBannerCrop | null;
  gallery: readonly unknown[];
}

export interface TeamCreateWithProfileInput extends TeamProfileDraftFields {
  attemptId: string;
  teamName: string;
  displayName: string;
}

/** True when the creator filled anything beyond the default team branding. */
export function hasCustomTeamProfileDraft(draft: TeamProfileDraftFields): boolean {
  return Boolean(
    draft.shortCode.trim() || draft.summary.trim() || draft.iconInitial.trim() || draft.bioMarkdown.trim() ||
    draft.iconFile || draft.bannerFile || draft.gallery.length > 0 ||
    draft.palette !== DEFAULT_TEAM_PALETTE || draft.bannerMotif !== DEFAULT_TEAM_MOTIF,
  );
}

export type TeamCreateFlowResult =
  | { ok: true; teamId: string; duplicate: boolean; profileSaved: boolean; profile?: TeamProfile }
  | { ok: false; phase: 'create_team'; error: unknown }
  | { ok: false; phase: 'profile_save'; teamId: string; duplicate: boolean; error: unknown };

export interface TeamCreateFlowOptions {
  input: TeamCreateWithProfileInput;
  /** Team already created by an earlier run of the same attempt: only the profile is retried. */
  existingTeamId?: string | null;
  existingDuplicate?: boolean;
  createTeam: (attemptId: string) => Promise<{ teamId: string; duplicate: boolean }>;
  saveProfile: (teamId: string, expectedRevision: number) => Promise<SaveTeamProfileResult>;
}

/**
 * Creates the team with the stable attempt id (idempotent on the server), then saves the
 * optional profile at revision 0. A failed profile save never re-runs team creation:
 * retry with `existingTeamId` to repeat only `saveProfile(teamId, 0)`.
 */
export async function executeTeamCreateWithProfile(options: TeamCreateFlowOptions): Promise<TeamCreateFlowResult> {
  const { input, createTeam, saveProfile } = options;
  let teamId = options.existingTeamId ?? null;
  let duplicate = options.existingDuplicate ?? false;
  if (!teamId) {
    try {
      const created = await createTeam(input.attemptId);
      teamId = created.teamId;
      duplicate = created.duplicate;
    } catch (error) {
      return { ok: false, phase: 'create_team', error };
    }
  }
  if (!hasCustomTeamProfileDraft(input)) return { ok: true, teamId, duplicate, profileSaved: false };
  try {
    const saved = await saveProfile(teamId, 0);
    return { ok: true, teamId, duplicate, profileSaved: true, profile: saved.profile };
  } catch (error) {
    return { ok: false, phase: 'profile_save', teamId, duplicate, error };
  }
}

export type TeamEditorMode = 'create' | 'edit';
export type TeamEditorTabId = 'basic' | 'bio' | 'gallery' | 'banner' | 'passphrase';
export interface TeamEditorTab { id: TeamEditorTabId; label: string }

const TABS: readonly TeamEditorTab[] = [
  { id: 'basic', label: '基本资料' },
  { id: 'bio', label: '团队介绍' },
  { id: 'gallery', label: '展示图墙' },
  { id: 'banner', label: '双比例横幅' },
  { id: 'passphrase', label: '团队合言葉' },
];

export function getTeamEditorTabs(mode: TeamEditorMode): TeamEditorTab[] {
  return TABS.filter(tab => mode === 'edit' || tab.id !== 'passphrase').map(tab => ({ ...tab }));
}

export function isTeamEditorTabId(value: unknown): value is TeamEditorTabId {
  return TABS.some(tab => tab.id === value);
}

export function shouldBlockEditorClose(state: { profileDirty: boolean; passphraseDirty: boolean }): boolean {
  return state.profileDirty || state.passphraseDirty;
}

export interface TeamUiPermissions {
  isFormalMember: boolean;
  canViewProfile: boolean;
  canEditProfile: boolean;
  canEditPassphrase: boolean;
}

export function resolveTeamUiPermissions(team: { role: TeamRole; membershipKind?: 'member' | 'event_guest' | undefined }): TeamUiPermissions {
  if (team.membershipKind === 'event_guest') {
    return { isFormalMember: false, canViewProfile: false, canEditProfile: false, canEditPassphrase: false };
  }
  const manager = team.role === 'owner' || team.role === 'admin';
  return { isFormalMember: true, canViewProfile: true, canEditProfile: manager, canEditPassphrase: manager };
}

// ---------------------------------------------------------------------------
// Editor draft model shared by the drawer tabs.
// ---------------------------------------------------------------------------

export type TeamGalleryEditorItem = { id: string; caption: string } & (
  | { kind: 'remote'; path: string }
  | { kind: 'local'; file: File }
);

export interface TeamEditorDraft {
  name: string;
  displayName: string;
  slug: string;
  shortCode: string;
  summary: string;
  palette: TeamPalette;
  bannerMotif: TeamBannerMotif;
  iconInitial: string;
  bioMarkdown: string;
  iconPath: string | null;
  iconFile: File | null;
  bannerPath: string | null;
  bannerFile: File | null;
  bannerCrop: DualAspectBannerCrop | null;
  gallery: TeamGalleryEditorItem[];
}

export function emptyTeamEditorDraft(name = '', displayName = ''): TeamEditorDraft {
  return {
    name, displayName, slug: '', shortCode: '', summary: '', palette: DEFAULT_TEAM_PALETTE, bannerMotif: DEFAULT_TEAM_MOTIF,
    iconInitial: '', bioMarkdown: '', iconPath: null, iconFile: null, bannerPath: null, bannerFile: null,
    bannerCrop: null, gallery: [],
  };
}

export function draftFromTeamProfile(profile: TeamProfile): TeamEditorDraft {
  return {
    name: profile.teamName, displayName: '', slug: profile.slug ?? '', shortCode: profile.shortCode, summary: profile.summary,
    palette: profile.palette, bannerMotif: profile.bannerMotif, iconInitial: profile.iconInitial,
    bioMarkdown: profile.bioMarkdown, iconPath: profile.iconPath, iconFile: null,
    bannerPath: profile.bannerPath, bannerFile: null, bannerCrop: profile.bannerCrop,
    gallery: profile.gallery.map(item => ({ id: 'remote:' + item.path, kind: 'remote', path: item.path, caption: item.caption })),
  };
}

function gallerySignature(items: readonly TeamGalleryEditorItem[]): string {
  return JSON.stringify(items.map(item => [item.kind === 'remote' ? item.path : item.id, item.caption]));
}

export function isTeamSlugDirty(draft: TeamEditorDraft, baseline: TeamEditorDraft): boolean {
  return normalizeSlugInput(draft.slug) !== normalizeSlugInput(baseline.slug);
}

export function isTeamProfileFieldsDirty(draft: TeamEditorDraft, baseline: TeamEditorDraft): boolean {
  const keys = ['name', 'displayName', 'shortCode', 'summary', 'palette', 'bannerMotif', 'iconInitial', 'bioMarkdown',
    'iconPath', 'iconFile', 'bannerPath', 'bannerFile'] as const;
  return keys.some(key => draft[key] !== baseline[key]) ||
    !dualAspectBannerCropsEqual(draft.bannerCrop, baseline.bannerCrop) ||
    gallerySignature(draft.gallery) !== gallerySignature(baseline.gallery);
}

export function isTeamEditorDraftDirty(draft: TeamEditorDraft, baseline: TeamEditorDraft): boolean {
  return isTeamProfileFieldsDirty(draft, baseline) || isTeamSlugDirty(draft, baseline);
}

export function toTeamGalleryDraftItems(items: readonly TeamGalleryEditorItem[]): TeamGalleryDraftItem[] {
  return items.map(item => item.kind === 'remote'
    ? { kind: 'remote', path: item.path, caption: item.caption.trim() }
    : { kind: 'local', file: item.file, caption: item.caption.trim() });
}

export function toSaveTeamProfileInput(
  draft: TeamEditorDraft, teamId: string, expectedRevision: number, includeName: boolean,
): SaveTeamProfileInput {
  const hasBanner = Boolean(draft.bannerFile || draft.bannerPath);
  return {
    teamId, expectedRevision, name: includeName ? draft.name.trim() : null,
    shortCode: draft.shortCode.trim(), summary: draft.summary.trim(), palette: draft.palette,
    bannerMotif: draft.bannerMotif, iconInitial: draft.iconInitial.trim(), bioMarkdown: draft.bioMarkdown,
    iconPath: draft.iconFile ? null : draft.iconPath, iconFile: draft.iconFile,
    bannerPath: draft.bannerFile ? null : draft.bannerPath, bannerFile: draft.bannerFile,
    bannerCrop: hasBanner ? draft.bannerCrop : null,
    gallery: toTeamGalleryDraftItems(draft.gallery),
  };
}

/** Readable reason for a failed save; PT409 is surfaced separately as a revision conflict. */
export function isTeamProfileConflict(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'PT409');
}

export function describeTeamEditorError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
