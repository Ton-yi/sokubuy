import { useId, useRef } from 'react';
import { DeferralListEditor, DeferralModeSection, type DeferralSyncStatus } from './field/DeferralModeAndListEditor.tsx';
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
  onSavePreferences?: (patch: EventPreferencesPatch) => Promise<void> | void;
  onRetryDeferral?: () => void;
  disabled: boolean;
  onToggle: (key: keyof EventPreferences) => void;
}) {
  const { t } = useWorkspaceMessages();
  const id = useId();
  const retry = useRef<EventPreferencesPatch | null>(null);
  const showLists = onSavePreferences || (!canManage && 'deferralMode' in preferences && 'deferralLists' in preferences);
  const { deferralMode, deferralLists } = readEventPreferences(preferences);
  const editor = {
    mode: deferralMode, lists: deferralLists, canManage, activeCounts: activeDeferralCounts,
    syncStatus: !online ? 'offline' as const : disabled && canManage ? 'saving' as const : syncStatus,
  };
  async function save(patch: EventPreferencesPatch) {
    if (!canManage || !online || disabled || !onSavePreferences) return;
    retry.current = patch;
    await onSavePreferences(patch);
    retry.current = null;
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
      <DeferralModeSection {...editor} scene="crisp" error={syncError}
        onModeChange={deferralMode => void save({ deferralMode }).catch(() => {})}
        onRetry={onRetryDeferral ?? (() => { if (retry.current) void save(retry.current).catch(() => {}); })} />
      <DeferralListEditor {...editor} scene="crisp" formPlacement="inline"
        onSave={deferralLists => save({ deferralLists })}
        onDelete={async id => {
          await save({ deferralLists: deferralLists.filter(list => list.id !== id) });
          return activeDeferralCounts.get(id) ?? 0;
        }} />
    </>}
  </fieldset>;
}
