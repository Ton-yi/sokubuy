import { Fragment, useId, useMemo, type KeyboardEvent } from 'react';
import { CalendarDays, Check, ChevronRight, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import type { HallRow } from '../../lib/event-maps.ts';
import {
  formatBoothSeparatorSample,
  type PerDayApplyOverride,
} from '../../lib/map-lifecycle-preferences.ts';
import { formatShortEventDay } from '../../lib/map-multiday.ts';
import { buildBoothSeparatorPreviewSamples } from '../../lib/map-matrix-view.ts';
import { useMapsMessages } from '../../i18n/maps.ts';
import './map-matrix-upgrade.css';

export type MapApplyPreferencesPanelProps = {
  template: CloudMapDraft;
  hall: HallRow;
  selectedDays: readonly { date: string | null; number: number }[];
  uniformName: string;
  onUniformNameChange: (value: string) => void;
  uniformHyphenated: boolean;
  onUniformHyphenatedChange: (value: boolean) => void;
  perDayOverrides: Readonly<Record<string, PerDayApplyOverride | undefined>>;
  onPerDayOverridesChange: (next: Record<string, PerDayApplyOverride | undefined>) => void;
  disabled?: boolean;
};

export default function MapApplyPreferencesPanel({
  template,
  hall,
  selectedDays,
  uniformName,
  onUniformNameChange,
  uniformHyphenated,
  onUniformHyphenatedChange,
  perDayOverrides,
  onPerDayOverridesChange,
  disabled = false,
}: MapApplyPreferencesPanelProps) {
  const { t } = useMapsMessages();
  const nameInputId = useId();
  const formatNoteId = useId();
  const hyphenSample = formatBoothSeparatorSample(template, true);
  const compactSample = formatBoothSeparatorSample(template, false);
  const samples = useMemo(() => buildBoothSeparatorPreviewSamples(template, uniformHyphenated), [template, uniformHyphenated]);
  const datedDays = selectedDays.filter((day): day is { date: string; number: number } => Boolean(day.date));
  const multiDaySelected = datedDays.length > 1;

  const activeOverrideCount = datedDays.filter(day => {
    const entry = perDayOverrides[day.date];
    if (!entry) return false;
    return Boolean(entry.mapName?.trim()) || entry.boothHyphenated !== undefined;
  }).length;

  function patchDayOverride(date: string, patch: Partial<PerDayApplyOverride>) {
    const current = perDayOverrides[date] ?? {};
    const merged: PerDayApplyOverride = { ...current, ...patch };
    const hasName = Boolean(merged.mapName && merged.mapName.length > 0);
    const hasSep = merged.boothHyphenated !== undefined;
    const next: Record<string, PerDayApplyOverride | undefined> = { ...perDayOverrides };
    if (!hasName && !hasSep) {
      delete next[date];
    } else {
      next[date] = merged;
    }
    onPerDayOverridesChange(next);
  }

  function resetDayOverride(date: string) {
    const next: Record<string, PerDayApplyOverride | undefined> = { ...perDayOverrides };
    delete next[date];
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

      <div className="map-apply-prefs-field">
        <span className="map-apply-prefs-label">{t('applyPrefsSeparatorLabel')}</span>
        <div className="map-apply-sep-group" role="radiogroup" aria-label={t('applyPrefsSeparatorLabel')} aria-describedby={formatNoteId}
          onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
            if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
            event.preventDefault();
            const next = !uniformHyphenated;
            onUniformHyphenatedChange(next);
            const radios = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]');
            radios[next ? 0 : 1]?.focus();
          }}>
          <button
            type="button"
            role="radio"
            aria-checked={uniformHyphenated}
            tabIndex={uniformHyphenated ? 0 : -1}
            className="map-apply-sep-option"
            data-selected={uniformHyphenated || undefined}
            onClick={() => onUniformHyphenatedChange(true)}
          >
            <span className="map-apply-sep-copy">
              <span>{t('applyPrefsHyphenated')}</span>
              <code>{hyphenSample}</code>
            </span>
            <span className="map-apply-sep-check" aria-hidden="true"><Check size={11} /></span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!uniformHyphenated}
            tabIndex={!uniformHyphenated ? 0 : -1}
            className="map-apply-sep-option"
            data-selected={!uniformHyphenated || undefined}
            onClick={() => onUniformHyphenatedChange(false)}
          >
            <span className="map-apply-sep-copy">
              <span>{t('applyPrefsCompact')}</span>
              <code>{compactSample}</code>
            </span>
            <span className="map-apply-sep-check" aria-hidden="true"><Check size={11} /></span>
          </button>
        </div>
        <p id={formatNoteId} className="map-apply-prefs-hint">
          <strong className="block font-semibold text-ink-secondary">{t('plainBoothFormatHeading')}</strong>
          {t('plainBoothFormatAutoMatchNote')}
        </p>
        <div className="map-apply-sep-preview" role="group" aria-label={t('applyPrefsPreview')} aria-live="polite">
          {/* Only the samples remount: the wrapper is the live region and has to stay in place */}
          <Fragment key={uniformHyphenated ? 'hyphen' : 'compact'}>
            {samples.map(sample => <code key={sample.full} data-flash={uniformHyphenated ? 'hyphen' : 'compact'}>
              {sample.prefixAndBlock}
              {sample.separator && <span className="map-apply-sep-token">{sample.separator}</span>}
              {sample.numberAndSuffix}
            </code>)}
          </Fragment>
        </div>
        <small className="map-apply-prefs-hint">
          {t('applyPrefsSeparatorHint')}
        </small>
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
                const effectiveHyphenated = override?.boothHyphenated ?? uniformHyphenated;
                const isCustom = Boolean(override?.mapName?.trim()) || override?.boothHyphenated !== undefined;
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
                          onClick={() => resetDayOverride(day.date)}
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
                        onChange={event => patchDayOverride(day.date, { mapName: event.currentTarget.value })}
                      />
                      <div className="map-apply-day-sep-toggle" role="group" aria-label={t('applyPrefsDaySepAria', { dayNumber: day.number })}>
                        <button
                          type="button"
                          aria-pressed={effectiveHyphenated}
                          aria-label={t('applyPrefsHyphenatedAria', { sample: hyphenSample })}
                          title={t('applyPrefsHyphenated')}
                          data-selected={effectiveHyphenated || undefined}
                          onClick={() => patchDayOverride(day.date, {
                            boothHyphenated: true === uniformHyphenated ? undefined : true,
                          })}
                        >
                          <code>{hyphenSample}</code>
                        </button>
                        <button
                          type="button"
                          aria-pressed={!effectiveHyphenated}
                          aria-label={t('applyPrefsCompactAria', { sample: compactSample })}
                          title={t('applyPrefsCompact')}
                          data-selected={!effectiveHyphenated || undefined}
                          onClick={() => patchDayOverride(day.date, {
                            boothHyphenated: false === uniformHyphenated ? undefined : false,
                          })}
                        >
                          <code>{compactSample}</code>
                        </button>
                      </div>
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
