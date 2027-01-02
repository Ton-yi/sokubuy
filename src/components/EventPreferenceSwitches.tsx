import { useId, useRef } from 'react';
import { DeferralDefaultsSection } from './field/DeferralDefaultsSection.tsx';
import { DeferralListPanel, type DeferralSyncStatus } from './field/DeferralListPanel.tsx';
import { readEventPreferences, type EventPreferences, type EventPreferencesPatch, type ResolvedEventPreferences } from '../lib/event-preferences.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../i18n/workspace.ts';
import './activity-management.css';

const preferenceSwitches: ReadonlyArray<[keyof EventPreferences, WorkspaceMessageKey, WorkspaceMessageKey]> = [
  ['assignmentEnabled', 'prefAssignmentLabel', 'prefAssignmentHelp'],
  ['aiBoothNoteEnabled', 'prefAiBoothNoteLabel', 'prefAiBoothNoteHelp'],
  ['mapBoothHyphenated', 'prefMapHyphenLabel', 'prefMapHyphenHelp'],
  ['requireTaskProducts', 'prefRequireProductsLabel', 'prefRequireProductsHelp'],
];

export function EventPreferenceSwitches({
  preferences, disabled, onToggle, canManage = true, online = true, syncStatus, syncError,
  activeDeferralCounts = new Map(), onSavePreferences, onRetryDeferral,
}: {
  preferences: EventPreferences | ResolvedEventPreferences;
  canManage?: boolean;
  online?: boolean;
  syncStatus?: DeferralSyncStatus;
  syncError?: string | null;
  activeDeferralCounts?: ReadonlyMap<string, number>;
  onSavePreferences?: (patch: EventPreferencesPatch) => void | boolean | Promise<void | boolean>;
  onRetryDeferral?: () => void;
  disabled: boolean;
  onToggle: (key: keyof EventPreferences) => void;
}) {
  const { t } = useWorkspaceMessages();
  const id = useId();
  const retry = useRef<EventPreferencesPatch | null>(null);
  const showLists = onSavePreferences || (!canManage && 'deferralMode' in preferences && 'deferralLists' in preferences);
  const { deferralLists, deferralDefaults } = readEventPreferences(preferences);
  const editor = {
    canManage, syncStatus: !online ? 'offline' as const : disabled && canManage ? 'saving' as const : syncStatus,
  };
  /** False when nothing was sent, so the editors put the shared values back. */
  async function save(patch: EventPreferencesPatch) {
    if (!canManage || !online || disabled || !onSavePreferences) return false;
    retry.current = patch;
    if (await onSavePreferences(patch) === false) return false;
    retry.current = null;
    return true;
  }
  return <fieldset className="activity-preferences">
    <legend>{t('prefLegend')}</legend>
    {preferenceSwitches.map(([key, labelKey, helpKey]) => {
      const label = t(labelKey);
      return <button type="button" key={key} role="switch" className="activity-preference-switch"
        aria-label={label} aria-checked={preferences[key]} disabled={disabled || !canManage || !online}
        aria-describedby={`${id}-${key}`} onClick={() => onToggle(key)}>
        <span className="activity-row-text"><strong>{label}</strong><small id={`${id}-${key}`}>{t(helpKey)}</small></span>
        <span className="activity-switch-track" aria-hidden="true" />
      </button>;
    })}
    {showLists && <>
      <DeferralListPanel {...editor} scene="crisp" formPlacement="inline" lists={deferralLists}
        activeCounts={activeDeferralCounts} error={syncError}
        onSave={nextLists => save({ deferralLists: nextLists, expectedDeferralListIds: deferralLists.map(list => list.id) })}
        onRetry={onRetryDeferral ?? (() => { if (retry.current) void save(retry.current).catch(() => {}); })} />
      <DeferralDefaultsSection {...editor} scene="crisp" defaults={deferralDefaults}
        onSave={deferralDefaults => save({ deferralDefaults })} />
    </>}
  </fieldset>;
}
