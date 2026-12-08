import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import {
  alignFieldClock,
  defaultFieldPreferences,
  DEFAULT_FIELD_REMINDER,
  FIELD_REMINDER_MINUTES,
  FIELD_TAB_LABELS,
  requiredFieldTab,
  type FieldPreferencesValue,
  type FieldTab,
  type FieldTimeStep,
} from '../lib/field-preferences.ts';
import FieldMarkCommandSettings, { clearRetainedMarkCommandDrafts } from './FieldMarkCommandSettings.tsx';
import { FieldTimeWheel, Wheel } from './FieldPreferences.tsx';
import { DetailOrderSetting } from './FieldDetailSections.tsx';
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

export function NavDeviceSubpage({ preferences, onChange }: FieldSettingsProps) {
  const defaults = useMemo(() => defaultFieldPreferences(), []);
  const isDefault = JSON.stringify([preferences.nav, preferences.rotate, preferences.shake])
    === JSON.stringify([defaults.nav, defaults.rotate, defaults.shake]);
  function resetToDefault() {
    onChange(v => ({ ...v, nav: defaults.nav.map(entry => ({ ...entry })), rotate: defaults.rotate, shake: defaults.shake }));
  }
  function setNav(next: FieldPreferencesValue['nav']) {
    onChange(v => ({ ...v, nav: next,
      deferral: next.some(row => row.tab === v.deferral.trigger.tab && row.visible) ? v.deferral
        : { ...v.deferral, trigger: { ...v.deferral.trigger, tab: 'tasks' } } }));
  }
  return <div className="field-settings-subpage">
    <SectionCard title="底部菜单">
      <p className="field-settings-hint">拖动左侧手柄调整顺序，右侧开关控制该选项卡是否显示。</p>
      <FieldReorderList<{ tab: FieldTab; visible: boolean }>
        items={preferences.nav}
        ariaLabel="底部菜单"
        getKey={item => item.tab}
        getLabel={item => FIELD_TAB_LABELS[item.tab]}
        onReorder={setNav}
        renderRow={(item, _index, { gripProps, moveUp, moveDown, isFirst, isLast }) => <>
          <button {...gripProps} className="field-reorder-grip">
            <GripVertical size={16} aria-hidden="true" />
          </button>
          <span className="field-reorder-label">{FIELD_TAB_LABELS[item.tab]}</span>
          <label className="field-reorder-visibility">
            <input type="checkbox" role="switch" aria-label={'显示' + FIELD_TAB_LABELS[item.tab]}
              checked={item.visible} disabled={requiredFieldTab(item.tab)}
              onChange={event => {
                const visible = event.currentTarget.checked;
                setNav(preferences.nav.map(row => row.tab === item.tab ? { ...row, visible } : row));
              }} />
          </label>
          <button type="button" className="field-icon-button" aria-label={`${FIELD_TAB_LABELS[item.tab]}上移`}
            disabled={isFirst} onClick={moveUp}><ArrowUp size={16} /></button>
          <button type="button" className="field-icon-button" aria-label={`${FIELD_TAB_LABELS[item.tab]}下移`}
            disabled={isLast} onClick={moveDown}><ArrowDown size={16} /></button>
        </>}
      />
    </SectionCard>
    <SectionCard title="设备操作">
      <PillToggle label="旋转设备时切换地图和待办" checked={preferences.rotate}
        onChange={rotate => onChange(v => ({ ...v, rotate }))} />
      <PillToggle label="启用摇动设备" checked={preferences.shake}
        onChange={shake => onChange(v => ({ ...v, shake }))} />
      <p className="field-settings-hint">摇动快捷操作待设置。</p>
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={resetToDefault} />
  </div>;
}

export function DetailOrderSubpage({ preferences, onChange }: FieldSettingsProps) {
  const defaults = useMemo(() => defaultFieldPreferences(), []);
  const isDefault = JSON.stringify([preferences.detailOrder, preferences.hiddenDetailSections])
    === JSON.stringify([defaults.detailOrder, defaults.hiddenDetailSections]);
  return <div className="field-settings-subpage">
    <SectionCard title="任务详情区块顺序">
      <p className="field-settings-hint">拖动左侧手柄调整顺序，右侧开关控制该区块是否显示。</p>
      <DetailOrderSetting value={preferences.detailOrder} hidden={preferences.hiddenDetailSections}
        onChange={detailOrder => onChange(v => ({ ...v, detailOrder }))}
        onVisibilityChange={(id, visible) => onChange(v => ({ ...v,
          hiddenDetailSections: visible ? v.hiddenDetailSections.filter(s => s !== id) : [...v.hiddenDetailSections, id] }))} />
    </SectionCard>
    <ResetFooter disabled={isDefault}
      onClick={() => onChange(v => ({ ...v, detailOrder: [...defaults.detailOrder], hiddenDetailSections: [...defaults.hiddenDetailSections] }))} />
  </div>;
}

export function DeferralSubpage({ preferences, onChange }: FieldSettingsProps) {
  const defaults = useMemo(() => defaultFieldPreferences().deferral, []);
  const { deferral } = preferences;
  const visibleTabs = preferences.nav.filter(row => row.visible).map(row => row.tab);
  const isDefault = JSON.stringify(deferral) === JSON.stringify(defaults);

  function update(partial: Partial<typeof deferral>) {
    onChange(v => ({ ...v, deferral: { ...v.deferral, ...partial } }));
  }

  return <div className="field-settings-subpage">
    <SectionCard title="滞后提醒">
      <PillToggle label="启用滞后" checked={deferral.enabled} onChange={enabled => update({ enabled })} />
      {deferral.enabled && <>
        <SegmentedRow<FieldTab>
          label="打开与退出滞后列表的按钮"
          value={deferral.trigger.tab}
          options={visibleTabs}
          labels={FIELD_TAB_LABELS}
          onChange={tab => update({ trigger: { tab, gesture: tab === 'map' ? 'hold' : deferral.trigger.gesture } })}
        />
        <SegmentedRow<'double' | 'hold'>
          label="打开与退出方式"
          value={deferral.trigger.gesture}
          options={deferral.trigger.tab === 'map' ? ['hold'] : ['hold', 'double']}
          labels={{ hold: '长按', double: '双击' }}
          disabled={deferral.trigger.tab === 'map'}
          onChange={gesture => update({ trigger: { ...deferral.trigger, gesture } })}
        />
        {deferral.trigger.tab === 'map' && <p className="field-settings-hint">地图标签页仅支持长按触发。</p>}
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
          <div>
            <span className="field-settings-label">默认时间</span>
            <FieldTimeWheel value={deferral.defaultTime} step={deferral.timeStep} onChange={defaultTime => update({ defaultTime })} />
          </div>
          <div>
            <Wheel label="提前提醒" items={FIELD_REMINDER_MINUTES.map(minute => minute === 0 ? '准时' : `${minute} 分钟`)}
              index={FIELD_REMINDER_MINUTES.findIndex(minute => minute === deferral.leadMinutes)}
              onChange={index => update({ leadMinutes: FIELD_REMINDER_MINUTES[index] })} />
          </div>
        </div>
        <label className="field-settings-choice field-settings-reminder">
          <span>提醒文案</span>
          <textarea rows={2} maxLength={240} value={deferral.reminderTemplate}
            onChange={event => update({ reminderTemplate: event.currentTarget.value })} />
        </label>
        <div className="field-settings-variables" aria-label="插入提醒变量">
          {([['{booth}', '摊位'], ['{time}', '滞后时间'], ['{lead}', '提前分钟数']] as const).map(([variable, label]) =>
            <button type="button" key={variable} className="field-settings-variable"
              disabled={deferral.reminderTemplate.length + variable.length > 240}
              onClick={() => update({ reminderTemplate: deferral.reminderTemplate + variable })}>{label}</button>)}
        </div>
      </>}
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={() => onChange(v => ({ ...v,
      deferral: { ...defaults, reminderTemplate: DEFAULT_FIELD_REMINDER } }))} />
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
      <span>正在保存快捷指令，请稍候完成后再离开…</span>
    </div>}
    {!saving && pendingExit && <div ref={warningRef} tabIndex={-1} className="field-settings-warning" role="alert">
      <span>{pendingExit.kind === 'back' ? '有未保存的指令修改，确定放弃并返回？'
        : pendingExit.kind === 'close' ? '有未保存的指令修改，确定放弃并关闭？'
        : '有未保存的指令修改，确定放弃并离开？'}</span>
      <div>
        <button ref={continueButtonRef} type="button" className="secondary" onClick={continueEditing}>继续编辑</button>
        <button type="button" className="field-settings-warning-discard" onClick={confirmDiscard}>
          {pendingExit.kind === 'back' ? '放弃并返回' : pendingExit.kind === 'close' ? '放弃并关闭' : '放弃并离开'}
        </button>
      </div>
    </div>}
    <SectionCard title="标记快捷指令">
      <FieldMarkCommandSettings controller={markCommands} embedded draftScopeKey={markDraftScopeKey}
        onDirtyChange={setDirty} onSavingChange={setSaving} />
    </SectionCard>
  </div>;
}
