import { useEffect, useId, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ExternalLink, Save, Share2 } from 'lucide-react';
import { Button, SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import {
  defaultActivityInitialPortalDefaults,
  type ActivityInitialPortalDefaults,
} from '../../lib/activity-lifecycle.ts';
import {
  allowedPrioritiesForEventMode,
  resolvePriorityDisplayTier,
  type DemandPriority,
} from '../../domain/priority.ts';
import { loadCustomerPortalLinks } from '../../lib/customer-portal/manager-links.ts';
import { cloneCustomerPortalFieldPolicy } from '../../lib/customer-portal/field-policy.ts';
import { updateCustomerPortalEventSettings } from '../../lib/customer-portal-event-settings.ts';
import type {
  CustomerPortalChatPermissionGrant,
  CustomerPortalFieldMode,
  CustomerPortalFieldPolicy,
  CustomerPortalNoticeConfig,
} from '../../lib/customer-portal/types.ts';
import type { CustomerPortalIntakeDefaults } from '../../lib/customer-portal-intake-model.ts';
import {
  expiryDaysToState,
  tryResolveExpiryDays,
  type ExpiryDaysChoice,
} from '../../lib/customer-portal-settings.ts';
import { operationId } from '../../lib/id.ts';
import { getLocale } from '../../i18n/index.ts';
import {
  getWorkspaceTranslator,
  useWorkspaceMessages,
  workspaceSummarizePortalPriority,
  type WorkspaceMessageKey,
} from '../../i18n/workspace.ts';
import { ActivitySwitch, ActivitySwitchRow, type ActivitySettingsPanelProps } from './ActivityMgmtTypes.tsx';

const FIELD_MODES: readonly CustomerPortalFieldMode[] = ['hidden', 'optional', 'required'];
const FIELD_MODE_KEYS: Record<CustomerPortalFieldMode, WorkspaceMessageKey> = {
  hidden: 'actFieldModeHidden', optional: 'actFieldModeOptional', required: 'actFieldModeRequired',
};
const CONFIG_FIELD_KEYS: Record<'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'note' | 'priority', WorkspaceMessageKey> = {
  referenceUnitPriceMinor: 'actFieldRefPrice',
  maxUnitPriceMinor: 'actFieldMaxPrice',
  note: 'actFieldOrderNote',
  priority: 'actFieldPriority',
};

interface PortalSettingsLoaded {
  revision: number;
  defaultAccessMode: 'editable' | 'read_only';
  defaultExpiryDays: number | null;
  allowRealtimeImport: boolean;
  cutoffLocked: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  notice: CustomerPortalNoticeConfig;
  defaultChatPermissions?: CustomerPortalChatPermissionGrant[];
  intakeDefaults?: CustomerPortalIntakeDefaults;
  sourceProfileId: string | null;
}

export function ActivityPortalDefaultsSection({ client, userId, teamId, event, disabled, onOpenPortalLinks, onBusy }: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  event: ActivitySettingsPanelProps['event'];
  disabled: boolean;
  onOpenPortalLinks?: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t, locale } = useWorkspaceMessages();
  const [loaded, setLoaded] = useState<PortalSettingsLoaded>();
  const [draft, setDraft] = useState<ActivityInitialPortalDefaults>(defaultActivityInitialPortalDefaults);
  const [expiryChoice, setExpiryChoice] = useState<ExpiryDaysChoice>('30d');
  const [customDaysText, setCustomDaysText] = useState<string>('14');
  const [policyExpanded, setPolicyExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const baseId = useId();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(''); setNotice('');
    void loadCustomerPortalLinks({ client, teamId, eventId: event.id, userId }, controller.signal)
      .then(response => {
        if (controller.signal.aborted) return;
        const settings = response.eventSettings;
        const next: PortalSettingsLoaded = {
          revision: settings.revision,
          defaultAccessMode: settings.defaultAccessMode,
          defaultExpiryDays: settings.defaultExpiryDays,
          allowRealtimeImport: settings.allowRealtimeImport,
          cutoffLocked: settings.cutoffLocked,
          fieldPolicy: cloneCustomerPortalFieldPolicy(settings.fieldPolicy),
          notice: {
            enabled: settings.notice.enabled,
            title: settings.notice.title,
            body: settings.notice.body,
            version: settings.notice.version,
            images: [...settings.notice.images],
          },
          ...(settings.defaultChatPermissions !== undefined ? { defaultChatPermissions: [...settings.defaultChatPermissions] } : {}),
          ...(settings.intakeDefaults !== undefined ? { intakeDefaults: settings.intakeDefaults } : {}),
          sourceProfileId: settings.sourceProfileId,
        };
        setLoaded(next);
        const expiryState = expiryDaysToState(next.defaultExpiryDays);
        setExpiryChoice(expiryState.choice);
        setCustomDaysText(expiryState.customDays);
        setDraft({
          defaultAccessMode: next.defaultAccessMode,
          defaultExpiryDays: next.defaultExpiryDays,
          allowRealtimeImport: next.allowRealtimeImport,
          cutoffLocked: next.cutoffLocked,
          fieldPolicy: cloneCustomerPortalFieldPolicy(next.fieldPolicy),
        });
      })
      .catch(cause => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtPortalLoadErr'));
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [client, teamId, userId, event.id, reload]);

  async function save() {
    if (!loaded || saving || disabled) return;
    const resolvedExpiry = tryResolveExpiryDays(expiryChoice, customDaysText);
    if (resolvedExpiry === 'invalid') {
      setError(getWorkspaceTranslator(getLocale())('mgmtPortalCustomDaysErr'));
      return;
    }
    setSaving(true); setError(''); setNotice(''); onBusy(true);
    try {
      await updateCustomerPortalEventSettings(
        { client, teamId, eventId: event.id, userId },
        {
          expectedRevision: loaded.revision,
          defaultAccessMode: draft.defaultAccessMode,
          defaultExpiryDays: resolvedExpiry,
          allowRealtimeImport: draft.allowRealtimeImport,
          cutoffLocked: draft.cutoffLocked,
          fieldPolicy: draft.fieldPolicy,
          notice: {
            enabled: loaded.notice.enabled,
            title: loaded.notice.title,
            body: loaded.notice.body,
            images: loaded.notice.images,
          },
          ...(loaded.defaultChatPermissions !== undefined ? { defaultChatPermissions: loaded.defaultChatPermissions } : {}),
          ...(loaded.intakeDefaults !== undefined ? { intakeDefaults: loaded.intakeDefaults } : {}),
          sourceProfileId: loaded.sourceProfileId,
        },
        operationId(),
        new AbortController().signal,
      );
      setNotice(getWorkspaceTranslator(getLocale())('mgmtPortalSaved'));
      setReload(value => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtSaveFailedRetry'));
    } finally {
      setSaving(false); onBusy(false);
    }
  }

  const priorityMode = event.priorityMode ?? 'three_tier';
  const handleChoiceChange = (choice: ExpiryDaysChoice) => {
    setExpiryChoice(choice);
    const resolved = tryResolveExpiryDays(choice, customDaysText);
    if (resolved !== 'invalid') setDraft(prev => ({ ...prev, defaultExpiryDays: resolved }));
  };
  const handleCustomDaysChange = (raw: string) => {
    setExpiryChoice('custom');
    setCustomDaysText(raw);
    const resolved = tryResolveExpiryDays('custom', raw);
    if (resolved !== 'invalid') setDraft(prev => ({ ...prev, defaultExpiryDays: resolved }));
  };
  const customDaysInvalid = expiryChoice === 'custom' && tryResolveExpiryDays('custom', customDaysText) === 'invalid';
  const allowedTiers = allowedPrioritiesForEventMode(priorityMode);
  const policy = draft.fieldPolicy;
  const currentAllowed = policy.allowedPriorities ?? [...allowedTiers];
  const setPolicy = (patch: Partial<CustomerPortalFieldPolicy>) => {
    setDraft({ ...draft, fieldPolicy: { ...policy, ...patch } });
  };
  const togglePriorityTier = (tier: DemandPriority) => {
    const base = currentAllowed.filter(item => allowedTiers.includes(item));
    const nextSet = base.includes(tier) ? base.filter(item => item !== tier) : [...base, tier];
    if (nextSet.length === 0) return;
    setPolicy({ allowedPriorities: allowedTiers.filter(item => nextSet.includes(item)) });
  };
  const configurableFields = ['referenceUnitPriceMinor', 'maxUnitPriceMinor', 'note', 'priority'] as const;
  const policyBodyId = `${baseId}-policy`;
  const fieldsDisabled = disabled || saving || !event.canManage;

  return (
    <section className="activity-panel-section activity-portal-section" aria-labelledby={`${event.id}-portal`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-portal`}><Share2 size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{t('actPortalGroupAria')}</h3>
        {onOpenPortalLinks && (
          <Button variant="ghost" size="sm" scene="crisp" onClick={onOpenPortalLinks}>
            {t('mgmtPortalFullPageBtn')}<ExternalLink size={13} aria-hidden="true" />
          </Button>
        )}
      </div>
      {loading ? (
        <p className="activity-panel-help" role="status">{t('mgmtPortalLoading')}</p>
      ) : !loaded ? (
        <>
          <p className="activity-panel-alert" role="alert">{error || t('mgmtPortalLoadErr')}</p>
          <div>
            <Button variant="secondary" size="sm" scene="crisp" onClick={() => setReload(v => v + 1)}>{t('commonRetry')}</Button>
          </div>
        </>
      ) : (
        <div className="activity-portal-form" role="group" aria-label={t('mgmtPortalGroupAria')}>
          <fieldset disabled={fieldsDisabled} className="activity-flat-section" aria-labelledby={`${baseId}-g1`}>
            <h4 className="activity-flat-title" id={`${baseId}-g1`}>{t('actPortalGroupAccessExpiry')}</h4>
            <div className="activity-inline-row">
              <span className="activity-row-text">
                <strong id={`${baseId}-access`}>{t('actPortalDefaultAccess')}</strong>
                <small>{t('actPortalDefaultAccessHelp')}</small>
              </span>
              <SegmentedControl<'editable' | 'read_only'> scene="crisp" size="sm"
                aria-labelledby={`${baseId}-access`}
                value={draft.defaultAccessMode}
                onValueChange={mode => setDraft({ ...draft, defaultAccessMode: mode })}>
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
                onValueChange={handleChoiceChange}>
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
                    value={customDaysText} placeholder="1–365"
                    aria-invalid={customDaysInvalid || undefined}
                    onChange={ev => handleCustomDaysChange(ev.currentTarget.value)} />
                  <span aria-hidden="true">{t('actPortalDaysUnit')}</span>
                </div>
                {customDaysInvalid && (
                  <small className="activity-panel-help" role="alert">{t('actPortalCustomDaysAlert')}</small>
                )}
              </div>
            )}
          </fieldset>

          <fieldset disabled={fieldsDisabled} className="activity-flat-section" aria-labelledby={`${baseId}-g2`}>
            <h4 className="activity-flat-title" id={`${baseId}-g2`}>{t('actPortalGroupSyncCutoff')}</h4>
            <div className="activity-policy-rows">
              <ActivitySwitchRow title={t('actPortalRealtimeTitle')}
                description={t('actPortalRealtimeDesc')}
                checked={draft.allowRealtimeImport}
                onCheckedChange={checked => setDraft({ ...draft, allowRealtimeImport: checked })} />
              <ActivitySwitchRow title={t('actPortalCutoffTitle')}
                description={t('actPortalCutoffDesc')}
                checked={draft.cutoffLocked}
                onCheckedChange={checked => setDraft({ ...draft, cutoffLocked: checked })} />
            </div>
          </fieldset>

          <div className="activity-flat-section">
            <div className="activity-flat-head">
              <span className="activity-row-text">
                <strong className="activity-flat-title" id={`${baseId}-g3`}>{t('actPortalGroupFieldPolicy')}</strong>
                <small>{workspaceSummarizePortalPriority(priorityMode, policy, event.priorityDisplayStyle, locale)}</small>
              </span>
              <label className="activity-switch-inline">
                <span>{t('actPortalExpandFields')}</span>
                <ActivitySwitch checked={policyExpanded} onCheckedChange={setPolicyExpanded}
                  aria-controls={policyExpanded ? policyBodyId : undefined} />
              </label>
            </div>
            {policyExpanded && (
              <fieldset disabled={fieldsDisabled} className="activity-policy-rows" id={policyBodyId}
                aria-labelledby={`${baseId}-g3`}>
                <ActivitySwitchRow title={t('actPortalAllowAdd')} checked={policy.allowAdd}
                  onCheckedChange={checked => setPolicy({ allowAdd: checked })} />
                <ActivitySwitchRow title={t('actPortalAllowRemove')} checked={policy.allowRemove}
                  onCheckedChange={checked => setPolicy({ allowRemove: checked })} />
                {configurableFields.map(field => (
                  <div className="activity-policy-row" key={field} data-mode={policy[field]}>
                    <span className="activity-row-text">
                      <strong id={`${baseId}-field-${field}`}>{t(CONFIG_FIELD_KEYS[field])}</strong>
                    </span>
                    <SegmentedControl<CustomerPortalFieldMode> scene="crisp" size="sm" value={policy[field]}
                      aria-labelledby={`${baseId}-field-${field}`}
                      onValueChange={mode => setPolicy({ [field]: mode } as Partial<CustomerPortalFieldPolicy>)}>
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
                          <button type="button" key={tier} className="activity-priority-pill" aria-pressed={active}
                            onClick={() => togglePriorityTier(tier)}>
                            {resolvePriorityDisplayTier(tier, priorityMode, event.priorityDisplayStyle, locale).label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </fieldset>
            )}
          </div>

          {error && <p className="activity-panel-alert" role="alert">{error}</p>}
          {notice && <p className="activity-panel-help" role="status">{notice}</p>}
          <div className="activity-action-bar">
            <Button variant="primary" size="sm" scene="crisp" loading={saving}
              disabled={fieldsDisabled}
              onClick={() => void save()}>
              <Save size={13} aria-hidden="true" />{t('mgmtSavePortalBtn')}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
