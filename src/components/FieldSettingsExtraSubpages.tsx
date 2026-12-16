import { deferralKindLabels, deferralKinds, type FieldDeferralIcon } from '../lib/field-deferrals.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, BookmarkCheck, Clock, Eye, GripVertical, ListOrdered, LoaderCircle, Lock, PanelBottom, Plus,
  RotateCw, Smartphone, TriangleAlert, Vibrate,
} from 'lucide-react';
import {
  alignFieldClock,
  canHideFieldTab,
  defaultFieldPreferences,
  DEFAULT_FIELD_REMINDER,
  FIELD_REMINDER_MINUTES,
  FIELD_TAB_LABELS,
  resolveVisibleFieldTab,
  setFieldTabVisibility,
  type FieldPreferencesValue,
  type FieldTab,
  type FieldTimeStep,
} from '../lib/field-preferences.ts';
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
  timeStepLabels,
  type FieldSettingsProps,
  type SettingsExitKind,
} from './FieldSettingsPrimitives.tsx';

const sectionIcon = { size: 15, strokeWidth: 2.25 } as const;
const rowIcon = { size: 17, strokeWidth: 2 } as const;
const REMINDER_MAX = 240;

export function NavDeviceSubpage({ preferences, onChange }: FieldSettingsProps) {
  const dualEnabled = preferences.deferral.enabled && preferences.deferral.dualEnabled;
  const defaults = useMemo(() => defaultFieldPreferences(), []);
  const isDefault = preferences.deferral.longPressKind === defaults.deferral.longPressKind && JSON.stringify([preferences.nav, preferences.rotate, preferences.shake])
    === JSON.stringify([defaults.nav, defaults.rotate, defaults.shake]);
  function resetToDefault() {
    onChange(v => ({ ...v, deferral: { ...v.deferral, longPressKind: defaults.deferral.longPressKind }, nav: defaults.nav.map(entry => ({ ...entry })), rotate: defaults.rotate, shake: defaults.shake }));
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
    <SectionCard title="底部菜单" icon={<PanelBottom {...sectionIcon} />}>
      <p className="field-settings-hint">拖动左侧手柄调整顺序，右侧开关控制该选项卡是否显示（至少保留 1 个可见主分页）。</p>
      <FieldReorderList<{ tab: FieldTab; visible: boolean }>
        items={preferences.nav}
        ariaLabel="底部菜单"
        getKey={item => item.tab}
        getLabel={item => FIELD_TAB_LABELS[item.tab]}
        onReorder={setNav}
        renderRow={(item, _index, { gripProps, moveUp, moveDown, isFirst, isLast }) => {
          const isLastVisible = item.visible && !canHideFieldTab(preferences.nav, item.tab);
          return <>
            <button {...gripProps} className="field-reorder-grip">
              <GripVertical size={16} aria-hidden="true" />
            </button>
            <span className="field-reorder-label">
              {FIELD_TAB_LABELS[item.tab]}
              {isLastVisible && <span className="field-settings-required-badge" title="至少需保留 1 个可见主分页">
                <Lock size={10} strokeWidth={2.5} aria-hidden="true" />至少保留1项
              </span>}
            </span>
            <label className="field-reorder-visibility">
              <input type="checkbox" role="switch" aria-label={'显示' + FIELD_TAB_LABELS[item.tab]}
                checked={item.visible} disabled={isLastVisible}
                onChange={event => {
                  const visible = event.currentTarget.checked;
                  setNav(setFieldTabVisibility(preferences.nav, item.tab, visible));
                }} />
            </label>
            <button type="button" className="field-icon-button" aria-label={`${FIELD_TAB_LABELS[item.tab]}上移`}
              disabled={isFirst} onClick={moveUp}><ArrowUp size={16} /></button>
            <button type="button" className="field-icon-button" aria-label={`${FIELD_TAB_LABELS[item.tab]}下移`}
              disabled={isLast} onClick={moveDown}><ArrowDown size={16} /></button>
          </>;
        }}
      />
      {dualEnabled && <SegmentedRow label="长按「待办」进入" value={preferences.deferral.longPressKind}
        options={deferralKinds} labels={deferralKindLabels}
        onChange={longPressKind => onChange(v => ({ ...v, deferral: { ...v.deferral, longPressKind } }))} />}
      {visibleCount === 1 && <p className="field-settings-hint" role="status">
        当前仅剩 1 个可见主分页，需先开启其他选项卡后才可隐藏此项。
      </p>}
    </SectionCard>
    <SectionCard title="设备操作" icon={<Smartphone {...sectionIcon} />}>
      <PillToggle label="旋转设备时切换地图和待办" icon={<RotateCw {...rowIcon} />} checked={preferences.rotate}
        onChange={rotate => onChange(v => ({ ...v, rotate }))} />
      <PillToggle label="启用摇动设备" description="摇动快捷操作待设置。" icon={<Vibrate {...rowIcon} />}
        checked={preferences.shake}
        onChange={shake => onChange(v => ({ ...v, shake }))} />
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={resetToDefault} />
  </div>;
}

export function DetailOrderSubpage({ preferences, onChange, navigation }: FieldSettingsProps) {
  const defaults = useMemo(() => defaultFieldPreferences(), []);
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewOpenerRef = useRef<HTMLButtonElement | null>(null);
  const isDefault = JSON.stringify([preferences.detailOrder, preferences.hiddenDetailSections])
    === JSON.stringify([defaults.detailOrder, defaults.hiddenDetailSections]);
  return <div className="field-settings-subpage">
    <SectionCard title="任务详情区块顺序" icon={<ListOrdered {...sectionIcon} />}
      badge={<button ref={previewOpenerRef} type="button" className="field-settings-preview-trigger"
        aria-haspopup="dialog" aria-expanded={previewOpen} onClick={() => setPreviewOpen(true)}>
        <Eye size={14} strokeWidth={2.25} aria-hidden="true" />简易预览
      </button>}>
      <p className="field-settings-hint">拖动左侧手柄调整顺序，右侧开关控制该区块是否显示。</p>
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

export function DeferralSubpage({ preferences, onChange }: FieldSettingsProps) {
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
    longPressKind: deferral.longPressKind,
    trigger: {
      tab: effectiveDefaultTab,
      gesture: effectiveDefaultTab === 'map' ? 'hold' as const : defaults.trigger.gesture,
    },
    reminderTemplate: DEFAULT_FIELD_REMINDER,
  }), [defaults, effectiveDefaultTab, deferral.longPressKind]);
  const isDefault = JSON.stringify({
    ...deferral,
    trigger: { tab: effectiveTriggerTab, gesture: effectiveTriggerGesture },
  }) === JSON.stringify(effectiveDefaults);

  function update(partial: Partial<typeof deferral>) {
    onChange(v => ({ ...v, deferral: { ...v.deferral, ...partial } }));
  }

  return <div className="field-settings-subpage">
    <SectionCard title="滞后提醒" icon={<Clock {...sectionIcon} />}
      badge={<span className="field-settings-status-pill" data-tone={deferral.enabled ? 'accent' : undefined}>
        {deferral.enabled ? '已启用' : '已关闭'}
      </span>}>
      <PillToggle label="启用滞后" checked={deferral.enabled} onChange={enabled => update({ enabled })} />
      {deferral.enabled && <>
        <PillToggle
          label="双滞后模式（一般 ＋ 签名）"
          description="开启后可分别设置一般提醒与签名提醒；关闭时仍会自动接收队友发给自己的签名提醒。"
          checked={deferral.dualEnabled}
          onChange={dualEnabled => update({ dualEnabled })}
        />
        <p className="field-settings-hint">也可在跑摊界面长按底部「待办」按钮直接查看滞后任务。</p>
        {deferralKinds.filter(kind => kind === 'general' || deferral.dualEnabled).map(kind =>
          <SegmentedRow<FieldDeferralIcon> key={kind} label={deferralKindLabels[kind] + '图标'} value={deferral.icons[kind]}
            options={['clock', 'pen']} labels={{ clock: '时钟', pen: '签名笔' }}
            onChange={icon => onChange(v => ({ ...v, deferral: { ...v.deferral, icons: { ...v.deferral.icons, [kind]: icon } } }))} />)}
        <SegmentedRow<FieldTab>
          label="打开与退出滞后列表的按钮"
          value={effectiveTriggerTab}
          options={visibleTabs}
          labels={FIELD_TAB_LABELS}
          onChange={tab => update({ trigger: { tab, gesture: tab === 'map' ? 'hold' : deferral.trigger.gesture } })}
        />
        <SegmentedRow<'double' | 'hold'>
          label="打开与退出方式"
          value={effectiveTriggerGesture}
          options={effectiveTriggerTab === 'map' ? ['hold'] : ['hold', 'double']}
          labels={{ hold: '长按', double: '双击' }}
          disabled={effectiveTriggerTab === 'map'}
          onChange={gesture => update({ trigger: { tab: effectiveTriggerTab, gesture } })}
        />
        {effectiveTriggerTab === 'map' && <p className="field-settings-hint">地图标签页仅支持长按触发。</p>}
        <SegmentedRow<string>
          label="时间刻度"
          value={String(deferral.timeStep)}
          options={['5', '10', '15']}
          labels={{ 5: timeStepLabels[5], 10: timeStepLabels[10], 15: timeStepLabels[15] }}
          onChange={value => {
            const next = Number(value) as FieldTimeStep;
            update({ timeStep: next, defaultTime: alignFieldClock(deferral.defaultTime, next) });
          }}
        />
        <div className="field-settings-wheel-card">
          <div className="field-settings-wheel-col">
            <div className="field-settings-wheel-head">
              <span className="field-settings-label">默认时间</span>
              <span className="field-settings-status-pill" data-tone="accent">{deferral.defaultTime}</span>
            </div>
            <FieldTimeWheel value={deferral.defaultTime} step={deferral.timeStep} onChange={defaultTime => update({ defaultTime })} />
          </div>
          <div className="field-settings-wheel-col" data-single-wheel="">
            <div className="field-settings-wheel-head">
              <span className="field-settings-label" aria-hidden="true">提前提醒</span>
              <span className="field-settings-status-pill">
                {deferral.leadMinutes === 0 ? '准时' : `${deferral.leadMinutes} 分钟`}
              </span>
            </div>
            <Wheel label="提前提醒" items={FIELD_REMINDER_MINUTES.map(minute => minute === 0 ? '准时' : `${minute} 分钟`)}
              index={FIELD_REMINDER_MINUTES.findIndex(minute => minute === deferral.leadMinutes)}
              onChange={index => update({ leadMinutes: FIELD_REMINDER_MINUTES[index] })} />
          </div>
        </div>
        <label className="field-settings-choice field-settings-reminder">
          <span className="field-settings-reminder-head">
            <span>提醒文案</span>
            <small className="field-settings-reminder-count"
              data-near-limit={deferral.reminderTemplate.length >= REMINDER_MAX - 20 || undefined}>
              {deferral.reminderTemplate.length}/{REMINDER_MAX}
            </small>
          </span>
          <textarea rows={2} maxLength={REMINDER_MAX} value={deferral.reminderTemplate}
            onChange={event => update({ reminderTemplate: event.currentTarget.value })} />
        </label>
        <div className="field-settings-variables" role="group" aria-label="插入提醒变量">
          {([['{booth}', '摊位'], ['{time}', '滞后时间'], ['{lead}', '提前分钟数']] as const).map(([variable, label]) =>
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
      <span>正在保存快捷指令，请稍候完成后再离开…</span>
    </div>}
    {!saving && pendingExit && <div ref={warningRef} tabIndex={-1} className="field-settings-warning" role="alert">
      <TriangleAlert className="field-settings-warning-icon" size={18} aria-hidden="true" />
      <span>{pendingExit.kind === 'back' ? '有未保存的指令修改，确定放弃并返回？'
        : pendingExit.kind === 'close' ? '有未保存的指令修改，确定放弃并关闭？'
        : '有未保存的指令修改，确定放弃并离开？'}</span>
      <div className="field-settings-warning-actions">
        <button ref={continueButtonRef} type="button" className="secondary field-settings-warning-continue" onClick={continueEditing}>继续编辑</button>
        <button type="button" className="field-settings-warning-discard" onClick={confirmDiscard}>
          {pendingExit.kind === 'back' ? '放弃并返回' : pendingExit.kind === 'close' ? '放弃并关闭' : '放弃并离开'}
        </button>
      </div>
    </div>}
    <SectionCard title="标记快捷指令" icon={<BookmarkCheck {...sectionIcon} />}>
      <FieldMarkCommandSettings controller={markCommands} embedded draftScopeKey={markDraftScopeKey}
        onDirtyChange={setDirty} onSavingChange={setSaving} />
    </SectionCard>
  </div>;
}
