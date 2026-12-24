import { useEffect, useId, useRef, useState } from 'react';
import {
  STANDARD_PRIORITY_DISPLAY_LABELS,
  allowedPrioritiesForEventMode,
  type DemandPriority,
  type EventPriorityMode,
} from '../../domain/priority.ts';
import type { ActivityInitialPortalDefaults } from '../../lib/activity-lifecycle.ts';
import {
  expiryDaysToState,
  tryResolveExpiryDays,
  type ExpiryDaysChoice,
} from '../../lib/customer-portal-settings.ts';
import type { CustomerPortalFieldMode, CustomerPortalFieldPolicy } from '../../lib/customer-portal.ts';
import {
  useWorkspaceMessages,
  workspaceSummarizePortalPriority,
} from '../../i18n/workspace.ts';
import { SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { ActivitySwitch, ActivitySwitchRow } from './ActivityMgmtTypes.tsx';
import { CONFIG_FIELD_KEYS, FIELD_MODES, FIELD_MODE_KEYS } from './ActivityCreateHelpers.tsx';

export function PortalDefaultsEditor({ priorityMode, value, onChange, disabled, onExpiryInvalidChange }: {
  priorityMode: EventPriorityMode;
  value: ActivityInitialPortalDefaults;
  onChange: (v: ActivityInitialPortalDefaults) => void;
  disabled: boolean;
  onExpiryInvalidChange?: ((invalid: boolean) => void) | undefined;
}) {
  const { t, locale } = useWorkspaceMessages();
  const initialExpiry = expiryDaysToState(value.defaultExpiryDays);
  const [expiryChoice, setExpiryChoice] = useState<ExpiryDaysChoice>(initialExpiry.choice);
  const [customDaysText, setCustomDaysText] = useState<string>(initialExpiry.customDays);
  const [policyExpanded, setPolicyExpanded] = useState(false);
  const baseId = useId();
  const lastEmittedExpiry = useRef<number | null>(value.defaultExpiryDays);

  useEffect(() => {
    if (value.defaultExpiryDays !== lastEmittedExpiry.current) {
      const next = expiryDaysToState(value.defaultExpiryDays);
      setExpiryChoice(next.choice);
      setCustomDaysText(next.customDays);
      lastEmittedExpiry.current = value.defaultExpiryDays;
    }
  }, [value.defaultExpiryDays]);

  const handleChoiceChange = (choice: ExpiryDaysChoice) => {
    setExpiryChoice(choice);
    const resolved = tryResolveExpiryDays(choice, customDaysText);
    if (resolved !== 'invalid') {
      lastEmittedExpiry.current = resolved;
      onChange({ ...value, defaultExpiryDays: resolved });
    }
  };
  const handleCustomDaysChange = (raw: string) => {
    setExpiryChoice('custom');
    setCustomDaysText(raw);
    const resolved = tryResolveExpiryDays('custom', raw);
    if (resolved !== 'invalid') {
      lastEmittedExpiry.current = resolved;
      onChange({ ...value, defaultExpiryDays: resolved });
    }
  };
  const customDaysInvalid = expiryChoice === 'custom' && tryResolveExpiryDays('custom', customDaysText) === 'invalid';

  const invalidCallbackRef = useRef(onExpiryInvalidChange);
  invalidCallbackRef.current = onExpiryInvalidChange;
  useEffect(() => { invalidCallbackRef.current?.(customDaysInvalid); }, [customDaysInvalid]);

  const allowedTiers = allowedPrioritiesForEventMode(priorityMode);
  const policy = value.fieldPolicy;
  const currentAllowed = policy.allowedPriorities ?? [...allowedTiers];
  const setPolicy = (patch: Partial<CustomerPortalFieldPolicy>) => {
    onChange({ ...value, fieldPolicy: { ...policy, ...patch } });
  };
  const togglePriorityTier = (tier: DemandPriority) => {
    const base = currentAllowed.filter(item => allowedTiers.includes(item));
    const nextSet = base.includes(tier) ? base.filter(item => item !== tier) : [...base, tier];
    if (nextSet.length === 0) return;
    const ordered = allowedTiers.filter(item => nextSet.includes(item));
    setPolicy({ allowedPriorities: ordered });
  };
  const configurableFields = ['referenceUnitPriceMinor', 'maxUnitPriceMinor', 'note', 'priority'] as const;
  const policyBodyId = `${baseId}-policy`;
  const priorityLabels = STANDARD_PRIORITY_DISPLAY_LABELS[locale];
  return (
    <div className="activity-portal-form" role="group" aria-label={t('actPortalGroupAria')}>
      <fieldset disabled={disabled} className="activity-flat-section" aria-labelledby={`${baseId}-g1`}>
        <h4 className="activity-flat-title" id={`${baseId}-g1`}>{t('actPortalGroupAccessExpiry')}</h4>
        <div className="activity-inline-row">
          <span className="activity-row-text">
            <strong id={`${baseId}-access`}>{t('actPortalDefaultAccess')}</strong>
            <small>{t('actPortalDefaultAccessHelp')}</small>
          </span>
          <SegmentedControl<'editable' | 'read_only'> scene="crisp" size="sm" value={value.defaultAccessMode}
            aria-labelledby={`${baseId}-access`}
            onValueChange={mode => onChange({ ...value, defaultAccessMode: mode })} disabled={disabled}>
            <SegmentedControlItem value="editable">{t('actPortalAccessEditable')}</SegmentedControlItem>
            <SegmentedControlItem value="read_only">{t('actPortalAccessReadOnly')}</SegmentedControlItem>
          </SegmentedControl>
        </div>
        <div className="activity-inline-row">
          <span className="activity-row-text">
            <strong id={`${baseId}-expiry`}>{t('actPortalDefaultExpiry')}</strong>
            <small>{t('actPortalDefaultExpiryHelp')}</small>
          </span>
          <SegmentedControl<ExpiryDaysChoice> scene="crisp" size="sm" value={expiryChoice}
            aria-labelledby={`${baseId}-expiry`}
            onValueChange={handleChoiceChange} disabled={disabled}>
            <SegmentedControlItem value="7d">{t('actPortalExpiry7d')}</SegmentedControlItem>
            <SegmentedControlItem value="30d">{t('actPortalExpiry30d')}</SegmentedControlItem>
            <SegmentedControlItem value="none">{t('actPortalExpiryNone')}</SegmentedControlItem>
            <SegmentedControlItem value="custom">{t('actPortalExpiryCustom')}</SegmentedControlItem>
          </SegmentedControl>
        </div>
        {expiryChoice === 'custom' && (
          <div className="activity-inline-subrow">
            <label htmlFor={`${baseId}-custom-days`}>{t('actPortalCustomDaysLabel')}</label>
            <div className="activity-input-suffix">
              <input id={`${baseId}-custom-days`} type="text" inputMode="numeric"
                className="activity-panel-input ui-num"
                value={customDaysText} disabled={disabled} placeholder="1–365"
                aria-invalid={customDaysInvalid || undefined}
                onChange={event => handleCustomDaysChange(event.currentTarget.value)} />
              <span aria-hidden="true">{t('actPortalDaysUnit')}</span>
            </div>
            {customDaysInvalid && (
              <small className="activity-panel-help" role="alert">{t('actPortalCustomDaysAlert')}</small>
            )}
          </div>
        )}
      </fieldset>

      <fieldset disabled={disabled} className="activity-flat-section" aria-labelledby={`${baseId}-g2`}>
        <h4 className="activity-flat-title" id={`${baseId}-g2`}>{t('actPortalGroupSyncCutoff')}</h4>
        <div className="activity-policy-rows">
          <ActivitySwitchRow title={t('actPortalRealtimeTitle')}
            description={t('actPortalRealtimeDesc')}
            checked={value.allowRealtimeImport} disabled={disabled}
            onCheckedChange={checked => onChange({ ...value, allowRealtimeImport: checked })} />
          <ActivitySwitchRow title={t('actPortalCutoffTitle')}
            description={t('actPortalCutoffDesc')}
            checked={value.cutoffLocked} disabled={disabled}
            onCheckedChange={checked => onChange({ ...value, cutoffLocked: checked })} />
        </div>
      </fieldset>

      <div className="activity-flat-section">
        <div className="activity-flat-head">
          <span className="activity-row-text">
            <strong className="activity-flat-title" id={`${baseId}-g3`}>{t('actPortalGroupFieldPolicy')}</strong>
            <small>{workspaceSummarizePortalPriority(priorityMode, policy, null, locale)}</small>
          </span>
          <label className="activity-switch-inline">
            <span>{t('actPortalExpandFields')}</span>
            <ActivitySwitch checked={policyExpanded} onCheckedChange={setPolicyExpanded}
              aria-controls={policyExpanded ? policyBodyId : undefined} />
          </label>
        </div>
        {policyExpanded && (
          <fieldset disabled={disabled} className="activity-policy-rows" id={policyBodyId}
            aria-labelledby={`${baseId}-g3`}>
            <ActivitySwitchRow title={t('actPortalAllowAdd')} checked={policy.allowAdd} disabled={disabled}
              onCheckedChange={checked => setPolicy({ allowAdd: checked })} />
            <ActivitySwitchRow title={t('actPortalAllowRemove')} checked={policy.allowRemove} disabled={disabled}
              onCheckedChange={checked => setPolicy({ allowRemove: checked })} />
            {configurableFields.map(field => (
              <div className="activity-policy-row" key={field} data-mode={policy[field]}>
                <span className="activity-row-text">
                  <strong id={`${baseId}-field-${field}`}>{t(CONFIG_FIELD_KEYS[field])}</strong>
                </span>
                <SegmentedControl<CustomerPortalFieldMode> scene="crisp" size="sm" value={policy[field]}
                  aria-labelledby={`${baseId}-field-${field}`}
                  onValueChange={mode => setPolicy({ [field]: mode } as Partial<CustomerPortalFieldPolicy>)}
                  disabled={disabled}>
                  {FIELD_MODES.map(mode => (
                    <SegmentedControlItem key={mode} value={mode}>{t(FIELD_MODE_KEYS[mode])}</SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
            ))}
            {priorityMode !== 'off' && policy.priority !== 'hidden' && allowedTiers.length > 0 && (
              <div className="activity-policy-row">
                <span className="activity-row-text">
                  <strong id={`${baseId}-tiers`}>{t('actPortalAllowedTiers')}</strong>
                </span>
                <div className="activity-priority-pills" role="group" aria-labelledby={`${baseId}-tiers`}>
                  {allowedTiers.map(tier => {
                    const active = currentAllowed.includes(tier);
                    return (
                      <button type="button" key={tier} className="activity-priority-pill"
                        aria-pressed={active} disabled={disabled}
                        onClick={() => togglePriorityTier(tier)}>
                        {priorityLabels[tier]}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </fieldset>
        )}
      </div>
    </div>
  );
}
