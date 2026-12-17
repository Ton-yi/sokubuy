export const FIELD_OFFLINE_TOAST_TITLE = '网络已断开';
export const FIELD_OFFLINE_TOAST_BODY = '已读取的任务仍可勾选完成、取消完成或记录购买结果，联网后会同步。';

export type FieldOfflineNoticeState = {
  online: boolean;
  toastDismissed: boolean;
  episode: number;
};

export type FieldOfflineUiState = {
  showToast: boolean;
  settingsIcon: 'settings' | 'offline-alert';
  settingsButtonLabel: string;
  showSettingsCard: boolean;
  toastKey: string;
};

export function createFieldOfflineNoticeState(online: boolean): FieldOfflineNoticeState {
  return { online, toastDismissed: false, episode: online ? 0 : 1 };
}

export function setFieldOfflineNetworkStatus(state: FieldOfflineNoticeState, online: boolean): FieldOfflineNoticeState {
  if (state.online === online) return state;
  return { online, toastDismissed: false, episode: online ? state.episode : state.episode + 1 };
}

export function dismissFieldOfflineToast(state: FieldOfflineNoticeState): FieldOfflineNoticeState {
  return { ...state, toastDismissed: true };
}

export function deriveFieldOfflineUi(state: FieldOfflineNoticeState, options?: { settingsOpen?: boolean }): FieldOfflineUiState {
  return {
    showToast: !state.online && !state.toastDismissed && !options?.settingsOpen,
    settingsIcon: state.online ? 'settings' : 'offline-alert',
    settingsButtonLabel: state.online ? '现场设置' : '现场设置（网络已断开）',
    showSettingsCard: !state.online,
    toastKey: `offline-${state.episode}`,
  };
}
