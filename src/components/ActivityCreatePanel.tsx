import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarClock, Check, Crop, ImagePlus, KeyRound, MapPin, Settings2, Trash2, Users, X } from 'lucide-react';
import {
  EVENT_PRIORITY_MODE_DESCRIPTIONS,
  PRIORITY_SHORT_LABELS,
  allowedPrioritiesForEventMode,
  type DemandPriority,
  type EventPriorityMode,
} from '../domain/priority.ts';
import {
  activityStatusLabel,
  computeEffectiveEventStatus,
  computeScheduleBounds,
  formatTokyoDateTime,
  type ActivityInitialPortalDefaults,
} from '../lib/activity-lifecycle.ts';
import {
  expiryDaysToState,
  summarizePortalPriority,
  tryResolveExpiryDays,
  type ExpiryDaysChoice,
} from '../lib/customer-portal-settings.ts';
import type { CustomerPortalFieldMode, CustomerPortalFieldPolicy } from '../lib/customer-portal.ts';
import type { ActivityLocationsInput } from '../lib/activity-locations.ts';
import { draftDayHours, isDayHours, type DayHours } from '../lib/event-calendar.ts';
import type { EventAttempt, InitialEventStatus } from '../lib/event-attempt.ts';
import type { TeamMember } from '../lib/team-members.ts';
import { eventRoleLabels, initialEventRole, type TeamRole } from '../lib/workspace-selection.ts';
import ActivityDateFields from './ActivityDateFields.tsx';
import ActivityLocationFields from './ActivityLocationFields.tsx';
import { ActivityCreationPassphraseField } from './AccessPassphrases.tsx';
import { ActivitySwitch, ActivitySwitchRow } from './ActivityManagementPanel.tsx';
import { useEventBannerPicker } from './EventBannerCropDialog.tsx';
import { Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import './activity-management.css';

export interface ActivityCreatePanelProps {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  teamRole: TeamRole;
  busy: boolean;
  creating: boolean;
  pendingEvent: EventAttempt | null;
  eventName: string;
  onEventNameChange: (value: string) => void;
  /** Cropped 16:9 banner staged for upload right after the activity is created. */
  bannerFile?: File | null;
  onBannerFileChange?: (file: File | null) => void;
  initialStatus: InitialEventStatus;
  onInitialStatusChange: (value: InitialEventStatus) => void;
  priorityMode: EventPriorityMode;
  onPriorityModeChange: (value: EventPriorityMode) => void;
  portalDefaults: ActivityInitialPortalDefaults;
  onPortalDefaultsChange: (value: ActivityInitialPortalDefaults) => void;
  passphrase: string;
  onPassphraseChange: (value: string) => void;
  dates: string[];
  onDatesChange: (dates: string[]) => void;
  hours: (DayHours | undefined)[];
  onHoursChange: (hours: (DayHours | undefined)[]) => void;
  locations: ActivityLocationsInput;
  onLocationsChange: (value: ActivityLocationsInput) => void;
  memberIds: string[];
  onMemberIdsChange: (ids: string[]) => void;
  roster?: { members?: TeamMember[]; error?: string };
  onReloadRoster: () => void;
  error: string;
  onSubmit: () => void;
  onCancel: () => void;
}

const FIELD_MODES: readonly CustomerPortalFieldMode[] = ['hidden', 'optional', 'required'];
const FIELD_MODE_LABELS: Record<CustomerPortalFieldMode, string> = {
  hidden: '隐藏',
  optional: '选填',
  required: '必填',
};
const CONFIG_FIELD_LABELS: Record<'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'note' | 'priority', string> = {
  referenceUnitPriceMinor: '参考单价',
  maxUnitPriceMinor: '单价上限',
  note: '订单备注',
  priority: '优先级',
};

function LifecyclePreview({ dates, hours, initialStatus }: {
  dates: readonly string[]; hours: readonly (DayHours | undefined)[]; initialStatus: InitialEventStatus;
}) {
  const bounds = useMemo(() => {
    const normalized = dates.map((_, index) => {
      const candidate = draftDayHours(hours, index);
      return isDayHours(candidate) ? candidate : null;
    });
    return computeScheduleBounds(dates, normalized);
  }, [dates, hours]);
  const effective = computeEffectiveEventStatus(initialStatus, bounds.startsAt, bounds.endsAt);
  return (
    <div className="activity-lifecycle-preview" role="status" aria-label="自动流转预览">
      <div className="activity-lifecycle-row">
        <strong>开始时间</strong>
        <span className="ui-num">{formatTokyoDateTime(bounds.startsAt)} → 自动转为「活动进行中」</span>
      </div>
      <div className="activity-lifecycle-row">
        <strong>结束时间</strong>
        <span className="ui-num">{formatTokyoDateTime(bounds.endsAt)} → 自动转为「活动已结束」</span>
      </div>
      <div className="activity-lifecycle-row">
        <strong>当前有效状态</strong>
        <span>{effective === initialStatus ? '按计划执行' : `将变为「${activityStatusLabel(effective)}」`}</span>
      </div>
      <p className="activity-lifecycle-note">到达设定时间后自动流转；手动设为「结算中」或「已归档」时不会被覆盖。</p>
    </div>
  );
}

function formatFileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Activity name input with the banner upload folded into it: an image button sits inside the
 * field, and the field itself accepts dropped or pasted images. Nothing extra renders until an
 * image has been cropped; then a compact 16:9 preview strip appears below.
 */
function ActivityNameWithBanner({ value, onChange, disabled, bannerFile, onBannerFileChange }: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  bannerFile: File | null;
  onBannerFileChange?: ((file: File | null) => void) | undefined;
}) {
  const uploadEnabled = Boolean(onBannerFileChange);
  const picker = useEventBannerPicker({
    disabled: disabled || !uploadEnabled,
    onCropped: file => onBannerFileChange?.(file),
  });
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!bannerFile) { setPreviewUrl(null); return; }
    const url = URL.createObjectURL(bannerFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [bannerFile]);
  const resetPicker = picker.reset;
  useEffect(() => { if (!bannerFile) resetPicker(); }, [bannerFile]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="activity-panel-field" style={{ marginBottom: 14 }}>
      <label htmlFor="activity-create-name">活动名称</label>
      <div className="activity-name-upload" data-dragging={picker.dragging || undefined}
        {...(uploadEnabled ? { onPaste: picker.onPaste, ...picker.dropHandlers } : {})}>
        <input id="activity-create-name" type="text" required maxLength={200}
          placeholder="例如：冬季同人即卖会 2026"
          value={value} disabled={disabled}
          onChange={event => onChange(event.currentTarget.value)} />
        {uploadEnabled && (
          <button type="button" className="activity-name-upload-btn" data-active={bannerFile ? '' : undefined}
            disabled={disabled || picker.decoding}
            aria-label={bannerFile ? '更换活动横幅图片' : '添加活动横幅图片（16:9，可拖入或粘贴）'}
            title="添加活动横幅（可拖入或粘贴图片）"
            onClick={picker.openPicker}>
            <ImagePlus size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {picker.error && <p className="activity-panel-alert" role="alert">{picker.error}</p>}
      {bannerFile && previewUrl && (
        <div className="activity-banner-staged">
          <img className="activity-banner-staged-thumb" src={previewUrl} alt="活动横幅预览" />
          <span className="activity-banner-staged-text">
            <strong>活动横幅已就绪</strong>
            <small className="ui-num">16:9 · {formatFileSize(bannerFile.size)} · 建立活动后自动上传</small>
          </span>
          <span className="activity-banner-staged-actions">
            {picker.hasSource && (
              <Button variant="ghost" size="sm" scene="crisp" disabled={disabled} onClick={picker.reopenCrop}>
                <Crop size={13} aria-hidden="true" />重新裁切
              </Button>
            )}
            <Button variant="ghost" size="sm" scene="crisp" disabled={disabled}
              onClick={() => { onBannerFileChange?.(null); picker.reset(); }}>
              <Trash2 size={13} aria-hidden="true" />移除
            </Button>
          </span>
        </div>
      )}
      {picker.elements}
    </div>
  );
}

function PortalDefaultsEditor({ priorityMode, value, onChange, disabled }: {
  priorityMode: EventPriorityMode;
  value: ActivityInitialPortalDefaults;
  onChange: (v: ActivityInitialPortalDefaults) => void;
  disabled: boolean;
}) {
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
  const allowedTiers = allowedPrioritiesForEventMode(priorityMode);
  const policy = value.fieldPolicy;
  const currentAllowed = policy.allowedPriorities ?? [...allowedTiers];
  const setPolicy = (patch: Partial<CustomerPortalFieldPolicy>) => {
    onChange({ ...value, fieldPolicy: { ...policy, ...patch } });
  };
  const togglePriorityTier = (tier: DemandPriority) => {
    const base = currentAllowed.filter(t => allowedTiers.includes(t));
    const nextSet = base.includes(tier) ? base.filter(t => t !== tier) : [...base, tier];
    if (nextSet.length === 0) return;
    const ordered = allowedTiers.filter(t => nextSet.includes(t));
    setPolicy({ allowedPriorities: ordered });
  };
  const configurableFields = ['referenceUnitPriceMinor', 'maxUnitPriceMinor', 'note', 'priority'] as const;
  const policyBodyId = `${baseId}-policy`;
  return (
    // Each group is its own fieldset so the disclosure switch (outside any fieldset) stays usable
    // for reviewing settings even while editing is disabled.
    <div className="activity-portal-form" role="group" aria-label="默认客户分享与活动期实时直通规则">
      <fieldset disabled={disabled} className="activity-flat-section" aria-labelledby={`${baseId}-g1`}>
        <h4 className="activity-flat-title" id={`${baseId}-g1`}>访问权限与有效期</h4>
        <div className="activity-inline-row">
          <span className="activity-row-text">
            <strong id={`${baseId}-access`}>默认访问权限</strong>
            <small>新建客户分享链接时默认采用的权限。</small>
          </span>
          <SegmentedControl<'editable' | 'read_only'> scene="crisp" size="sm" value={value.defaultAccessMode}
            aria-labelledby={`${baseId}-access`}
            onValueChange={mode => onChange({ ...value, defaultAccessMode: mode })} disabled={disabled}>
            <SegmentedControlItem value="editable">允许客户自助编辑</SegmentedControlItem>
            <SegmentedControlItem value="read_only">仅查看清单</SegmentedControlItem>
          </SegmentedControl>
        </div>
        <div className="activity-inline-row">
          <span className="activity-row-text">
            <strong id={`${baseId}-expiry`}>默认链接有效期</strong>
            <small>新建客户分享链接时默认采用的有效期。</small>
          </span>
          <SegmentedControl<ExpiryDaysChoice> scene="crisp" size="sm" value={expiryChoice}
            aria-labelledby={`${baseId}-expiry`}
            onValueChange={handleChoiceChange} disabled={disabled}>
            <SegmentedControlItem value="7d">7 天</SegmentedControlItem>
            <SegmentedControlItem value="30d">30 天</SegmentedControlItem>
            <SegmentedControlItem value="none">永不过期</SegmentedControlItem>
            <SegmentedControlItem value="custom">自定义</SegmentedControlItem>
          </SegmentedControl>
        </div>
        {expiryChoice === 'custom' && (
          <div className="activity-inline-subrow">
            <label htmlFor={`${baseId}-custom-days`}>自定义有效期天数</label>
            <div className="activity-input-suffix">
              <input id={`${baseId}-custom-days`} type="text" inputMode="numeric"
                className="activity-panel-input ui-num"
                value={customDaysText} disabled={disabled} placeholder="1–365"
                aria-invalid={customDaysInvalid || undefined}
                onChange={event => handleCustomDaysChange(event.currentTarget.value)} />
              <span aria-hidden="true">天</span>
            </div>
            {customDaysInvalid && (
              <small className="activity-panel-help" role="alert">请输入 1–365 之间的整数天数（未生效前沿用上一个有效值）。</small>
            )}
          </div>
        )}
      </fieldset>

      <fieldset disabled={disabled} className="activity-flat-section" aria-labelledby={`${baseId}-g2`}>
        <h4 className="activity-flat-title" id={`${baseId}-g2`}>活动期同步与截单控制</h4>
        <div className="activity-policy-rows">
          <ActivitySwitchRow title="活动期实时直通"
            description="开启后，客户在活动进行中提交的修改会实时同步至现场摊位清单。"
            checked={value.allowRealtimeImport} disabled={disabled}
            onCheckedChange={checked => onChange({ ...value, allowRealtimeImport: checked })} />
          <ActivitySwitchRow title="整场截单锁定"
            description="开启后立即锁定全部客户分享链接，禁止客户新增或修改需求。"
            checked={value.cutoffLocked} disabled={disabled}
            onCheckedChange={checked => onChange({ ...value, cutoffLocked: checked })} />
        </div>
      </fieldset>

      <div className="activity-flat-section">
        <div className="activity-flat-head">
          <span className="activity-row-text">
            <strong className="activity-flat-title" id={`${baseId}-g3`}>客户端表单字段与优先级控权</strong>
            <small>{summarizePortalPriority(priorityMode, policy)}</small>
          </span>
          <label className="activity-switch-inline">
            <span>展开自定义字段</span>
            <ActivitySwitch checked={policyExpanded} onCheckedChange={setPolicyExpanded}
              aria-controls={policyExpanded ? policyBodyId : undefined} />
          </label>
        </div>
        {policyExpanded && (
          <fieldset disabled={disabled} className="activity-policy-rows" id={policyBodyId}
            aria-labelledby={`${baseId}-g3`}>
            <ActivitySwitchRow title="允许客户新增需求" checked={policy.allowAdd} disabled={disabled}
              onCheckedChange={checked => setPolicy({ allowAdd: checked })} />
            <ActivitySwitchRow title="允许客户移除需求" checked={policy.allowRemove} disabled={disabled}
              onCheckedChange={checked => setPolicy({ allowRemove: checked })} />
            {configurableFields.map(field => (
              <div className="activity-policy-row" key={field} data-mode={policy[field]}>
                <span className="activity-row-text">
                  <strong id={`${baseId}-field-${field}`}>{CONFIG_FIELD_LABELS[field]}</strong>
                </span>
                <SegmentedControl<CustomerPortalFieldMode> scene="crisp" size="sm" value={policy[field]}
                  aria-labelledby={`${baseId}-field-${field}`}
                  onValueChange={mode => setPolicy({ [field]: mode } as Partial<CustomerPortalFieldPolicy>)}
                  disabled={disabled}>
                  {FIELD_MODES.map(mode => (
                    <SegmentedControlItem key={mode} value={mode}>{FIELD_MODE_LABELS[mode]}</SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
            ))}
            {priorityMode !== 'off' && policy.priority !== 'hidden' && allowedTiers.length > 0 && (
              <div className="activity-policy-row">
                <span className="activity-row-text">
                  <strong id={`${baseId}-tiers`}>可选优先级（至少保留 1 档）</strong>
                </span>
                <div className="activity-priority-pills" role="group" aria-labelledby={`${baseId}-tiers`}>
                  {allowedTiers.map(tier => {
                    const active = currentAllowed.includes(tier);
                    return (
                      <button type="button" key={tier} className="activity-priority-pill"
                        aria-pressed={active} disabled={disabled}
                        onClick={() => togglePriorityTier(tier)}>
                        {PRIORITY_SHORT_LABELS[tier]}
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

export default function ActivityCreatePanel(props: ActivityCreatePanelProps) {
  const {
    client, userId, teamId, teamRole,
    busy, creating, pendingEvent,
    eventName, onEventNameChange,
    bannerFile = null, onBannerFileChange,
    initialStatus, onInitialStatusChange,
    priorityMode, onPriorityModeChange,
    portalDefaults, onPortalDefaultsChange,
    passphrase, onPassphraseChange,
    dates, onDatesChange, hours, onHoursChange,
    locations, onLocationsChange,
    memberIds, onMemberIdsChange,
    roster, onReloadRoster,
    error, onSubmit, onCancel,
  } = props;

  const settingsDisabled = busy || Boolean(pendingEvent);
  const members = roster?.members ?? [];
  const showMembers = !pendingEvent;
  const showLocations = !pendingEvent;
  const configurePassphrase = !pendingEvent || pendingEvent.input.configurePassphrase === true;

  const allMembersChecked = members.length > 0 && members.every(member => memberIds.includes(member.userId));
  const toggleMember = (id: string, checked: boolean) => {
    if (checked) {
      if (!memberIds.includes(id)) onMemberIdsChange([...memberIds, id]);
    } else {
      onMemberIdsChange(memberIds.filter(value => value !== id));
    }
  };

  return (
    <div className="activity-panel" aria-label="新建活动">
      <header className="activity-panel-header">
        <div className="activity-panel-header-info">
          <h2>新建活动</h2>
          <p>一次配齐举办日程、优先级分档与默认客户分享规则。</p>
        </div>
        {!pendingEvent && (
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating} onClick={onCancel}>
            <X size={14} aria-hidden="true" />取消
          </Button>
        )}
      </header>

      {/* Section 1 */}
      <section className="activity-panel-section" aria-labelledby="activity-create-s1">
        <div className="activity-panel-section-heading">
          <h3 id="activity-create-s1"><CalendarClock size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />基本信息与举办日程</h3>
        </div>
        <ActivityNameWithBanner value={eventName} onChange={onEventNameChange} disabled={busy || creating}
          bannerFile={bannerFile} onBannerFileChange={onBannerFileChange} />

        <div className="activity-panel-field" style={{ marginBottom: 14 }}>
          <span className="activity-panel-label">初始状态</span>
          <SegmentedControl<InitialEventStatus> scene="crisp" size="sm" value={initialStatus}
            onValueChange={onInitialStatusChange} disabled={settingsDisabled}>
            <SegmentedControlItem value="draft">草稿</SegmentedControlItem>
            <SegmentedControlItem value="prepared">准备中</SegmentedControlItem>
          </SegmentedControl>
          <p className="activity-panel-help">到达下方的开始时间后，草稿或准备中的活动会自动转为「活动进行中」。</p>
        </div>

        <ActivityDateFields dates={dates} hours={hours} disabled={busy || creating || Boolean(pendingEvent)}
          onChange={onDatesChange} onHoursChange={onHoursChange} />

        <LifecyclePreview dates={dates} hours={hours} initialStatus={initialStatus} />
      </section>

      {/* Section 2 */}
      {showLocations && (
        <section className="activity-panel-section" aria-labelledby="activity-create-s2">
          <div className="activity-panel-section-heading">
            <h3 id="activity-create-s2"><MapPin size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />会场与展厅</h3>
          </div>
          <ActivityLocationFields client={client} userId={userId} teamId={teamId}
            dates={dates} value={locations} disabled={busy || creating}
            onChange={onLocationsChange} />
        </section>
      )}

      {/* Section 3 */}
      <section className="activity-panel-section" aria-labelledby="activity-create-s3">
        <div className="activity-panel-section-heading">
          <h3 id="activity-create-s3"><Settings2 size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />活动级首选项</h3>
          <small>收纳 v0.3.0–v0.4.0 的优先级、客户分享与截单规则</small>
        </div>

        <div className="activity-panel-field" style={{ marginBottom: 14 }}>
          <span className="activity-panel-label">优先级分档模式</span>
          <SegmentedControl<EventPriorityMode> scene="crisp" size="sm" value={priorityMode}
            onValueChange={onPriorityModeChange} disabled={settingsDisabled}>
            <SegmentedControlItem value="five_tier">5 档</SegmentedControlItem>
            <SegmentedControlItem value="three_tier">3 档</SegmentedControlItem>
            <SegmentedControlItem value="off">关闭优先级</SegmentedControlItem>
          </SegmentedControl>
          <p className="activity-panel-help">{EVENT_PRIORITY_MODE_DESCRIPTIONS[priorityMode]}</p>
        </div>

        <PortalDefaultsEditor priorityMode={priorityMode} value={portalDefaults}
          onChange={onPortalDefaultsChange} disabled={settingsDisabled} />
      </section>

      {/* Section 4 */}
      <section className="activity-panel-section" aria-labelledby="activity-create-s4">
        <div className="activity-panel-section-heading">
          <h3 id="activity-create-s4"><KeyRound size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />参会成员与合言葉</h3>
        </div>

        {configurePassphrase && (
          <div style={{ marginBottom: 12 }}>
            <ActivityCreationPassphraseField value={passphrase} pending={Boolean(pendingEvent)}
              disabled={busy || creating} onChange={onPassphraseChange} />
          </div>
        )}

        {showMembers && (
          <>
            <div className="activity-member-toolbar">
              <Users size={14} aria-hidden="true" />
              <span className="activity-panel-label" style={{ margin: 0 }}>团队成员（{members.length}）</span>
              {members.length > 1 && (
                <>
                  <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating || allMembersChecked}
                    onClick={() => onMemberIdsChange(members.map(m => m.userId))}>
                    <Check size={13} aria-hidden="true" />全选
                  </Button>
                  <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating || memberIds.length === 0}
                    onClick={() => onMemberIdsChange([])}>
                    <X size={13} aria-hidden="true" />清空
                  </Button>
                </>
              )}
              <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating}
                onClick={onReloadRoster}>刷新名单</Button>
            </div>
            {roster?.error && <p className="activity-panel-alert" role="alert">{roster.error}</p>}
            {members.length === 0 ? (
              <p className="activity-panel-help">当前团队暂无其他成员。活动创建后可再通过合言葉邀请加入。</p>
            ) : (
              <ul className="activity-member-list">
                {members.map(member => (
                  <li key={member.userId}>
                    <label className="activity-member-item">
                      <input type="checkbox" checked={memberIds.includes(member.userId)}
                        disabled={busy || creating}
                        onChange={event => toggleMember(member.userId, event.currentTarget.checked)} />
                      <strong>{member.displayName}</strong>
                      <small>活动{eventRoleLabels[initialEventRole(member.role)]}</small>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <footer className="activity-panel-footer">
        <div style={{ flex: 1, minWidth: 0 }}>
          {error && <p className="activity-panel-alert" role="alert">{error}</p>}
          {pendingEvent && !error && (
            <p className="activity-panel-recovery" role="status">
              上次活动创建未确认完成。请核对内容后重试，系统会比对同一次创建。
            </p>
          )}
        </div>
        <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating} onClick={onCancel}>
          取消
        </Button>
        <Button className="activity-footer-primary" variant="primary" size="md" scene="crisp"
          loading={creating} disabled={busy || creating || !eventName.trim()}
          onClick={onSubmit}>
          {creating ? '正在创建…' : pendingEvent ? '核对上次创建' : '建立活动'}
        </Button>
      </footer>
    </div>
  );
}
