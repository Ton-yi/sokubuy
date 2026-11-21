import { useSyncExternalStore } from 'react';
import {
  getAppearanceSnapshot,
  getServerAppearanceSnapshot,
  resetAppearancePreferences,
  setAppearanceMode,
  setAppearancePreferences,
  setAppearanceTheme,
  subscribeAppearance,
  type AppearanceMode,
  type AppearancePreferences,
  type AppearanceSnapshot,
  type AppearanceTheme,
} from './appearance.ts';

export type UseAppearanceResult = AppearanceSnapshot & {
  setTheme: (theme: AppearanceTheme) => void;
  setMode: (mode: AppearanceMode) => void;
  setPreferences: (patch: Partial<AppearancePreferences>) => void;
  reset: () => void;
};

export function useAppearance(): UseAppearanceResult {
  const snapshot = useSyncExternalStore(
    subscribeAppearance,
    getAppearanceSnapshot,
    getServerAppearanceSnapshot,
  );

  return {
    ...snapshot,
    setTheme: setAppearanceTheme,
    setMode: setAppearanceMode,
    setPreferences: setAppearancePreferences,
    reset: resetAppearancePreferences,
  };
}
