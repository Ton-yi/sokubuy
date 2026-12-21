import { useId } from 'react';
import { CalendarDays, Check, ChevronRight, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import type { HallRow } from '../../lib/event-maps.ts';
import {
  formatBoothSeparatorSample,
  type PerDayApplyOverride,
} from '../../lib/map-lifecycle-preferences.ts';
import { formatShortEventDay } from '../../lib/map-multiday.ts';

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
  const nameInputId = useId();
  const hyphenSample = formatBoothSeparatorSample(template, true);
  const compactSample = formatBoothSeparatorSample(template, false);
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
        <span>套用首选项</span>
      </legend>

      <div className="map-apply-prefs-field">
        <label htmlFor={nameInputId}>活动地图显示名称</label>
        <input
          id={nameInputId}
          type="text"
          maxLength={200}
          value={uniformName}
          placeholder={`默认：${hall.name}`}
          onChange={event => onUniformNameChange(event.currentTarget.value)}
        />
      </div>

      <div className="map-apply-prefs-field">
        <span className="map-apply-prefs-label">摊位号分隔符</span>
        <div className="map-apply-sep-group" role="radiogroup" aria-label="摊位号分隔符">
          <button
            type="button"
            role="radio"
            aria-checked={uniformHyphenated}
            className="map-apply-sep-option"
            data-selected={uniformHyphenated || undefined}
            onClick={() => onUniformHyphenatedChange(true)}
          >
            <span className="map-apply-sep-copy">
              <span>带连字符</span>
              <code>{hyphenSample}</code>
            </span>
            <span className="map-apply-sep-check" aria-hidden="true"><Check size={11} /></span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!uniformHyphenated}
            className="map-apply-sep-option"
            data-selected={!uniformHyphenated || undefined}
            onClick={() => onUniformHyphenatedChange(false)}
          >
            <span className="map-apply-sep-copy">
              <span>无连字符</span>
              <code>{compactSample}</code>
            </span>
            <span className="map-apply-sep-check" aria-hidden="true"><Check size={11} /></span>
          </button>
        </div>
        <small className="map-apply-prefs-hint">
          生成的摊位编号与活动草稿按所选格式套用。
        </small>
      </div>

      {multiDaySelected && (
        <div className="map-apply-prefs-multiday">
          <p className="map-apply-sync-banner">
            <CalendarDays size={13} aria-hidden="true" />
            <span>一键同步：名称与分隔符套用到全部 <strong>{datedDays.length}</strong> 个举办日</span>
          </p>
          <details className="map-apply-day-overrides">
            <summary>
              <ChevronRight size={14} aria-hidden="true" className="map-apply-overrides-chevron" />
              <span>单独调整特定日程</span>
              {activeOverrideCount > 0 && (
                <span className="map-apply-overrides-badge">已独立覆盖 {activeOverrideCount} 天</span>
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
                      <strong>第{day.number}天</strong>
                      <span className="map-apply-day-date">{formatShortEventDay(day.date)}</span>
                      {isCustom && (
                        <button
                          type="button"
                          className="map-apply-day-reset"
                          aria-label={`第${day.number}天恢复跟随统一设定`}
                          title="恢复跟随统一设定"
                          onClick={() => resetDayOverride(day.date)}
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                          <span>恢复统一</span>
                        </button>
                      )}
                    </div>
                    <div className="map-apply-day-override-controls">
                      <input
                        type="text"
                        maxLength={200}
                        aria-label={`第${day.number}天地图显示名称`}
                        value={override?.mapName ?? ''}
                        placeholder={uniformName.trim() || hall.name}
                        onChange={event => patchDayOverride(day.date, { mapName: event.currentTarget.value })}
                      />
                      <div className="map-apply-day-sep-toggle" role="group" aria-label={`第${day.number}天摊位号分隔符`}>
                        <button
                          type="button"
                          aria-pressed={effectiveHyphenated}
                          aria-label={`带连字符 ${hyphenSample}`}
                          title="带连字符"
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
                          aria-label={`无连字符 ${compactSample}`}
                          title="无连字符"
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
