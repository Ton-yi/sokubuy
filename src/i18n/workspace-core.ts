import { useSyncExternalStore } from 'react';
import {
  DEFAULT_LOCALE,
  createScopedTranslator,
  getLocale,
  setLocale,
  subscribeLocale,
  type MessageParams,
  type SupportedLocale,
} from './index.ts';
import { workspaceShellZh } from './workspace-shell-zh.ts';
import { workspaceShellJa } from './workspace-shell-ja.ts';
import { workspaceEnvZh } from './workspace-env-zh.ts';
import { workspaceEnvJa } from './workspace-env-ja.ts';
import { workspaceProfileZh } from './workspace-profile-zh.ts';
import { workspaceProfileJa } from './workspace-profile-ja.ts';
import { workspaceDirectoryZh } from './workspace-directory-zh.ts';
import { workspaceDirectoryJa } from './workspace-directory-ja.ts';
import { workspaceTeamsZh } from './workspace-teams-zh.ts';
import { workspaceTeamsJa } from './workspace-teams-ja.ts';
import { workspaceActivityZh } from './workspace-activity-zh.ts';
import { workspaceActivityJa } from './workspace-activity-ja.ts';
import { workspaceScheduleZh } from './workspace-schedule-zh.ts';
import { workspaceScheduleJa } from './workspace-schedule-ja.ts';
import { workspaceManageZh } from './workspace-manage-zh.ts';
import { workspaceManageJa } from './workspace-manage-ja.ts';
import { workspaceAccessZh } from './workspace-access-zh.ts';
import { workspaceAccessJa } from './workspace-access-ja.ts';
import { workspaceMembersZh } from './workspace-members-zh.ts';
import { workspaceMembersJa } from './workspace-members-ja.ts';

export const workspaceZh = {
  ...workspaceShellZh,
  ...workspaceEnvZh,
  ...workspaceProfileZh,
  ...workspaceDirectoryZh,
  ...workspaceTeamsZh,
  ...workspaceActivityZh,
  ...workspaceScheduleZh,
  ...workspaceManageZh,
  ...workspaceAccessZh,
  ...workspaceMembersZh,
} as const;

export type WorkspaceMessages = typeof workspaceZh;
export type WorkspaceMessageKey = keyof WorkspaceMessages;
export type WorkspaceTranslator = (key: WorkspaceMessageKey, params?: MessageParams) => string;

export const workspaceJa: Record<WorkspaceMessageKey, string> = {
  ...workspaceShellJa,
  ...workspaceEnvJa,
  ...workspaceProfileJa,
  ...workspaceDirectoryJa,
  ...workspaceTeamsJa,
  ...workspaceActivityJa,
  ...workspaceScheduleJa,
  ...workspaceManageJa,
  ...workspaceAccessJa,
  ...workspaceMembersJa,
};

const translateWorkspace = createScopedTranslator(workspaceZh, { ja: workspaceJa });

export function getWorkspaceTranslator(locale: SupportedLocale): WorkspaceTranslator {
  return translateWorkspace(locale);
}

const noopUnsubscribe = () => {};

function hasFullBrowserWindow(): boolean {
  return typeof window !== 'undefined'
    && typeof window.addEventListener === 'function'
    && typeof window.location?.search === 'string'
    && typeof window.location?.hash === 'string';
}

function safeSubscribeLocale(listener: () => void): () => void {
  if (typeof window !== 'undefined' && !hasFullBrowserWindow()) return noopUnsubscribe;
  return subscribeLocale(listener);
}

function safeGetLocale(): SupportedLocale {
  if (typeof window !== 'undefined' && !hasFullBrowserWindow()) return DEFAULT_LOCALE;
  return getLocale();
}

export function useWorkspaceMessages() {
  const locale = useSyncExternalStore(safeSubscribeLocale, safeGetLocale, safeGetLocale);
  const t = translateWorkspace(locale);
  return { locale, setLocale, t };
}
