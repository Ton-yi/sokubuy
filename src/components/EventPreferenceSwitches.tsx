import { useId } from 'react';
import type { EventPreferences } from '../lib/event-preferences.ts';
import './activity-management.css';

const preferenceSwitches: ReadonlyArray<[keyof EventPreferences, string, string]> = [
  ['assignmentEnabled', '开启指派', '在任务、现场待办和对照中显示指派成员。'],
  ['aiBoothNoteEnabled', 'AI 识别后填入摊位备注', '在 AI 确认面板中默认勾选摊位备注，每次识别都可单独调整。'],
  ['dualDeferralEnabled', '双滞后模式', '同一摊位可以分别设置一般提醒与签名提醒。'],
  ['mapBoothHyphenated', '地图摊位添加分隔符', '关闭时显示 A01，开启时显示 A-01。此设置与各天活动地图的编号格式双向同步。'],
  ['requireTaskProducts', '添加任务必填购买商品', '保存活动的商品必填偏好，建单校验将在后续版本接入。'],
];

export function EventPreferenceSwitches({ preferences, disabled, onToggle }: {
  preferences: EventPreferences;
  disabled: boolean;
  onToggle: (key: keyof EventPreferences) => void;
}) {
  const id = useId();
  return <fieldset className="activity-preferences">
    <legend>活动首选项</legend>
    {preferenceSwitches.map(([key, label, help]) =>
      <button type="button" key={key} role="switch" className="activity-preference-switch"
        aria-label={label} aria-checked={preferences[key]} disabled={disabled}
        aria-describedby={`${id}-${key}`} onClick={() => onToggle(key)}>
        <span className="activity-row-text"><strong>{label}</strong><small id={`${id}-${key}`}>{help}</small></span>
        <span className="activity-switch-track" aria-hidden="true" />
      </button>)}
  </fieldset>;
}
