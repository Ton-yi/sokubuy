import { useId } from 'react';
import type { EventPreferences } from '../lib/event-preferences.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../i18n/workspace.ts';
import './activity-management.css';

const preferenceSwitches: ReadonlyArray<[keyof EventPreferences, WorkspaceMessageKey, WorkspaceMessageKey]> = [
  ['assignmentEnabled', 'prefAssignmentLabel', 'prefAssignmentHelp'],
  ['aiBoothNoteEnabled', 'prefAiBoothNoteLabel', 'prefAiBoothNoteHelp'],
  ['mapBoothHyphenated', 'prefMapHyphenLabel', 'prefMapHyphenHelp'],
  ['requireTaskProducts', 'prefRequireProductsLabel', 'prefRequireProductsHelp'],
];

export function EventPreferenceSwitches({ preferences, disabled, onToggle }: {
  preferences: EventPreferences;
  disabled: boolean;
  onToggle: (key: keyof EventPreferences) => void;
}) {
  const { t } = useWorkspaceMessages();
  const id = useId();
  return <fieldset className="activity-preferences">
    <legend>{t('prefLegend')}</legend>
    {preferenceSwitches.map(([key, labelKey, helpKey]) => {
      const label = t(labelKey);
      return <button type="button" key={key} role="switch" className="activity-preference-switch"
        aria-label={label} aria-checked={preferences[key]} disabled={disabled}
        aria-describedby={`${id}-${key}`} onClick={() => onToggle(key)}>
        <span className="activity-row-text"><strong>{label}</strong><small id={`${id}-${key}`}>{t(helpKey)}</small></span>
        <span className="activity-switch-track" aria-hidden="true" />
      </button>;
    })}
  </fieldset>;
}
