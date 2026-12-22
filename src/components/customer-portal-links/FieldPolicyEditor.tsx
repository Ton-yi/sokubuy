import { type EventPriorityMode, type DemandPriority, FIVE_TIER_PRIORITIES, THREE_TIER_PRIORITIES, resolveEffectivePortalPriorities, allowedPrioritiesForEventMode, normalizeAllowedPriorities } from '../../domain/priority.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';
import { Fragment } from 'react';
import { Sparkles, Check } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { type CustomerPortalFieldPolicy, cloneCustomerPortalFieldPolicy, type CustomerPortalAccessMode, type CustomerPortalFieldMode } from '../../lib/customer-portal.ts';
import { derivePortalAiEditorState, setPortalAiAutofillEnabled, selectAllPortalAiModels, togglePortalAiModel, setPortalAiVisionAllowed, setPortalCatalogImageUploadAllowed } from '../../lib/portal-ai-policy-editor.ts';
import { TWEET_AI_MODELS, TWEET_AI_MODEL_LABELS } from '../../lib/tweet-ai-autofill.ts';
import { SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { getConfigurableFields, getPriorityFieldDescriptions, getFieldModeLabels } from './model.ts';

export function policyForSubmit(
  policy: CustomerPortalFieldPolicy,
  supportsPriorityControls: boolean,
): CustomerPortalFieldPolicy {
  const cloned = cloneCustomerPortalFieldPolicy(policy);
  if (supportsPriorityControls) return cloned;
  const { allowedPriorities: _unused, ...legacy } = cloned;
  return legacy;
}

export function FieldPolicyEditor({
  value,
  onChange,
  showProductQuickPresets = true,
  onShowProductQuickPresetsChange,
  showProductQuickPresetsDisabled = false,
  accessMode,
  idPrefix,
  compact = false,
  disabled = false,
  eventPriorityMode,
  supportsPriorityControls = true,
}: {
  value: CustomerPortalFieldPolicy;
  onChange: (next: CustomerPortalFieldPolicy) => void;
  showProductQuickPresets?: boolean;
  onShowProductQuickPresetsChange?: (next: boolean) => void;
  showProductQuickPresetsDisabled?: boolean;
  accessMode?: CustomerPortalAccessMode;
  idPrefix: string;
  compact?: boolean;
  disabled?: boolean;
  eventPriorityMode: EventPriorityMode;
  supportsPriorityControls?: boolean;
}) {
  const { locale, t } = useTasksMessages();
  const configurableFields = getConfigurableFields(locale);
  const priorityFieldDescriptions = getPriorityFieldDescriptions(locale);
  const fieldModeLabels = getFieldModeLabels(locale);
  const readOnly = accessMode === 'read_only';
  const priorityDisplay = usePriorityDisplayStyle();
  const priorityOff = eventPriorityMode === 'off';
  const aiState = derivePortalAiEditorState(value);
  const tierSet: readonly DemandPriority[] =
    eventPriorityMode === 'five_tier' ? FIVE_TIER_PRIORITIES : THREE_TIER_PRIORITIES;
  const effectiveAllowed = resolveEffectivePortalPriorities(eventPriorityMode, value.allowedPriorities);
  const effectiveSet = new Set<DemandPriority>(effectiveAllowed);
  const fullDefault = allowedPrioritiesForEventMode(eventPriorityMode);
  const matchesFullDefault =
    effectiveAllowed.length === fullDefault.length &&
    fullDefault.every(tier => effectiveSet.has(tier));
  const matchesThreeTier =
    eventPriorityMode === 'five_tier' &&
    effectiveAllowed.length === THREE_TIER_PRIORITIES.length &&
    THREE_TIER_PRIORITIES.every(tier => effectiveSet.has(tier));

  const applyAllowed = (next: readonly DemandPriority[]) => {
    onChange({ ...value, allowedPriorities: normalizeAllowedPriorities(next) });
  };

  const toggleTier = (tier: DemandPriority) => {
    if (effectiveSet.has(tier)) {
      if (effectiveSet.size <= 1) return;
      applyAllowed(effectiveAllowed.filter(active => active !== tier));
      return;
    }
    applyAllowed([...effectiveAllowed, tier]);
  };

  const handlePriorityModeChange = (nextMode: CustomerPortalFieldMode) => {
    const nextValue: CustomerPortalFieldPolicy = { ...value, priority: nextMode };
    if (supportsPriorityControls && nextMode !== 'hidden' && !priorityOff) {
      const currentEffective = resolveEffectivePortalPriorities(eventPriorityMode, value.allowedPriorities);
      if (currentEffective.length === 0) {
        nextValue.allowedPriorities = [...allowedPrioritiesForEventMode(eventPriorityMode)];
      }
    }
    onChange(nextValue);
  };

  return (
    <div className="portal-page__policy-editor" data-compact={compact || undefined} data-readonly={readOnly || undefined}>
      <div className="portal-page__subblock-head">
        <div>
          <strong>{t('cpfHeading')}</strong>
          <p className="portal-page__hint">{t('cpfSubtitle')}</p>
        </div>
        <span className="portal-page__fixed-pill">{t('cpfCoreRequiredBadge')}</span>
      </div>

      {readOnly && (
        <p className="portal-page__readonly-note" role="note">
          {t('cpfReadonlyPreviewHint')}
        </p>
      )}

      <div className="portal-page__policy-rows">
        <label className="portal-page__policy-row portal-page__policy-row--switch"
          data-checked={value.allowAdd || undefined}>
          <span className="portal-page__policy-row-text">
            <strong>{t('cpfAllowAddTitle')}</strong>
            <small>{t('cpfAllowAddDesc')}</small>
          </span>
          <span className="portal-page__toggle">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value.allowAdd}
              onChange={event => onChange({ ...value, allowAdd: event.currentTarget.checked })}
            />
            <span className="portal-page__toggle-track" aria-hidden="true" />
          </span>
        </label>

        <label className="portal-page__policy-row portal-page__policy-row--switch"
          data-checked={value.allowRemove || undefined}>
          <span className="portal-page__policy-row-text">
            <strong>{t('cpfAllowRemoveTitle')}</strong>
            <small>{t('cpfAllowRemoveDesc')}</small>
          </span>
          <span className="portal-page__toggle">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value.allowRemove}
              onChange={event => onChange({ ...value, allowRemove: event.currentTarget.checked })}
            />
            <span className="portal-page__toggle-track" aria-hidden="true" />
          </span>
        </label>

        {onShowProductQuickPresetsChange && (
          <label
            className="portal-page__policy-row portal-page__policy-row--switch"
            htmlFor={`${idPrefix}-show-product-quick-presets`}
            data-checked={showProductQuickPresets || undefined}
            data-disabled-soft={showProductQuickPresetsDisabled || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>{t('cpfShowQuickPresetsTitle')}</strong>
              <small>
                {showProductQuickPresetsDisabled
                  ? t('cpfQuickPresetsUnsupportedDesc')
                  : t('cpfQuickPresetsDesc')}
              </small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-show-product-quick-presets`}
                type="checkbox"
                disabled={disabled || showProductQuickPresetsDisabled}
                checked={showProductQuickPresets}
                onChange={event => onShowProductQuickPresetsChange(event.currentTarget.checked)}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>
        )}

        {configurableFields.map(field => {
          if (field.key === 'priority' && priorityOff) return null;
          const mode = value[field.key];
          const labelId = `${idPrefix}-field-${field.key}`;
          const description =
            field.key === 'priority' ? priorityFieldDescriptions[eventPriorityMode] : field.description;
          const onModeChange = (nextMode: CustomerPortalFieldMode) => {
            if (field.key === 'priority') {
              handlePriorityModeChange(nextMode);
              return;
            }
            onChange({ ...value, [field.key]: nextMode });
          };
          const showPriorityTiers = supportsPriorityControls && field.key === 'priority' && !priorityOff && mode !== 'hidden';
          const lastActive = effectiveSet.size <= 1;
          return (
            <Fragment key={field.key}>
              <div className="portal-page__policy-row" data-mode={mode}>
                <div className="portal-page__policy-row-text">
                  <strong id={labelId}>{field.label}</strong>
                  <small>{description}</small>
                </div>
                <SegmentedControl<CustomerPortalFieldMode>
                  aria-labelledby={labelId}
                  size="sm"
                  scene="crisp"
                  disabled={disabled}
                  value={mode}
                  onValueChange={onModeChange}
                >
                  {(['hidden', 'optional', 'required'] as CustomerPortalFieldMode[]).map(option => (
                    <SegmentedControlItem key={option} value={option}>
                      {fieldModeLabels[option]}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
              {showPriorityTiers && (
                <div className="portal-page__policy-row portal-page__policy-row--tiers" data-mode={mode}>
                  <div className="portal-page__priority-tiers-head">
                    <span className="portal-page__priority-tiers-label">{t('cpfAllowedPrioritiesHeading')}</span>
                    {eventPriorityMode === 'five_tier' && (
                      <div className="portal-page__priority-quick">
                        <button
                          type="button"
                          className="portal-page__priority-quick-pill"
                          data-active={matchesThreeTier || undefined}
                          aria-pressed={matchesThreeTier}
                          disabled={disabled}
                          onClick={() => applyAllowed(THREE_TIER_PRIORITIES)}
                        >
                          {t('cpfThreeTiersBtn')}
                        </button>
                        <button
                          type="button"
                          className="portal-page__priority-quick-pill"
                          data-active={matchesFullDefault || undefined}
                          aria-pressed={matchesFullDefault}
                          disabled={disabled}
                          onClick={() => applyAllowed(FIVE_TIER_PRIORITIES)}
                        >
                          {t('cpfFiveTiersBtn')}
                        </button>
                      </div>
                    )}
                    {eventPriorityMode === 'three_tier' && !matchesFullDefault && (
                      <div className="portal-page__priority-quick">
                        <button
                          type="button"
                          className="portal-page__priority-quick-pill"
                          data-active={matchesFullDefault || undefined}
                          aria-pressed={matchesFullDefault}
                          disabled={disabled}
                          onClick={() => applyAllowed(THREE_TIER_PRIORITIES)}
                        >
                          {t('cpfThreeTiersAllBtn')}
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="portal-page__priority-tiers" role="group" aria-label={t('cpfAllowedPrioritiesHeading')}>
                    {tierSet.map(tier => {
                      const active = effectiveSet.has(tier);
                      const lockedActive = active && lastActive;
                      return (
                        <button
                          key={tier}
                          type="button"
                          className="portal-page__priority-tier"
                          data-tier={tier}
                          aria-pressed={active}
                          aria-disabled={lockedActive || undefined}
                          disabled={disabled}
                          title={lockedActive ? t('cpfAtLeastOneTierHint') : undefined}
                          onClick={() => toggleTier(tier)}
                        >
                          {priorityDisplay.resolveLabel(tier, { mode: eventPriorityMode })}
                        </button>
                      );
                    })}
                  </div>
                  {lastActive && (
                    <small className="portal-page__priority-tiers-hint">{t('cpfAtLeastOneTierHint')}</small>
                  )}
                </div>
              )}
            </Fragment>
          );
        })}
      </div>

      <small className="portal-page__hint">
        {t('cpfFieldModeLegend')}
      </small>

      <div className="portal-page__ai-section" data-add-disabled={aiState.inactiveBecauseAllowAddOff || undefined}>
        <div className="portal-page__subblock-head">
          <div>
            <strong className="portal-page__ai-section-title">
              <Sparkles size={14} aria-hidden="true" />
              <span>{t('cpfAiSectionHeading')}</span>
            </strong>
            <p className="portal-page__hint">
              {t('cpfAiSectionSubtitle')}
            </p>
          </div>
          <span
            className="portal-page__ai-status-pill"
            data-state={aiState.aiAutofillEnabled ? 'on' : 'off'}
          >
            {aiState.aiAutofillEnabled
              ? (aiState.allModelsSelected ? t('cpfAiBadgeAllModels') : t('cpfAiBadgeCountModels', { count: aiState.selectedModels.length }))
              : t('cpfAiBadgeOff')}
          </span>
        </div>

        {aiState.inactiveBecauseAllowAddOff && (
          <p className="portal-page__readonly-note portal-page__ai-add-note" role="note">
            {t('cpfAiAddOffHint')}
          </p>
        )}

        <div className="portal-page__policy-rows">
          <label
            className="portal-page__policy-row portal-page__policy-row--switch"
            htmlFor={`${idPrefix}-ai-autofill-enabled`}
            data-checked={aiState.aiAutofillEnabled || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>{t('cpfAiAllowToggleTitle')}</strong>
              <small>
                {t('cpfAiAllowToggleDesc')}
              </small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-ai-autofill-enabled`}
                type="checkbox"
                disabled={disabled}
                checked={aiState.aiAutofillEnabled}
                onChange={event => onChange(setPortalAiAutofillEnabled(value, event.currentTarget.checked))}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>

          <div
            className="portal-page__policy-row portal-page__policy-row--tiers portal-page__policy-row--ai-models"
            data-ai-off={!aiState.aiAutofillEnabled || undefined}
          >
            <div className="portal-page__priority-tiers-head">
              <span className="portal-page__priority-tiers-label" id={`${idPrefix}-ai-models-label`}>
                {t('cpfAiModelsHeading')}
              </span>
              {!aiState.allModelsSelected && (
                <div className="portal-page__priority-quick">
                  <button
                    type="button"
                    className="portal-page__priority-quick-pill"
                    disabled={disabled}
                    onClick={() => onChange(selectAllPortalAiModels(value))}
                  >
                    {t('aiSelectAll')}
                  </button>
                </div>
              )}
            </div>

            <div
              className="portal-page__priority-tiers portal-page__ai-models"
              role="group"
              aria-labelledby={`${idPrefix}-ai-models-label`}
            >
              {TWEET_AI_MODELS.map(modelId => {
                const active = aiState.selectedModelSet.has(modelId);
                return (
                  <button
                    key={modelId}
                    type="button"
                    className="portal-page__priority-tier portal-page__ai-model-chip"
                    data-model={modelId}
                    aria-pressed={active}
                    disabled={disabled}
                    onClick={() => onChange(togglePortalAiModel(value, modelId))}
                  >
                    {active && <Check size={12} className="portal-page__ai-model-check" aria-hidden="true" />}
                    <span>{TWEET_AI_MODEL_LABELS[modelId]}</span>
                  </button>
                );
              })}
            </div>

            {aiState.noModelsSelected && (
              <p className="portal-page__ai-empty-warn" role="status">
                {t('cpfAiNoModelSelectedWarn')}
              </p>
            )}
            <small className="portal-page__priority-tiers-hint">
              {t('cpfAiModelsHint')}
            </small>
          </div>

          <label
            className="portal-page__policy-row portal-page__policy-row--switch portal-page__policy-row--ai-vision"
            htmlFor={`${idPrefix}-ai-vision`}
            data-checked={(aiState.aiAutofillEnabled && aiState.allowAiVision) || undefined}
            data-disabled-soft={aiState.visionControlDisabled || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>{t('cpfAiVisionToggleTitle')}</strong>
              <small>{t('cpfAiVisionToggleDesc')}</small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-ai-vision`}
                type="checkbox"
                disabled={disabled || aiState.visionControlDisabled}
                checked={aiState.allowAiVision}
                onChange={event => onChange(setPortalAiVisionAllowed(value, event.currentTarget.checked))}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>

          <label
            className="portal-page__policy-row portal-page__policy-row--switch portal-page__policy-row--catalog-upload"
            htmlFor={`${idPrefix}-catalog-upload`}
            data-checked={aiState.allowCatalogImageUpload || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>{t('cpfAiCatalogBackfillTitle')}</strong>
              <small>
                {t('cpfAiCatalogBackfillDesc')}
              </small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-catalog-upload`}
                type="checkbox"
                disabled={disabled}
                checked={aiState.allowCatalogImageUpload}
                onChange={event => onChange(setPortalCatalogImageUploadAllowed(value, event.currentTarget.checked))}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}
