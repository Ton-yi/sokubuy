import { useEffect, useState } from 'react';
import type { ActivityFolder } from '../../lib/activity-folder-domain.ts';
import type { ActivityFolderIconKind, ActivityFolderScope, ActivityFolderTone } from '../../lib/activity-folder-meta.ts';
import {
  DEFAULT_DIRECTORY_VIEW,
  directoryViewHref,
  readStoredDirectoryTimeline,
  resolveInitialDirectoryView,
  writeStoredDirectoryTimeline,
  writeStoredDirectoryView,
  type DirectoryView,
} from '../../lib/directory-view-prefs.ts';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';

export type DirectoryScope = ActivityFolderScope;

export interface DirectoryCardItem {
  id: string;
  teamId: string;
  name: string;
  status: string;
  startsAt: string | null;
  effectiveStartsAt?: string | null;
  days: readonly string[];
  venueNames: readonly string[];
  hallCount?: number | null;
  taskCount?: number | null;
  joinedAt?: string | null;
  bannerUrl?: string;
  bannerCrop?: DualAspectBannerCrop | null;
  officialUrl?: string | null;
  teamName?: string;
  teamTone?: ActivityFolderTone;
  teamInitial?: string;
  statusLabel?: string;
  statusTone?: 'ok' | 'info' | 'warn' | 'neutral';
  priorityLabel?: string;
  hint?: string;
  openActionLabel?: string;
  joinable?: boolean;
  joinActionLabel?: string;
  joining?: boolean;
  manageable?: boolean;
  protectedCard?: boolean;
  canMemo?: boolean;
}

export type DirectoryFolderRequest =
  | { mode: 'create'; parentId?: string | null; assignEventIds?: string[] }
  | { mode: 'edit' | 'delete'; folder: ActivityFolder };

export const FOLDER_TONE_LABELS: Record<ActivityFolderTone, string> = {
  pine: '松绿',
  sky: '晴空',
  terracotta: '赤陶',
  indigo: '靛蓝',
  sakura: '樱粉',
  amber: '琥珀',
  jade: '翡翠',
  violet: '堇紫',
  slate: '岩灰',
};

export const FOLDER_ICON_LABELS: Record<ActivityFolderIconKind, string> = {
  music: '音乐',
  artbook: '画集',
  circle: '圆形',
  square: '方形',
  triangle: '三角形',
  folder: '文件夹',
  torii: '鸟居',
  latin: '字母',
  kana: '假名',
};

function browserStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function useDirectoryView(syncUrl = true): {
  view: DirectoryView;
  setView: (next: DirectoryView) => void;
} {
  const [view, setViewState] = useState<DirectoryView>(() =>
    typeof window === 'undefined'
      ? DEFAULT_DIRECTORY_VIEW
      : resolveInitialDirectoryView({ search: window.location.search, storage: browserStorage() }),
  );

  useEffect(() => {
    if (!syncUrl || typeof window === 'undefined') return;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const next = directoryViewHref(window.location.href, view);
    if (next !== current) {
      try {
        window.history.replaceState(window.history.state, '', next);
      } catch {
        // Best-effort query sync.
      }
    }
  }, [view, syncUrl]);

  const setView = (next: DirectoryView) => {
    setViewState(next);
    writeStoredDirectoryView(browserStorage(), next);
  };

  return { view, setView };
}

export function useDirectoryTimeline(): {
  timeline: boolean;
  setTimeline: (next: boolean) => void;
} {
  const [timeline, setTimelineState] = useState<boolean>(() =>
    typeof window === 'undefined' ? false : readStoredDirectoryTimeline(browserStorage()),
  );

  const setTimeline = (next: boolean) => {
    setTimelineState(next);
    writeStoredDirectoryTimeline(browserStorage(), next);
  };

  return { timeline, setTimeline };
}
