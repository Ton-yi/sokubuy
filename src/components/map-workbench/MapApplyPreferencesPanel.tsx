import { useId } from 'react';
import { CalendarDays, ChevronRight, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import type { HallRow } from '../../lib/event-maps.ts';
import type { PerDayApplyOverride } from '../../lib/map-lifecycle-preferences.ts';
import { formatShortEventDay } from '../../lib/map-multiday.ts';
import { useMapsMessages } from '../../i18n/maps.ts';
import './map-matrix-upgrade.css';

export type MapApplyPreferencesPanelProps = {
  template: CloudMapDraft;
  hall: HallRow;
  selectedDays: readonly { date: string | null; number: number }[];
  uniformName: string;
  onUniformNameChange: (value: string) => void;
  uniformHyphenated?: boolean;
  onUniformHyphenatedChange?: (value: boolean) => void;
  perDayOverrides: Readonly<Record<string, PerDayApplyOverride | undefined>>;
  onPerDayOverridesChange: (next: Record<string, PerDayApplyOverride | undefined>) => void;
  disabled?: boolean;
};

export default function MapApplyPreferencesPanel({
  hall,
  selectedDays,
  uniformName,
  onUniformNameChange,
  perDayOverrides,
  onPerDayOverridesChange,
  disabled = false,
}: MapApplyPreferencesPanelProps) {
  const { t } = useMapsMessages();
  const nameInputId = useId();
  const datedDays = selectedDays.filter((day): day is { date: string; number: number } => Boolean(day.date));
  const multiDaySelected = datedDays.length > 1;

  const activeOverrideCount = datedDays.filter(day => perDayOverrides[day.date]?.mapName?.trim()).length;

  function setDayName(date: string, mapName: string) {
    const next = { ...perDayOverrides };
    if (mapName) next[date] = { mapName };
    else delete next[date];
    onPerDayOverridesChange(next);
  }

  return (
    <fieldset className="map-apply-prefs" disabled={disabled}>
      <legend className="map-apply-prefs-title">
        <SlidersHorizontal size={13} aria-hidden="true" />
        <span>{t('applyPrefsTitle')}</span>
      </legend>

      <div className="map-apply-prefs-field">
        <label htmlFor={nameInputId}>{t('applyPrefsMapNameLabel')}</label>
        <input
          id={nameInputId}
          type="text"
          maxLength={200}
          value={uniformName}
          placeholder={t('applyPrefsMapNamePlaceholder', { hallName: hall.name })}
          onChange={event => onUniformNameChange(event.currentTarget.value)}
        />
      </div>

      {multiDaySelected && (
        <div className="map-apply-prefs-multiday">
          <p className="map-apply-sync-banner">
            <CalendarDays size={13} aria-hidden="true" />
            <span>{t('applyPrefsSyncBannerBefore')}<strong>{datedDays.length}</strong>{t('applyPrefsSyncBannerAfter')}</span>
          </p>
          <details className="map-apply-day-overrides">
            <summary>
              <ChevronRight size={14} aria-hidden="true" className="map-apply-overrides-chevron" />
              <span>{t('applyPrefsPerDayToggle')}</span>
              {activeOverrideCount > 0 && (
                <span className="map-apply-overrides-badge">{t('applyPrefsOverridesBadge', { count: activeOverrideCount })}</span>
              )}
            </summary>
            <div className="map-apply-day-override-list">
              {datedDays.map(day => {
                const override = perDayOverrides[day.date];
                const isCustom = Boolean(override?.mapName?.trim());
                return (
                  <div key={day.date} className="map-apply-day-override-row" data-custom={isCustom || undefined}>
                    <div className="map-apply-day-override-head">
                      <strong>{t('mgmtDayShort', { dayNumber: day.number })}</strong>
                      <span className="map-apply-day-date">{formatShortEventDay(day.date)}</span>
                      {isCustom && (
                        <button
                          type="button"
                          className="map-apply-day-reset"
                          aria-label={t('applyPrefsDayResetAria', { dayNumber: day.number })}
                          title={t('applyPrefsDayResetTitle')}
                          onClick={() => setDayName(day.date, '')}
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                          <span>{t('applyPrefsDayResetShort')}</span>
                        </button>
                      )}
                    </div>
                    <div className="map-apply-day-override-controls">
                      <input
                        type="text"
                        maxLength={200}
                        aria-label={t('applyPrefsDayNameAria', { dayNumber: day.number })}
                        value={override?.mapName ?? ''}
                        placeholder={uniformName.trim() || hall.name}
                        onChange={event => setDayName(day.date, event.currentTarget.value)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </details>
        </div>
      )}
    </fieldset>
  );
}
