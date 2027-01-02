import { DEFAULT_EVENT_DEFERRAL_DEFAULTS, resolveActiveDeferralLists } from '../lib/event-preferences.ts';
import { DeferralDefaultsSection } from './field/DeferralDefaultsSection.tsx';
import { DeferralListPanel, DeferralModeBadge } from './field/DeferralListPanel.tsx';
import { FieldNavButtonEditor, fieldNavColor, fieldNavHoldLabel } from './field/FieldNavButtonEditor.tsx';
import { FieldNavIcon } from './field/FieldNavIcon.tsx';
import { useFieldV090Messages } from '../i18n/field-v090-wave1.ts';
import { useFieldV090Wave2Messages } from '../i18n/field-v090-wave2.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkCheck, Clock, Eye, GripVertical, ListOrdered, LoaderCircle, PanelBottom, Pencil, RotateCw, Smartphone, Sun,
  TriangleAlert, Vibrate,
} from 'lucide-react';
import { isScreenWakeLockSupported } from '../lib/field-wake-lock.ts';
import {
  canHideFieldTab,
  defaultFieldPreferences,
  resolveVisibleFieldTab,
  setFieldTabVisibility,
  updateFieldNavItem,
  type FieldNavItem,
  type FieldPreferencesValue,
  type FieldTab,
} from '../lib/field-preferences.ts';
import { fieldTabLabels } from '../i18n/field.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import FieldMarkCommandSettings, { clearRetainedMarkCommandDrafts } from './FieldMarkCommandSettings.tsx';
import { DetailOrderSetting } from './FieldDetailSections.tsx';
import { FieldDetailPreviewSheet } from './FieldDetailPreviewSheet.tsx';
import { FieldReorderList } from './FieldReorderList.tsx';
import {
  PillToggle,
  ResetFooter,
  SectionCard,
  type FieldSettingsProps,
  type SettingsExitKind,
} from './FieldSettingsPrimitives.tsx';

const sectionIcon = { size: 15, strokeWidth: 2.25 } as const;
const rowIcon = { size: 17, strokeWidth: 2 } as const;

export function NavDeviceSubpage({ preferences, onChange, eventDeferral }: FieldSettingsProps) {
  const { locale, t } = useFieldDeepMessages();
  const { t: wave2 } = useFieldV090Wave2Messages();
  const tabLabels = fieldTabLabels(locale);
  const activeLists = resolveActiveDeferralLists({ deferralMode: eventDeferral?.mode, deferralLists: eventDeferral?.lists });
  const defaults = useMemo(() => defaultFieldPreferences(), []);
  const wakeLockSupported = isScreenWakeLockSupported();
  const root = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const closedEditor = useRef<FieldTab | null>(null);
  const movingTab = useRef<FieldTab | null>(null);
  const [editing, setEditing] = useState<FieldTab | null>(null);
  const [moved, setMoved] = useState('');
  const buttonName = (item: FieldNavItem) => item.label || tabLabels[item.tab];
  const isDefault = JSON.stringify([preferences.nav, preferences.rotate, preferences.shake, preferences.keepScreenAwake])
    === JSON.stringify([defaults.nav, defaults.rotate, defaults.shake, defaults.keepScreenAwake]);

  // The editor opens at the top of the sheet; closing it returns to the same row at the same place.
  useLayoutEffect(() => {
    const scroller = root.current?.closest<HTMLElement>('.field-sheet');
    if (editing) {
      if (scroller) scroller.scrollTop = 0;
      return;
    }
    const tab = closedEditor.current;
    closedEditor.current = null;
    if (!tab) return;
    if (scroller) scroller.scrollTop = listScroll.current;
    root.current?.querySelector<HTMLElement>(`[data-edit-nav="${tab}"]`)?.focus({ preventScroll: true });
  }, [editing]);

  function openEditor(tab: FieldTab) {
    listScroll.current = root.current?.closest<HTMLElement>('.field-sheet')?.scrollTop ?? 0;
    setMoved('');
    setEditing(tab);
  }
  function reorderNav(next: FieldNavItem[]) {
    setNav(next);
    const index = next.findIndex(item => item.tab === movingTab.current);
    if (index !== -1) setMoved(wave2('navMoved', { name: buttonName(next[index]), position: index + 1, count: next.length }));
  }
  function resetToDefault() {
    setMoved('');
    onChange(v => ({
      ...v,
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
  if (editing) return <div ref={root} className="field-settings-subpage">
    <FieldNavButtonEditor key={editing} nav={preferences.nav} tab={editing} lists={activeLists} deferralEnabled={preferences.deferral.enabled}
      onChange={patch => onChange(v => ({ ...v, nav: updateFieldNavItem(v.nav, editing, patch) }))}
      onSelectTab={next => setEditing(next)}
      onClose={() => { closedEditor.current = editing; setEditing(null); }} />
  </div>;
  return <div ref={root} className="field-settings-subpage">
    <SectionCard title={t('setNavCardTitle')} icon={<PanelBottom {...sectionIcon} />}>
      <p className="field-settings-hint">{wave2('navListHint')}</p>
      <FieldReorderList<FieldNavItem>
        className="field-nav-reorder-list"
        items={preferences.nav}
        ariaLabel={t('setNavCardTitle')}
        getKey={item => item.tab}
        getLabel={buttonName}
        onDragStart={key => { movingTab.current = preferences.nav.find(item => item.tab === key)?.tab ?? null; }}
        onReorder={reorderNav}
        renderRow={(item, _index, { gripProps }) => {
          const isLastVisible = item.visible && !canHideFieldTab(preferences.nav, item.tab);
          const name = buttonName(item);
          const action = fieldNavHoldLabel(item.longPress, activeLists, locale);
          const off = item.visible ? undefined : '';
          return <>
            <button {...gripProps} className="field-reorder-grip" onFocus={() => { movingTab.current = item.tab; }}>
              <GripVertical size={16} aria-hidden="true" />
            </button>
            <span className="field-nav-row__tile" data-deferral-color={fieldNavColor(item.color)} data-off={off}>
              <FieldNavIcon tab={item.tab} icon={item.icon} size={18} />
            </span>
            <span className="field-nav-row__text" data-off={off}>
              <strong title={name}>{name}</strong>
              <small title={action}>
                <span className="field-nav-row__summary">{wave2('navHoldSummary', { action })}</span>
                <span className="field-nav-row__action">{action}</span>
              </small>
            </span>
            <button type="button" className="field-icon-button field-nav-row__edit" data-edit-nav={item.tab}
              aria-label={wave2('navEditorTitle', { name })} onClick={() => openEditor(item.tab)}><Pencil size={17} aria-hidden="true" /></button>
            <label className="field-reorder-visibility" title={isLastVisible ? t('setNavMinOneTitle') : undefined}>
              <input type="checkbox" role="switch" aria-label={t('detailOrderShowAria', { label: name })}
                checked={item.visible} disabled={isLastVisible}
                onChange={event => {
                  const visible = event.currentTarget.checked;
                  setNav(setFieldTabVisibility(preferences.nav, item.tab, visible));
                }} />
            </label>
          </>;
        }}
      />
      <p className="sr-only" role="status">{moved}</p>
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
  const { t: t90 } = useFieldV090Messages();
  const [editingList, setEditingList] = useState(false);
  const { enabled } = preferences.deferral;
  const tasksButtonOpensList = preferences.nav.some(row => row.tab === 'tasks' && row.visible && row.longPress.kind === 'open-deferral');

  return <div className="field-settings-subpage">
    {eventDeferral && <SectionCard title={t90('deferralTeamGroup')} icon={<Clock {...sectionIcon} />}
      badge={<DeferralModeBadge lists={eventDeferral.lists} />}>
      <DeferralListPanel scene="expressive" formPlacement="subview" hideHeading lists={eventDeferral.lists}
        canManage={eventDeferral.canManage} activeCounts={eventDeferral.activeCounts} syncStatus={eventDeferral.syncStatus}
        error={eventDeferral.syncError} onRetry={eventDeferral.onRetry} onSubviewChange={setEditingList}
        onSave={nextLists => eventDeferral.onSavePatch({
          deferralLists: nextLists,
          expectedDeferralListIds: eventDeferral.lists.map(list => list.id),
        })} />
      {!editingList && <DeferralDefaultsSection scene="expressive" defaults={eventDeferral.defaults ?? DEFAULT_EVENT_DEFERRAL_DEFAULTS}
        canManage={eventDeferral.canManage} syncStatus={eventDeferral.syncStatus}
        onSave={deferralDefaults => eventDeferral.onSavePatch({ deferralDefaults })} />}
    </SectionCard>}
    <SectionCard title="滞后提醒" displayTitle={t90('deferralDeviceGroup')} icon={<Smartphone {...sectionIcon} />}>
      <PillToggle label={t('setDeferralEnableLabel')} checked={enabled}
        onChange={next => onChange(v => ({ ...v, deferral: { ...v.deferral, enabled: next } }))} />
      {enabled && tasksButtonOpensList && (locale === 'zh-CN'
        ? <p className="field-settings-hint">也可在跑摊界面长按底部「待办」按钮直接查看滞后任务。</p>
        : <p className="field-settings-hint">{t('setDeferralLongPressHint')}</p>)}
    </SectionCard>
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
