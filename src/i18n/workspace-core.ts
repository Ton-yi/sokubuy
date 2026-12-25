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
import { workspaceShellEn } from './workspace-shell-en.ts';
import { workspaceEnvZh } from './workspace-env-zh.ts';
import { workspaceEnvJa } from './workspace-env-ja.ts';
import { workspaceEnvEn } from './workspace-env-en.ts';
import { workspaceProfileZh } from './workspace-profile-zh.ts';
import { workspaceProfileJa } from './workspace-profile-ja.ts';
import { workspaceProfileEn } from './workspace-profile-en.ts';
import { workspaceDirectoryZh } from './workspace-directory-zh.ts';
import { workspaceDirectoryJa } from './workspace-directory-ja.ts';
import { workspaceDirectoryEn } from './workspace-directory-en.ts';
import { workspaceTeamsZh } from './workspace-teams-zh.ts';
import { workspaceTeamsJa } from './workspace-teams-ja.ts';
import { workspaceTeamsEn } from './workspace-teams-en.ts';
import { workspaceActivityZh } from './workspace-activity-zh.ts';
import { workspaceActivityJa } from './workspace-activity-ja.ts';
import { workspaceActivityEn } from './workspace-activity-en.ts';
import { workspaceScheduleZh } from './workspace-schedule-zh.ts';
import { workspaceScheduleJa } from './workspace-schedule-ja.ts';
import { workspaceScheduleEn } from './workspace-schedule-en.ts';
import { workspaceManageZh } from './workspace-manage-zh.ts';
import { workspaceManageJa } from './workspace-manage-ja.ts';
import { workspaceManageEn } from './workspace-manage-en.ts';
import { workspaceAccessZh } from './workspace-access-zh.ts';
import { workspaceAccessJa } from './workspace-access-ja.ts';
import { workspaceAccessEn } from './workspace-access-en.ts';
import { workspaceMembersZh } from './workspace-members-zh.ts';
import { workspaceMembersJa } from './workspace-members-ja.ts';
import { workspaceMembersEn } from './workspace-members-en.ts';
import { workspaceAdminUsersZh } from './workspace-admin-users-zh.ts';
import { workspaceAdminUsersJa } from './workspace-admin-users-ja.ts';
import { workspaceAdminUsersEn } from './workspace-admin-users-en.ts';
import { workspaceV080Zh } from './workspace-v080-zh.ts';
import { workspaceV080Ja } from './workspace-v080-ja.ts';
import { workspaceV080En } from './workspace-v080-en.ts';
import { workspaceV081F3Zh } from './workspace-v081-f3-zh.ts';
import { workspaceV081F3Ja } from './workspace-v081-f3-ja.ts';
import { workspaceV081F3En } from './workspace-v081-f3-en.ts';
import { workspaceV083G1Zh } from './workspace-v083-g1-zh.ts';
import { workspaceV083G1Ja } from './workspace-v083-g1-ja.ts';
import { workspaceV083G1En } from './workspace-v083-g1-en.ts';
import { workspaceCopilotZh } from './workspace-copilot-zh.ts';
import { workspaceCopilotJa } from './workspace-copilot-ja.ts';
import { workspaceCopilotEn } from './workspace-copilot-en.ts';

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
  ...workspaceAdminUsersZh,
  ...workspaceV080Zh,
  ...workspaceV081F3Zh,
  ...workspaceV083G1Zh,
  ...workspaceCopilotZh,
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
  ...workspaceAdminUsersJa,
  ...workspaceV080Ja,
  ...workspaceV081F3Ja,
  ...workspaceV083G1Ja,
  ...workspaceCopilotJa,
};

export const workspaceEn: Record<WorkspaceMessageKey, string> = {
  ...workspaceShellEn,
  ...workspaceEnvEn,
  ...workspaceProfileEn,
  ...workspaceDirectoryEn,
  ...workspaceTeamsEn,
  ...workspaceActivityEn,
  ...workspaceScheduleEn,
  ...workspaceManageEn,
  ...workspaceAccessEn,
  ...workspaceMembersEn,
  ...workspaceAdminUsersEn,
  ...workspaceV080En,
  ...workspaceV081F3En,
  ...workspaceV083G1En,
  ...workspaceCopilotEn,
};

const translateWorkspace = createScopedTranslator(workspaceZh, { ja: workspaceJa, en: workspaceEn });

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
