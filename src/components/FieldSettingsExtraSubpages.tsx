import { resolveActiveDeferralLists } from '../lib/event-preferences.ts';
import { DeferralModeSection, DeferralListEditor } from './field/DeferralModeAndListEditor.tsx';
import { useFieldV090Messages, formatDeferralListDisplayName } from '../i18n/field-v090-wave1.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, BookmarkCheck, Clock, Eye, GripVertical, ListOrdered, LoaderCircle, Lock, PanelBottom, Plus,
  RotateCw, Smartphone, Sun, TriangleAlert, Vibrate,
} from 'lucide-react';
import { isScreenWakeLockSupported } from '../lib/field-wake-lock.ts';
import {
  alignFieldClock,
  canHideFieldTab,
  defaultFieldPreferences,
  DEFAULT_FIELD_REMINDER,
  FIELD_REMINDER_MINUTES,
  resolveVisibleFieldTab,
  setFieldTabVisibility,
  type FieldPreferencesValue,
  type FieldTab,
  type FieldTimeStep,
} from '../lib/field-preferences.ts';
import { fieldTabLabels } from '../i18n/field.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { fieldDeepTimeStepLabels } from '../i18n/field-deep-helpers.ts';
import FieldMarkCommandSettings, { clearRetainedMarkCommandDrafts } from './FieldMarkCommandSettings.tsx';
import { FieldTimeWheel, Wheel } from './FieldPreferences.tsx';
import { DetailOrderSetting } from './FieldDetailSections.tsx';
import { FieldDetailPreviewSheet } from './FieldDetailPreviewSheet.tsx';
import { FieldReorderList } from './FieldReorderList.tsx';
import {
  PillToggle,
  ResetFooter,
  SectionCard,
  SegmentedRow,
  type FieldSettingsProps,
  type SettingsExitKind,
} from './FieldSettingsPrimitives.tsx';

const sectionIcon = { size: 15, strokeWidth: 2.25 } as const;
const rowIcon = { size: 17, strokeWidth: 2 } as const;
const REMINDER_MAX = 240;

export function NavDeviceSubpage({ preferences, onChange, eventDeferral }: FieldSettingsProps) {
  const { locale, t } = useFieldDeepMessages();
  const tabLabels = fieldTabLabels(locale);
  const activeLists = resolveActiveDeferralLists({ deferralMode: eventDeferral?.mode, deferralLists: eventDeferral?.lists });
  const defaults = useMemo(() => defaultFieldPreferences(), []);
  const wakeLockSupported = isScreenWakeLockSupported();
  const isDefault = preferences.deferral.longPressListKey === defaults.deferral.longPressListKey
    && JSON.stringify([preferences.nav, preferences.rotate, preferences.shake, preferences.keepScreenAwake])
    === JSON.stringify([defaults.nav, defaults.rotate, defaults.shake, defaults.keepScreenAwake]);
  function resetToDefault() {
    onChange(v => ({
      ...v,
      deferral: { ...v.deferral, longPressListKey: defaults.deferral.longPressListKey },
      nav: defaults.nav.map(entry => ({ ...entry })),
      rotate: defaults.rotate,
      shake: defaults.shake,
      keepScreenAwake: defaults.keepScreenAwake,
    }));
  }
  const visibleCount = preferences.nav.filter(row => row.visible).length;
  function setNav(next: FieldPreferencesValue['nav']) {
    onChange(v => {
      if (next.some(row => row.tab === v.deferral.trigger.tab && row.visible)) return { ...v, nav: next };
      const tab = resolveVisibleFieldTab(next, 'tasks');
      const gesture: 'double' | 'hold' = tab === 'map' ? 'hold' : v.deferral.trigger.gesture;
      return { ...v, nav: next, deferral: { ...v.deferral, trigger: { tab, gesture } } };
    });
  }
  return <div className="field-settings-subpage">
    <SectionCard title={t('setNavCardTitle')} icon={<PanelBottom {...sectionIcon} />}>
      <p className="field-settings-hint">{t('setNavHint')}</p>
      <FieldReorderList<{ tab: FieldTab; visible: boolean }>
        items={preferences.nav}
        ariaLabel={t('setNavCardTitle')}
        getKey={item => item.tab}
        getLabel={item => tabLabels[item.tab]}
        onReorder={setNav}
        renderRow={(item, _index, { gripProps, moveUp, moveDown, isFirst, isLast }) => {
          const isLastVisible = item.visible && !canHideFieldTab(preferences.nav, item.tab);
          const tabLabel = tabLabels[item.tab];
          return <>
            <button {...gripProps} className="field-reorder-grip">
              <GripVertical size={16} aria-hidden="true" />
            </button>
            <span className="field-reorder-label">
              {tabLabel}
              {isLastVisible && <span className="field-settings-required-badge" title={t('setNavMinOneTitle')}>
                <Lock size={10} strokeWidth={2.5} aria-hidden="true" />{t('setNavMinOneBadge')}
              </span>}
            </span>
            <label className="field-reorder-visibility">
              <input type="checkbox" role="switch" aria-label={t('detailOrderShowAria', { label: tabLabel })}
                checked={item.visible} disabled={isLastVisible}
                onChange={event => {
                  const visible = event.currentTarget.checked;
                  setNav(setFieldTabVisibility(preferences.nav, item.tab, visible));
                }} />
            </label>
            <button type="button" className="field-icon-button" aria-label={t('detailOrderMoveUpAria', { label: tabLabel })}
              disabled={isFirst} onClick={moveUp}><ArrowUp size={16} /></button>
            <button type="button" className="field-icon-button" aria-label={t('detailOrderMoveDownAria', { label: tabLabel })}
              disabled={isLast} onClick={moveDown}><ArrowDown size={16} /></button>
          </>;
        }}
      />
      {activeLists.length > 1 && <label className="field-settings-row">
        <span className="field-settings-label">{t('setNavLongPressTasksLabel')}</span>
        <select value={activeLists.find(list => list.id === preferences.deferral.longPressListKey)?.id ?? 'general'}
          onChange={event => {
            const longPressListKey = event.currentTarget.value;
            onChange(v => ({ ...v, deferral: { ...v.deferral, longPressListKey } }));
          }}>
          {activeLists.map(list => <option key={list.id} value={list.id}>{formatDeferralListDisplayName(list, locale)}</option>)}
        </select>
      </label>}
      {visibleCount === 1 && <p className="field-settings-hint" role="status">
        {t('setNavOnlyOneLeftHint')}
      </p>}
    </SectionCard>
    <SectionCard title={t('setDeviceCardTitle')} icon={<Smartphone {...sectionIcon} />}>
      <PillToggle label={t('setDeviceRotateLabel')} icon={<RotateCw {...rowIcon} />} checked={preferences.rotate}
        onChange={rotate => onChange(v => ({ ...v, rotate }))} />
      <PillToggle label={t('setDeviceShakeLabel')} description={t('setDeviceShakeDesc')} icon={<Vibrate {...rowIcon} />}
        checked={preferences.shake}
        onChange={shake => onChange(v => ({ ...v, shake }))} />
      <PillToggle
        label={t('setDeviceWakeLockLabel')}
        description={wakeLockSupported ? t('setDeviceWakeLockDesc') : t('setDeviceWakeLockUnsupported')}
        icon={<Sun {...rowIcon} />}
        checked={wakeLockSupported && preferences.keepScreenAwake}
        disabled={!wakeLockSupported}
        onChange={keepScreenAwake => onChange(v => ({ ...v, keepScreenAwake }))}
      />
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={resetToDefault} />
  </div>;
}

export function DetailOrderSubpage({ preferences, onChange, navigation }: FieldSettingsProps) {
  const { t } = useFieldDeepMessages();
  const defaults = useMemo(() => defaultFieldPreferences(), []);
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewOpenerRef = useRef<HTMLButtonElement | null>(null);
  const isDefault = JSON.stringify([preferences.detailOrder, preferences.hiddenDetailSections])
    === JSON.stringify([defaults.detailOrder, defaults.hiddenDetailSections]);
  return <div className="field-settings-subpage">
    <SectionCard title={t('setDetailOrderTitle')} icon={<ListOrdered {...sectionIcon} />}
      badge={<button ref={previewOpenerRef} type="button" className="field-settings-preview-trigger"
        aria-haspopup="dialog" aria-expanded={previewOpen} onClick={() => setPreviewOpen(true)}>
        <Eye size={14} strokeWidth={2.25} aria-hidden="true" />{t('setDetailOrderPreviewBtn')}
      </button>}>
      <p className="field-settings-hint">{t('setDetailOrderHint')}</p>
      <DetailOrderSetting value={preferences.detailOrder} hidden={preferences.hiddenDetailSections}
        onChange={detailOrder => onChange(v => ({ ...v, detailOrder }))}
        onVisibilityChange={(id, visible) => onChange(v => ({ ...v,
          hiddenDetailSections: visible ? v.hiddenDetailSections.filter(s => s !== id) : [...v.hiddenDetailSections, id] }))} />
    </SectionCard>
    <ResetFooter disabled={isDefault}
      onClick={() => onChange(v => ({ ...v, detailOrder: [...defaults.detailOrder], hiddenDetailSections: [...defaults.hiddenDetailSections] }))} />
    <FieldDetailPreviewSheet open={previewOpen} onClose={() => setPreviewOpen(false)}
      detailOrder={preferences.detailOrder} hiddenDetailSections={preferences.hiddenDetailSections}
      navigation={navigation} restoreTo={previewOpenerRef.current} />
  </div>;
}

export function DeferralSubpage({ preferences, onChange, eventDeferral }: FieldSettingsProps) {
  const { locale, t } = useFieldDeepMessages();
  const tabLabels = fieldTabLabels(locale);
  const { t: t90 } = useFieldV090Messages();
  const stepLabels = fieldDeepTimeStepLabels(locale);
  const defaults = useMemo(() => defaultFieldPreferences().deferral, []);
  const { deferral } = preferences;
  const visibleTabs = preferences.nav.filter(row => row.visible).map(row => row.tab);
  const effectiveTriggerTab = visibleTabs.includes(deferral.trigger.tab)
    ? deferral.trigger.tab
    : resolveVisibleFieldTab(preferences.nav, deferral.trigger.tab);
  const effectiveTriggerGesture: 'double' | 'hold' =
    effectiveTriggerTab === 'map' ? 'hold' : deferral.trigger.gesture;
  const effectiveDefaultTab = resolveVisibleFieldTab(preferences.nav, defaults.trigger.tab);
  const effectiveDefaults = useMemo(() => ({
    ...defaults,
    longPressListKey: deferral.longPressListKey,
    recentListKey: deferral.recentListKey,
    trigger: {
      tab: effectiveDefaultTab,
      gesture: effectiveDefaultTab === 'map' ? 'hold' as const : defaults.trigger.gesture,
    },
    reminderTemplate: DEFAULT_FIELD_REMINDER,
  }), [defaults, effectiveDefaultTab, deferral.longPressListKey, deferral.recentListKey]);
  const isDefault = JSON.stringify({
    ...deferral,
    trigger: { tab: effectiveTriggerTab, gesture: effectiveTriggerGesture },
  }) === JSON.stringify(effectiveDefaults);

  function update(partial: Partial<typeof deferral>) {
    onChange(v => ({ ...v, deferral: { ...v.deferral, ...partial } }));
  }

  return <div className="field-settings-subpage">
    {eventDeferral && <SectionCard title={t90('deferralTeamGroup')} icon={<Clock {...sectionIcon} />}>
      <DeferralModeSection {...eventDeferral} scene="expressive" error={eventDeferral.syncError}
        onRetry={eventDeferral.onRetry ?? (() => {})}
        onModeChange={deferralMode => void eventDeferral.onSavePatch({ deferralMode }).catch(() => {})} />
      <DeferralListEditor {...eventDeferral} scene="expressive" formPlacement="subview"
        onSave={deferralLists => eventDeferral.onSavePatch({ deferralLists })}
        onDelete={async id => {
          await eventDeferral.onSavePatch({ deferralLists: eventDeferral.lists.filter(list => list.id !== id) });
          return eventDeferral.activeCounts.get(id) ?? 0;
        }} />
    </SectionCard>}
    <SectionCard title="滞后提醒" displayTitle={t90('deferralDeviceGroup')} icon={<Clock {...sectionIcon} />}
      badge={<span className="field-settings-status-pill" data-tone={deferral.enabled ? 'accent' : undefined}>
        {deferral.enabled ? t('setStatusEnabled') : t('setStatusDisabled')}
      </span>}>
      <PillToggle label={t('setDeferralEnableLabel')} checked={deferral.enabled} onChange={enabled => update({ enabled })} />
      {deferral.enabled && <>
        <p className="field-settings-hint">{locale === 'zh-CN' ? '也可在跑摊界面长按底部「待办」按钮直接查看滞后任务。' : t('setDeferralLongPressHint')}</p>
        <SegmentedRow<FieldTab>
          label={t('setDeferralTriggerTabLabel')}
          value={effectiveTriggerTab}
          options={visibleTabs}
          labels={tabLabels}
          onChange={tab => update({ trigger: { tab, gesture: tab === 'map' ? 'hold' : deferral.trigger.gesture } })}
        />
        <SegmentedRow<'double' | 'hold'>
          label={t('setDeferralTriggerGestureLabel')}
          value={effectiveTriggerGesture}
          options={effectiveTriggerTab === 'map' ? ['hold'] : ['hold', 'double']}
          labels={{ hold: t('setDeferralGestureHold'), double: t('setDeferralGestureDouble') }}
          disabled={effectiveTriggerTab === 'map'}
          onChange={gesture => update({ trigger: { tab: effectiveTriggerTab, gesture } })}
        />
        {effectiveTriggerTab === 'map' && <p className="field-settings-hint">{t('setDeferralMapHoldOnlyHint')}</p>}
        <SegmentedRow<string>
          label={t('setDeferralTimeStepLabel')}
          value={String(deferral.timeStep)}
          options={['5', '10', '15']}
          labels={{ 5: stepLabels[5], 10: stepLabels[10], 15: stepLabels[15] }}
          onChange={value => {
            const next = Number(value) as FieldTimeStep;
            update({ timeStep: next, defaultTime: alignFieldClock(deferral.defaultTime, next) });
          }}
        />
        <div className="field-settings-wheel-card">
          <div className="field-settings-wheel-col">
            <div className="field-settings-wheel-head">
              <span className="field-settings-label">{t('setDeferralDefaultTimeLabel')}</span>
              <span className="field-settings-status-pill" data-tone="accent">{deferral.defaultTime}</span>
            </div>
            <FieldTimeWheel value={deferral.defaultTime} step={deferral.timeStep} onChange={defaultTime => update({ defaultTime })} />
          </div>
          <div className="field-settings-wheel-col" data-single-wheel="">
            <div className="field-settings-wheel-head">
              <span className="field-settings-label" aria-hidden="true">{t('setDeferralLeadLabel')}</span>
              <span className="field-settings-status-pill">
                {deferral.leadMinutes === 0 ? t('setDeferralLeadOnTime') : t('setDeferralStepMinutes', { minutes: deferral.leadMinutes })}
              </span>
            </div>
            <Wheel label={t('setDeferralLeadLabel')} items={FIELD_REMINDER_MINUTES.map(minute => minute === 0 ? t('setDeferralLeadOnTime') : t('setDeferralStepMinutes', { minutes: minute }))}
              index={FIELD_REMINDER_MINUTES.findIndex(minute => minute === deferral.leadMinutes)}
              onChange={index => update({ leadMinutes: FIELD_REMINDER_MINUTES[index] })} />
          </div>
        </div>
        <label className="field-settings-choice field-settings-reminder">
          <span className="field-settings-reminder-head">
            <span>{t('setDeferralTemplateLabel')}</span>
            <small className="field-settings-reminder-count"
              data-near-limit={deferral.reminderTemplate.length >= REMINDER_MAX - 20 || undefined}>
              {deferral.reminderTemplate.length}/{REMINDER_MAX}
            </small>
          </span>
          <textarea rows={2} maxLength={REMINDER_MAX} value={deferral.reminderTemplate}
            onChange={event => update({ reminderTemplate: event.currentTarget.value })} />
        </label>
        <div className="field-settings-variables" role="group" aria-label={t('setDeferralInsertVarAria')}>
          {([['{booth}', t('setDeferralVarBooth')], ['{time}', t('setDeferralVarTime')], ['{lead}', t('setDeferralVarLead')]] as const).map(([variable, label]) =>
            <button type="button" key={variable} className="field-settings-variable"
              disabled={deferral.reminderTemplate.length + variable.length > REMINDER_MAX}
              onClick={() => update({ reminderTemplate: deferral.reminderTemplate + variable })}>
              <Plus size={13} strokeWidth={2.5} aria-hidden="true" />
              <span>{label}</span>
              <code aria-hidden="true">{variable}</code>
            </button>)}
        </div>
      </>}
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={() => onChange(v => ({ ...v, deferral: effectiveDefaults }))} />
  </div>;
}

export function MarkCommandsSubpage({ markCommands, markDraftScopeKey, onMarkDirtyChange, onMarkSavingChange, markExitGuardRef }: FieldSettingsProps) {
  const { t } = useFieldDeepMessages();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingNotice, setSavingNotice] = useState(false);
  const [pendingExit, setPendingExit] = useState<{ kind: SettingsExitKind; run: () => void } | null>(null);
  const subpageRef = useRef<HTMLDivElement>(null);
  const warningRef = useRef<HTMLDivElement>(null);
  const continueButtonRef = useRef<HTMLButtonElement>(null);
  const savedEditPosition = useRef<{ scrollTop: number; activeEl: HTMLElement | null } | null>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const savingRef = useRef(saving);
  savingRef.current = saving;
  const bypassGuardRef = useRef(false);
  const refreshRef = useRef(markCommands.refresh);
  refreshRef.current = markCommands.refresh;

  useEffect(() => { void refreshRef.current(); }, []);
  useEffect(() => { onMarkDirtyChange?.(dirty); }, [dirty, onMarkDirtyChange]);
  useEffect(() => {
    onMarkSavingChange?.(saving);
    if (!saving) setSavingNotice(false);
  }, [saving, onMarkSavingChange]);
  useEffect(() => {
    if (!dirty && !saving) setPendingExit(null);
  }, [dirty, saving]);
  useEffect(() => () => {
    onMarkDirtyChange?.(false);
    onMarkSavingChange?.(false);
  }, [onMarkDirtyChange, onMarkSavingChange]);

  useLayoutEffect(() => {
    if (!pendingExit && !(savingNotice && saving)) return;
    const scroller = subpageRef.current?.closest<HTMLElement>('.field-sheet');
    if (scroller && scroller.scrollTop > 0) scroller.scrollTop = 0;
    warningRef.current?.scrollIntoView({ block: 'nearest' });
    (continueButtonRef.current ?? warningRef.current)?.focus({ preventScroll: true });
  }, [pendingExit, savingNotice, saving]);

  useEffect(() => {
    markExitGuardRef.current = (continueExit, kind) => {
      if (bypassGuardRef.current) return true;
      const scroller = subpageRef.current?.closest<HTMLElement>('.field-sheet');
      const capturePosition = () => {
        if (!savedEditPosition.current) {
          savedEditPosition.current = {
            scrollTop: scroller?.scrollTop ?? 0,
            activeEl: document.activeElement instanceof HTMLElement ? document.activeElement : null,
          };
        }
      };
      if (savingRef.current) {
        capturePosition();
        setSavingNotice(true);
        return false;
      }
      if (dirtyRef.current) {
        capturePosition();
        setPendingExit({ kind, run: continueExit });
        return false;
      }
      return true;
    };
    return () => { markExitGuardRef.current = null; };
  }, [markExitGuardRef]);

  function continueEditing() {
    setPendingExit(null);
    const saved = savedEditPosition.current;
    savedEditPosition.current = null;
    requestAnimationFrame(() => {
      const scroller = subpageRef.current?.closest<HTMLElement>('.field-sheet');
      if (scroller && saved) scroller.scrollTop = saved.scrollTop;
      if (saved?.activeEl?.isConnected) saved.activeEl.focus({ preventScroll: true });
    });
  }

  function confirmDiscard() {
    if (savingRef.current || !pendingExit) return;
    const action = pendingExit.run;
    savedEditPosition.current = null;
    setPendingExit(null);
    if (markDraftScopeKey) clearRetainedMarkCommandDrafts(markDraftScopeKey);
    bypassGuardRef.current = true;
    try {
      action();
    } finally {
      bypassGuardRef.current = false;
    }
  }

  return <div ref={subpageRef} className="field-settings-subpage field-settings-mark-subpage">
    {savingNotice && saving && <div ref={warningRef} tabIndex={-1} className="field-settings-warning field-settings-warning-info" role="status">
      <LoaderCircle className="field-settings-warning-icon field-settings-warning-spin" size={18} aria-hidden="true" />
      <span>{t('setMarkSavingNotice')}</span>
    </div>}
    {!saving && pendingExit && <div ref={warningRef} tabIndex={-1} className="field-settings-warning" role="alert">
      <TriangleAlert className="field-settings-warning-icon" size={18} aria-hidden="true" />
      <span>{pendingExit.kind === 'back' ? t('setMarkDiscardBackMsg')
        : pendingExit.kind === 'close' ? t('setMarkDiscardCloseMsg')
        : t('setMarkDiscardLeaveMsg')}</span>
      <div className="field-settings-warning-actions">
        <button ref={continueButtonRef} type="button" className="secondary field-settings-warning-continue" onClick={continueEditing}>{t('setMarkContinueEditBtn')}</button>
        <button type="button" className="field-settings-warning-discard" onClick={confirmDiscard}>
          {pendingExit.kind === 'back' ? t('setMarkDiscardBackBtn') : pendingExit.kind === 'close' ? t('setMarkDiscardCloseBtn') : t('setMarkDiscardLeaveBtn')}
        </button>
      </div>
    </div>}
    <SectionCard title={t('markCmdSummaryTitle')} icon={<BookmarkCheck {...sectionIcon} />}>
      <FieldMarkCommandSettings controller={markCommands} embedded draftScopeKey={markDraftScopeKey}
        onDirtyChange={setDirty} onSavingChange={setSaving} />
    </SectionCard>
  </div>;
}
