import type { ActivityStatus } from './activity-lifecycle.ts';
import type { DualAspectBannerCrop } from './ux-lab-crop.ts';

export type UxLabEventStatus = ActivityStatus;
export type UxLabTeamRole = 'owner' | 'manager' | 'member' | 'guest';
export type UxLabFolderScope = 'team' | 'personal';
export type UxLabPalette = 'pine' | 'sky' | 'terracotta' | 'indigo';
export type UxLabArtworkMotif = 'comiket' | 'comitia' | 'vocalo' | 'music' | 'shrine' | 'grid';

export interface UxLabEvent {
  id: string;
  teamId: string;
  name: string;
  status: UxLabEventStatus;
  /** ISO date YYYY-MM-DD (JST first event day). */
  startDate: string;
  /** ISO date YYYY-MM-DD (JST final event day). */
  endDate: string;
  days: number;
  venue: string;
  hallCount: number;
  taskCount: number;
  /** Monotonic join sequence used to sort Personal Home recent list (higher = joined more recently). */
  joinedOrder: number;
  joinedAt: string;
  myRole: UxLabTeamRole;
  palette: UxLabPalette;
  motif: UxLabArtworkMotif;
  bannerCode: string;
  bannerCrop: DualAspectBannerCrop;
  summaryZh: string;
  summaryJa: string;
}

export interface UxLabFolder {
  id: string;
  scope: UxLabFolderScope;
  teamId?: string;
  name: string;
  colorTone: UxLabPalette;
  parentId?: string | null;
  eventIds: string[];
  createdAt: string;
}

export interface UxLabTeamGalleryItem {
  id: string;
  titleZh: string;
  titleJa: string;
  captionZh: string;
  captionJa: string;
  palette: UxLabPalette;
  motif: UxLabArtworkMotif;
  customUrl?: string;
}

export interface UxLabTeam {
  id: string;
  name: string;
  shortCode: string;
  role: UxLabTeamRole;
  memberCount: number;
  activeEventCount: number;
  totalEventCount: number;
  palette: UxLabPalette;
  motif: UxLabArtworkMotif;
  iconInitial: string;
  iconCustomUrl?: string;
  bannerCustomUrl?: string;
  bioMarkdownZh: string;
  bioMarkdownJa: string;
  summaryZh: string;
  summaryJa: string;
  gallery: UxLabTeamGalleryItem[];
  bannerCrop: DualAspectBannerCrop;
}

export interface D1DateFilter {
  year: number | null;
  month: number | null;
}

export interface D1FilterState extends D1DateFilter {
  statuses: readonly UxLabEventStatus[];
  query: string;
  folderId: string | null | '__unfiled__';
}

export interface D1YearMonthGroup {
  key: string;
  year: number;
  month: number;
  events: UxLabEvent[];
}

export type FolderMutationResult =
  | { ok: true; folders: UxLabFolder[]; folder: UxLabFolder }
  | { ok: false; reason: 'empty_name' | 'too_long' | 'duplicate_name' | 'not_found'; folders: UxLabFolder[] };
