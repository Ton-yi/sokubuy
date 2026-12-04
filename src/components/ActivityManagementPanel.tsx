import { useEffect, useId, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, Archive, ArrowRight, CalendarClock, CalendarDays, ExternalLink, Save, Settings2, Shield, Trash2 } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogCompactHeader,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogScrollBody,
  DialogStickyFooter,
  DialogTabsBar,
  DialogTitle,
  SegmentedControl,
  SegmentedControlItem,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../ui/index.ts';
import {
  ACTIVITY_STATUSES,
  ACTIVITY_STATUS_DESCRIPTIONS,
  ACTIVITY_STATUS_LABELS,
  activityStatusLabel,
  activityStatusTone,
  batchArchiveTeamEvents,
  batchDeleteTeamEvents,
  classifyBatchDeletion,
  computeScheduleBounds,
  defaultActivityInitialPortalDefaults,
  deleteTeamEvent,
  formatRecordCountsSummary,
  formatTokyoDateTime,
  isActivityStatus,
  isManualProtectedStatus,
  updateEventManagement,
  type ActivityInitialPortalDefaults,
  type ActivityRecordCounts,
  type ActivityStatus,
} from '../lib/activity-lifecycle.ts';
import {
  EVENT_PRIORITY_MODE_DESCRIPTIONS,
  EVENT_PRIORITY_MODE_LABELS,
  PRIORITY_SHORT_LABELS,
  allowedPrioritiesForEventMode,
  type DemandPriority,
  type EventPriorityMode,
} from '../domain/priority.ts';
import {
  loadCustomerPortalLinks,
  updateCustomerPortalEventSettings,
  cloneCustomerPortalFieldPolicy,
  type CustomerPortalChatPermissionGrant,
  type CustomerPortalFieldMode,
  type CustomerPortalFieldPolicy,
  type CustomerPortalNoticeConfig,
} from '../lib/customer-portal.ts';
import type { CustomerPortalIntakeDefaults } from '../lib/customer-portal-intake-model.ts';
import {
  expiryDaysToState,
  summarizePortalPriority,
  tryResolveExpiryDays,
  type ExpiryDaysChoice,
} from '../lib/customer-portal-settings.ts';
import { loadEventDays, saveEventSchedule, type EventDays } from '../lib/map-management.ts';
import { blankDayHours, draftDayHours, isDayHours, resolveEventHours, type DayHours } from '../lib/event-calendar.ts';
import { operationId } from '../lib/id.ts';
import type { TeamActivityEntry } from '../lib/workspace-directory.ts';
import ActivityDateFields from './ActivityDateFields.tsx';
import './activity-management.css';

const FIELD_MODES: readonly CustomerPortalFieldMode[] = ['hidden', 'optional', 'required'];
const FIELD_MODE_LABELS: Record<CustomerPortalFieldMode, string> = {
  hidden: '隐藏', optional: '选填', required: '必填',
};
const CONFIG_FIELD_LABELS: Record<'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'note' | 'priority', string> = {
  referenceUnitPriceMinor: '参考单价',
  maxUnitPriceMinor: '单价上限',
  note: '订单备注',
  priority: '优先级',
};

export interface ActivitySettingsPanelProps {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  event: {
    id: string;
    name: string;
    status: string;
    storedStatus?: ActivityStatus;
    startsAt: string | null;
    effectiveStartsAt?: string | null;
    effectiveEndsAt?: string | null;
    priorityMode?: EventPriorityMode;
    canManage: boolean;
    canManageLifecycle?: boolean;
    recordCounts?: ActivityRecordCounts;
  };
  disabled?: boolean;
  showScheduleEditor?: boolean;
  onUpdated: () => void;
  onDeleted?: (eventId: string) => void;
  onOpenPortalLinks?: () => void;
  onBusyChange?: (busy: boolean) => void;
}

export interface ActivityManagementModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: SupabaseClient;
  userId: string;
  teamId: string;
  event: TeamActivityEntry | null;
  disabled?: boolean;
  onUpdated: () => void;
  onDeleted: (eventId: string) => void;
  onOpenEvent?: (eventId: string) => void;
  onBusyChange?: (busy: boolean) => void;
}

export interface ActivityDeleteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: SupabaseClient;
  userId: string;
  teamId: string;
  target: {
    id: string;
    name: string;
    status: string;
    recordCounts?: ActivityRecordCounts;
  } | null;
  onDeleted: (eventId: string) => void;
  onArchived?: (eventId: string) => void;
  onBusyChange?: (busy: boolean) => void;
}

export interface ActivityBatchActionDialogProps {
  open: boolean;
  mode: 'archive' | 'delete';
  onOpenChange: (open: boolean) => void;
  client: SupabaseClient;
  userId: string;
  teamId: string;
  targets: readonly TeamActivityEntry[];
  onCompleted: (result: { action: 'archive' | 'delete'; ids: string[]; message: string }) => void;
  onBusyChange?: (busy: boolean) => void;
}

// ---------- ActivitySettingsPanel ----------

function BasicAndStatusSection({ client, userId, teamId, event, disabled, onUpdated, onBusy }: {
  client: SupabaseClient; userId: string; teamId: string;
  event: ActivitySettingsPanelProps['event'];
  disabled: boolean;
  onUpdated: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const initialStatus: ActivityStatus = isActivityStatus(event.status) ? event.status : (event.storedStatus ?? 'draft');
  const initialPriorityMode: EventPriorityMode = event.priorityMode ?? 'three_tier';
  const [name, setName] = useState(event.name);
  const [status, setStatus] = useState<ActivityStatus>(initialStatus);
  const [priorityMode, setPriorityMode] = useState<EventPriorityMode>(initialPriorityMode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setName(event.name);
    setStatus(initialStatus);
    setPriorityMode(initialPriorityMode);
    setError(''); setNotice('');
  }, [event.id, event.name, initialStatus, initialPriorityMode]);

  const canManageLifecycle = event.canManageLifecycle ?? event.canManage;
  const trimmedName = name.trim();
  const nameChanged = trimmedName !== event.name.trim();
  const statusChanged = status !== initialStatus;
  const priorityChanged = priorityMode !== initialPriorityMode;
  const hasChanges = nameChanged || statusChanged || priorityChanged;
  const canSave = canManageLifecycle && !disabled && !saving && hasChanges && Boolean(trimmedName);
  const effectiveStatus = isActivityStatus(event.status) ? event.status : status;
  const storedStatus = event.storedStatus ?? effectiveStatus;
  const divergent = storedStatus !== effectiveStatus;

  async function save() {
    if (!canSave) return;
    setSaving(true); setError(''); setNotice(''); onBusy(true);
    try {
      await updateEventManagement(client, userId, {
        teamId, eventId: event.id,
        ...(nameChanged ? { name: trimmedName } : {}),
        ...(statusChanged ? { status } : {}),
        ...(priorityChanged ? { priorityMode } : {}),
      });
      setNotice('活动基本与状态设置已保存。');
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '暂时无法保存，请重试。');
    } finally {
      setSaving(false); onBusy(false);
    }
  }

  return (
    <section className="activity-panel-section" aria-labelledby={`${event.id}-basic`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-basic`}><Settings2 size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />基本信息与六态生命周期流转</h3>
        <span className="activity-pill" data-tone={activityStatusTone(effectiveStatus)}>当前：{activityStatusLabel(effectiveStatus)}</span>
      </div>

      <div className="activity-panel-field" style={{ marginBottom: 14 }}>
        <label htmlFor={`${event.id}-name`}>活动名称</label>
        <input id={`${event.id}-name`} type="text" maxLength={200} required
          value={name} disabled={disabled || saving || !canManageLifecycle}
          onChange={ev => setName(ev.currentTarget.value)} />
      </div>

      <div style={{ marginBottom: 14 }}>
        <span className="activity-panel-label" style={{ display: 'block', marginBottom: 8 }}>六态状态</span>
        <ul className="activity-status-grid">
          {ACTIVITY_STATUSES.map(key => (
            <li key={key}>
              <button type="button" aria-pressed={status === key}
                disabled={disabled || saving || !canManageLifecycle}
                onClick={() => setStatus(key)}>
                <strong>{ACTIVITY_STATUS_LABELS[key]}</strong>
                <small>{ACTIVITY_STATUS_DESCRIPTIONS[key]}</small>
              </button>
            </li>
          ))}
        </ul>
        {divergent && (
          <p className="activity-panel-help" style={{ marginTop: 8 }}>
            存储状态为「{activityStatusLabel(storedStatus)}」，由时间规则推导为「{activityStatusLabel(effectiveStatus)}」。
          </p>
        )}
        {(event.effectiveStartsAt || event.effectiveEndsAt) && (
          <div className="activity-lifecycle-preview" style={{ marginTop: 10 }}>
            <div className="activity-lifecycle-row">
              <strong>开始</strong>
              <span className="ui-num">{formatTokyoDateTime(event.effectiveStartsAt)} → 自动进入进行中</span>
            </div>
            <div className="activity-lifecycle-row">
              <strong>结束</strong>
              <span className="ui-num">{formatTokyoDateTime(event.effectiveEndsAt)} → 自动进入已结束</span>
            </div>
            <p className="activity-lifecycle-note">
              「结算中」「已归档」为手动保护状态，不受时间规则覆写；
              「活动已结束」仍可在对照结算页正常记账与对账结算。
            </p>
          </div>
        )}
        {isManualProtectedStatus(status) && (
          <p className="activity-panel-help" style={{ marginTop: 8 }}>
            已选择手动保护状态「{ACTIVITY_STATUS_LABELS[status]}」，之后不会被时间规则自动覆写。
          </p>
        )}
      </div>

      <div className="activity-panel-field" style={{ marginBottom: 14 }}>
        <span className="activity-panel-label">优先级分档模式</span>
        <SegmentedControl<EventPriorityMode> scene="crisp" size="sm" value={priorityMode}
          onValueChange={setPriorityMode} disabled={disabled || saving || !canManageLifecycle}>
          <SegmentedControlItem value="five_tier">5 档</SegmentedControlItem>
          <SegmentedControlItem value="three_tier">3 档</SegmentedControlItem>
          <SegmentedControlItem value="off">关闭优先级</SegmentedControlItem>
        </SegmentedControl>
        <p className="activity-panel-help">{EVENT_PRIORITY_MODE_DESCRIPTIONS[priorityMode]}</p>
      </div>

      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      {notice && <p className="activity-panel-help" role="status">{notice}</p>}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button variant="primary" size="sm" scene="crisp" loading={saving}
          disabled={!canSave}
          onClick={() => void save()}>
          <Save size={13} aria-hidden="true" />保存基本与状态设置
        </Button>
      </div>
    </section>
  );
}

function ScheduleEditorSection({ client, userId, teamId, event, disabled, onUpdated, onBusy }: {
  client: SupabaseClient; userId: string; teamId: string;
  event: ActivitySettingsPanelProps['event'];
  disabled: boolean;
  onUpdated: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [calendar, setCalendar] = useState<EventDays>();
  const [dates, setDates] = useState<string[]>([]);
  const [hours, setHours] = useState<(DayHours | undefined)[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const scope = `${userId}:${teamId}:${event.id}`;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(''); setNotice('');
    void loadEventDays(client, { teamId, eventId: event.id, userId, localScope: scope }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        setCalendar(result);
        setDates([...result.days]);
        setHours(result.schedules?.map(schedule =>
          schedule.openTime && schedule.closeTime
            ? { openTime: schedule.openTime, closeTime: schedule.closeTime }
            : { ...blankDayHours }
        ) ?? result.days.map(() => ({ ...blankDayHours })));
      })
      .catch(cause => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : '暂时无法读取举办日程。');
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [client, scope, teamId, userId, event.id, reload]);

  const bounds = useMemo(() => {
    const normalized = dates.map((_, index) => {
      const candidate = draftDayHours(hours, index);
      return isDayHours(candidate) ? candidate : null;
    });
    return computeScheduleBounds(dates, normalized);
  }, [dates, hours]);

  async function save() {
    if (!calendar || saving || disabled) return;
    setSaving(true); setError(''); setNotice(''); onBusy(true);
    try {
      const resolvedHours = resolveEventHours(hours, dates.length);
      const result = await saveEventSchedule(client, { teamId, eventId: event.id, userId, localScope: scope },
        calendar, dates, resolvedHours);
      setCalendar(result);
      setNotice('举办日期与起止时间已保存并同步状态。');
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试。');
    } finally {
      setSaving(false); onBusy(false);
    }
  }

  return (
    <section className="activity-panel-section" aria-labelledby={`${event.id}-schedule`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-schedule`}><CalendarClock size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />举办日与起止时间</h3>
        <Button variant="ghost" size="sm" scene="crisp" disabled={saving || loading}
          onClick={() => setReload(value => value + 1)}>刷新</Button>
      </div>
      {loading ? (
        <p className="activity-panel-help" role="status">正在读取举办日程…</p>
      ) : error && !calendar ? (
        <p className="activity-panel-alert" role="alert">{error}</p>
      ) : (
        <>
          <ActivityDateFields dates={dates} hours={hours} disabled={disabled || saving}
            onChange={setDates} onHoursChange={setHours} />
          <div className="activity-lifecycle-preview" style={{ marginTop: 10 }}>
            <div className="activity-lifecycle-row">
              <strong>开始</strong><span className="ui-num">{formatTokyoDateTime(bounds.startsAt)}</span>
            </div>
            <div className="activity-lifecycle-row">
              <strong>结束</strong><span className="ui-num">{formatTokyoDateTime(bounds.endsAt)}</span>
            </div>
          </div>
          {error && <p className="activity-panel-alert" role="alert">{error}</p>}
          {notice && <p className="activity-panel-help" role="status">{notice}</p>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
            <Button variant="primary" size="sm" scene="crisp" loading={saving}
              disabled={disabled || saving || !calendar || dates.length === 0}
              onClick={() => void save()}>
              <Save size={13} aria-hidden="true" />保存举办日程
            </Button>
          </div>
          {calendar?.schedules && (
            <p className="activity-panel-help" style={{ marginTop: 8 }}>
              当前举办日版本：<span className="ui-num">{calendar.revision}</span>
              ，共 <span className="ui-num">{calendar.schedules.length}</span> 天。
            </p>
          )}
        </>
      )}
    </section>
  );
}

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

function PortalDefaultsSection({ client, userId, teamId, event, disabled, onOpenPortalLinks, onBusy }: {
  client: SupabaseClient; userId: string; teamId: string;
  event: ActivitySettingsPanelProps['event'];
  disabled: boolean;
  onOpenPortalLinks?: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [loaded, setLoaded] = useState<PortalSettingsLoaded>();
  const [draft, setDraft] = useState<ActivityInitialPortalDefaults>(defaultActivityInitialPortalDefaults);
  const [expiryChoice, setExpiryChoice] = useState<ExpiryDaysChoice>('30d');
  const [customDaysText, setCustomDaysText] = useState<string>('14');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);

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
          setError(cause instanceof Error ? cause.message : '暂时无法读取默认分享设置。');
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [client, teamId, userId, event.id, reload]);

  async function save() {
    if (!loaded || saving || disabled) return;
    const resolvedExpiry = tryResolveExpiryDays(expiryChoice, customDaysText);
    if (resolvedExpiry === 'invalid') {
      setError('自定义有效期请填写 1–365 之间的整数天数。');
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
      setNotice('默认客户分享规则已保存。');
      setReload(value => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试。');
    } finally {
      setSaving(false); onBusy(false);
    }
  }

  const priorityMode = event.priorityMode ?? 'three_tier';
  const handleChoiceChange = (choice: ExpiryDaysChoice) => {
    setExpiryChoice(choice);
    const resolved = tryResolveExpiryDays(choice, customDaysText);
    if (resolved !== 'invalid') {
      setDraft(prev => ({ ...prev, defaultExpiryDays: resolved }));
    }
  };
  const handleCustomDaysChange = (raw: string) => {
    setExpiryChoice('custom');
    setCustomDaysText(raw);
    const resolved = tryResolveExpiryDays('custom', raw);
    if (resolved !== 'invalid') {
      setDraft(prev => ({ ...prev, defaultExpiryDays: resolved }));
    }
  };
  const allowedTiers = allowedPrioritiesForEventMode(priorityMode);
  const policy = draft.fieldPolicy;
  const currentAllowed = policy.allowedPriorities ?? [...allowedTiers];
  const setPolicy = (patch: Partial<CustomerPortalFieldPolicy>) => {
    setDraft({ ...draft, fieldPolicy: { ...policy, ...patch } });
  };
  const togglePriorityTier = (tier: DemandPriority) => {
    const base = currentAllowed.filter(t => allowedTiers.includes(t));
    const nextSet = base.includes(tier) ? base.filter(t => t !== tier) : [...base, tier];
    if (nextSet.length === 0) return;
    const ordered = allowedTiers.filter(t => nextSet.includes(t));
    setPolicy({ allowedPriorities: ordered });
  };
  const configurableFields = ['referenceUnitPriceMinor', 'maxUnitPriceMinor', 'note', 'priority'] as const;

  return (
    <section className="activity-panel-section" aria-labelledby={`${event.id}-portal`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-portal`}>默认客户分享与活动期实时直通规则</h3>
        {onOpenPortalLinks && (
          <Button variant="ghost" size="sm" scene="crisp" onClick={onOpenPortalLinks}>
            前往客户分享完整页<ExternalLink size={13} aria-hidden="true" />
          </Button>
        )}
      </div>
      {loading ? (
        <p className="activity-panel-help" role="status">正在读取默认分享设置…</p>
      ) : !loaded ? (
        <>
          <p className="activity-panel-alert" role="alert">{error || '暂时无法读取默认分享设置。'}</p>
          <Button variant="secondary" size="sm" scene="crisp" onClick={() => setReload(v => v + 1)}>重试</Button>
        </>
      ) : (
        <fieldset disabled={disabled || saving || !event.canManage} className="activity-portal-defaults">
          <legend className="sr-only">默认客户分享</legend>
          <div className="activity-portal-row">
            <span className="activity-panel-label">默认访问权限</span>
            <SegmentedControl<'editable' | 'read_only'> scene="crisp" size="sm"
              value={draft.defaultAccessMode}
              onValueChange={mode => setDraft({ ...draft, defaultAccessMode: mode })}>
              <SegmentedControlItem value="editable">允许客户自助编辑</SegmentedControlItem>
              <SegmentedControlItem value="read_only">仅查看清单</SegmentedControlItem>
            </SegmentedControl>
          </div>
          <div className="activity-portal-row">
            <span className="activity-panel-label">默认链接有效期</span>
            <SegmentedControl<ExpiryDaysChoice> scene="crisp" size="sm" value={expiryChoice}
              onValueChange={handleChoiceChange}>
              <SegmentedControlItem value="7d">7 天</SegmentedControlItem>
              <SegmentedControlItem value="30d">30 天</SegmentedControlItem>
              <SegmentedControlItem value="none">永不过期</SegmentedControlItem>
              <SegmentedControlItem value="custom">自定义</SegmentedControlItem>
            </SegmentedControl>
            {expiryChoice === 'custom' && (
              <input type="text" inputMode="numeric" className="activity-panel-input ui-num"
                style={{ maxWidth: 140 }} value={customDaysText} aria-label="自定义有效期天数"
                placeholder="1–365 天"
                onChange={ev => handleCustomDaysChange(ev.currentTarget.value)} />
            )}
          </div>
          <label className="activity-toggle-field">
            <input type="checkbox" checked={draft.allowRealtimeImport}
              onChange={ev => setDraft({ ...draft, allowRealtimeImport: ev.currentTarget.checked })} />
            <span>
              <strong>活动期实时直通</strong>
              <small>开启后，客户在活动进行中提交的修改会实时同步至现场摊位清单。</small>
            </span>
          </label>
          <label className="activity-toggle-field">
            <input type="checkbox" checked={draft.cutoffLocked}
              onChange={ev => setDraft({ ...draft, cutoffLocked: ev.currentTarget.checked })} />
            <span>
              <strong>整场截单锁定</strong>
              <small>开启后立即锁定全部客户分享链接，禁止客户新增或修改需求。</small>
            </span>
          </label>

          <details className="activity-field-policy">
            <summary>
              <span>客户端表单字段与优先级控权</span>
              <small>{summarizePortalPriority(priorityMode, policy)}</small>
            </summary>
            <div className="activity-field-policy-body">
              <div className="activity-field-policy-row">
                <label className="activity-toggle-field" style={{ padding: '6px 10px' }}>
                  <input type="checkbox" checked={policy.allowAdd}
                    onChange={ev => setPolicy({ allowAdd: ev.currentTarget.checked })} />
                  <span><strong>允许客户新增需求</strong></span>
                </label>
                <label className="activity-toggle-field" style={{ padding: '6px 10px' }}>
                  <input type="checkbox" checked={policy.allowRemove}
                    onChange={ev => setPolicy({ allowRemove: ev.currentTarget.checked })} />
                  <span><strong>允许客户移除需求</strong></span>
                </label>
              </div>
              {configurableFields.map(field => (
                <div className="activity-field-policy-row" key={field}>
                  <span className="activity-panel-label">{CONFIG_FIELD_LABELS[field]}</span>
                  <SegmentedControl<CustomerPortalFieldMode> scene="crisp" size="sm" value={policy[field]}
                    onValueChange={mode => setPolicy({ [field]: mode } as Partial<CustomerPortalFieldPolicy>)}>
                    {FIELD_MODES.map(mode => (
                      <SegmentedControlItem key={mode} value={mode}>{FIELD_MODE_LABELS[mode]}</SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                </div>
              ))}
              {priorityMode !== 'off' && policy.priority !== 'hidden' && allowedTiers.length > 0 && (
                <div className="activity-field-policy-row">
                  <span className="activity-panel-label">可选优先级（至少保留 1 档）</span>
                  <div className="activity-priority-pills">
                    {allowedTiers.map(tier => {
                      const active = currentAllowed.includes(tier);
                      return (
                        <button type="button" key={tier} className="activity-priority-pill" aria-pressed={active}
                          onClick={() => togglePriorityTier(tier)}>
                          {PRIORITY_SHORT_LABELS[tier]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </details>

          {error && <p className="activity-panel-alert" role="alert">{error}</p>}
          {notice && <p className="activity-panel-help" role="status">{notice}</p>}
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button variant="primary" size="sm" scene="crisp" loading={saving}
              disabled={!event.canManage}
              onClick={() => void save()}>
              <Save size={13} aria-hidden="true" />保存默认分享规则
            </Button>
          </div>
        </fieldset>
      )}
    </section>
  );
}

function DangerSection({ client, userId, teamId, event, disabled, onUpdated, onDeleted, onBusy }: {
  client: SupabaseClient; userId: string; teamId: string;
  event: ActivitySettingsPanelProps['event'];
  disabled: boolean;
  onUpdated: () => void;
  onDeleted?: (eventId: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [error, setError] = useState('');
  const canManageLifecycle = event.canManageLifecycle ?? event.canManage;

  if (!canManageLifecycle) return null;

  const alreadyArchived = event.status === 'archived';

  async function archive() {
    setArchiving(true); setError(''); onBusy(true);
    try {
      await batchArchiveTeamEvents(client, userId, teamId, [event.id]);
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '归档失败，请重试。');
    } finally {
      setArchiving(false); onBusy(false);
    }
  }

  return (
    <section className="activity-panel-section" aria-labelledby={`${event.id}-danger`}
      style={{ borderColor: 'var(--ui-danger-border)' }}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-danger`} style={{ color: 'var(--ui-danger-fg)' }}>
          <Shield size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />归档与删除（危险操作区）
        </h3>
      </div>
      <p className="activity-panel-help">
        归档后状态固定为「已归档」，不会被时间规则自动覆写，保留全部历史账目；删除会彻底移除活动。
      </p>
      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <Button variant="secondary" size="sm" scene="crisp"
          disabled={disabled || archiving || alreadyArchived}
          loading={archiving}
          onClick={() => void archive()}>
          <Archive size={13} aria-hidden="true" />归档此活动
        </Button>
        <Button variant="danger" size="sm" scene="crisp" disabled={disabled || archiving}
          onClick={() => setDeleteOpen(true)}>
          <Trash2 size={13} aria-hidden="true" />删除此活动…
        </Button>
      </div>

      <ActivityDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}
        client={client} userId={userId} teamId={teamId}
        target={{ id: event.id, name: event.name, status: event.status, recordCounts: event.recordCounts }}
        onDeleted={id => { setDeleteOpen(false); onDeleted?.(id); }}
        onArchived={() => { setDeleteOpen(false); onUpdated(); }}
        onBusyChange={onBusy} />
    </section>
  );
}

export function ActivitySettingsPanel({
  client, userId, teamId, event, disabled = false, showScheduleEditor = false,
  onUpdated, onDeleted, onOpenPortalLinks, onBusyChange,
}: ActivitySettingsPanelProps) {
  const notifyBusy = (busy: boolean) => { onBusyChange?.(busy); };

  return (
    <div className="activity-panel" aria-label={`管理 ${event.name}`}>
      <BasicAndStatusSection client={client} userId={userId} teamId={teamId}
        event={event} disabled={disabled} onUpdated={onUpdated} onBusy={notifyBusy} />
      {showScheduleEditor && event.canManage && (
        <ScheduleEditorSection client={client} userId={userId} teamId={teamId}
          event={event} disabled={disabled} onUpdated={onUpdated} onBusy={notifyBusy} />
      )}
      {event.canManage && (
        <PortalDefaultsSection client={client} userId={userId} teamId={teamId}
          event={event} disabled={disabled} onOpenPortalLinks={onOpenPortalLinks} onBusy={notifyBusy} />
      )}
      <DangerSection client={client} userId={userId} teamId={teamId}
        event={event} disabled={disabled} onUpdated={onUpdated} onDeleted={onDeleted} onBusy={notifyBusy} />
    </div>
  );
}

// ---------- ActivityManagementModal ----------

type ActivityModalTab = 'overview' | 'basics' | 'schedule' | 'sharing' | 'danger';

function formatOverviewDate(value: string | null | undefined): string {
  if (!value) return '未设日期';
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) return value.replaceAll('-', '/');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未设日期';
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' }).format(date);
}

function OverviewTab({ event, onOpenEvent }: { event: TeamActivityEntry; onOpenEvent?: (eventId: string) => void }) {
  const effectiveStatus = isActivityStatus(event.status) ? event.status : (event.storedStatus ?? 'draft');
  const storedStatus = event.storedStatus ?? effectiveStatus;
  const divergent = storedStatus !== effectiveStatus;
  const priorityMode = event.priorityMode ?? 'three_tier';
  const priorityShort = priorityMode === 'five_tier' ? '5 档' : priorityMode === 'three_tier' ? '3 档' : '关闭';
  const dayCount = event.days?.length ?? 0;
  const firstDay = dayCount > 0 ? formatOverviewDate(event.days[0]) : formatOverviewDate(event.startsAt);
  const lastDay = dayCount > 1 ? formatOverviewDate(event.days[dayCount - 1]) : null;
  const scheduleHead = dayCount === 0 ? '未设日期' : lastDay ? `${firstDay} → ${lastDay}` : firstDay;
  const scheduleSub = dayCount > 0 ? `共 ${dayCount} 天` : undefined;
  const rc = event.recordCounts;
  const recordsHead = !rc ? '账目未读取' : !rc.hasRecords ? '空活动' : `任务 ${rc.tasks} · 购买 ${rc.purchases} · 结算 ${rc.settlements}`;

  return (
    <div className="activity-modal-overview">
      <div className="activity-modal-kpi-grid">
        <div className="activity-modal-kpi" data-tone="info">
          <span className="activity-modal-kpi-label">活动状态</span>
          <strong>{activityStatusLabel(effectiveStatus)}</strong>
          {divergent && <small>存储：{activityStatusLabel(storedStatus)}</small>}
        </div>
        <div className="activity-modal-kpi" data-tone="ok">
          <span className="activity-modal-kpi-label">举办日程</span>
          <strong className="ui-num">{scheduleHead}</strong>
          {scheduleSub && <small>{scheduleSub}</small>}
        </div>
        <div className="activity-modal-kpi" data-tone="accent">
          <span className="activity-modal-kpi-label">优先级分档</span>
          <strong>{priorityShort}</strong>
          <small>{EVENT_PRIORITY_MODE_LABELS[priorityMode]}</small>
        </div>
        <div className="activity-modal-kpi" data-tone="warn">
          <span className="activity-modal-kpi-label">账目与任务</span>
          <strong>{recordsHead}</strong>
        </div>
      </div>

      <div className="activity-modal-overview-row">
        <h4><CalendarClock size={14} aria-hidden="true" />自动流转时间</h4>
        <div className="activity-lifecycle-row">
          <strong>开始</strong>
          <span className="ui-num">{formatTokyoDateTime(event.effectiveStartsAt ?? null)}</span>
        </div>
        <div className="activity-lifecycle-row">
          <strong>结束</strong>
          <span className="ui-num">{formatTokyoDateTime(event.effectiveEndsAt ?? null)}</span>
        </div>
        <p className="activity-lifecycle-note">「结算中」「已归档」为手动保护状态，不受时间规则自动覆写。</p>
      </div>

      {onOpenEvent && (
        <button type="button" className="activity-modal-overview-link" onClick={() => onOpenEvent(event.id)}>
          <span>前往客户分享完整页</span>
          <ExternalLink size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function ActivityManagementModal({
  open, onOpenChange, client, userId, teamId, event, disabled = false,
  onUpdated, onDeleted, onOpenEvent, onBusyChange,
}: ActivityManagementModalProps) {
  const [tab, setTab] = useState<ActivityModalTab>('overview');
  useEffect(() => { setTab('overview'); }, [event?.id, open]);

  const notifyBusy = (busy: boolean) => { onBusyChange?.(busy); };
  const canManage = event?.canManage ?? false;
  const canManageLifecycle = event ? (event.canManageLifecycle ?? event.canManage) : false;

  const subsectionEvent = event ? {
    id: event.id,
    name: event.name,
    status: event.status,
    ...(event.storedStatus !== undefined ? { storedStatus: event.storedStatus } : {}),
    startsAt: event.startsAt,
    ...(event.effectiveStartsAt !== undefined ? { effectiveStartsAt: event.effectiveStartsAt } : {}),
    ...(event.effectiveEndsAt !== undefined ? { effectiveEndsAt: event.effectiveEndsAt } : {}),
    ...(event.priorityMode !== undefined ? { priorityMode: event.priorityMode } : {}),
    canManage: event.canManage,
    ...(event.canManageLifecycle !== undefined ? { canManageLifecycle: event.canManageLifecycle } : {}),
    ...(event.recordCounts !== undefined ? { recordCounts: event.recordCounts } : {}),
  } as ActivitySettingsPanelProps['event'] : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" scene="crisp" scrollable showClose>
        {!event || !subsectionEvent ? (
          <>
            <DialogCompactHeader>
              <DialogTitle>活动设置</DialogTitle>
            </DialogCompactHeader>
            <DialogScrollBody>
              <p className="activity-panel-help">请先选择一场活动。</p>
            </DialogScrollBody>
          </>
        ) : (
          <>
            <DialogCompactHeader>
              <div className="activity-modal-header">
                <div className="activity-modal-icon" aria-hidden="true"><CalendarDays size={18} /></div>
                <div className="activity-modal-head-text">
                  <div className="activity-modal-head-top">
                    <span className="activity-pill" data-tone={activityStatusTone(event.status)}>{activityStatusLabel(event.status)}</span>
                    <span className="activity-modal-head-meta">
                      {event.days?.length ? `${event.days.length} 天` : '日期待定'}
                      {event.priorityMode && ` · ${EVENT_PRIORITY_MODE_LABELS[event.priorityMode]}`}
                    </span>
                  </div>
                  <DialogTitle className="activity-modal-head-title">{event.name}</DialogTitle>
                  <DialogDescription className="activity-modal-head-desc">
                    {formatRecordCountsSummary(event.recordCounts)}
                  </DialogDescription>
                </div>
              </div>
            </DialogCompactHeader>

            <Tabs
              value={tab}
              onValueChange={next => setTab(next as ActivityModalTab)}
              className="flex min-h-0 flex-1 flex-col"
            >
              <DialogTabsBar>
                <TabsList variant="underline" className="border-b-0" aria-label="活动管理分页">
                  <TabsTrigger value="overview">概览</TabsTrigger>
                  <TabsTrigger value="basics">基本信息</TabsTrigger>
                  {canManage && <TabsTrigger value="schedule">举办日程</TabsTrigger>}
                  {canManage && <TabsTrigger value="sharing">分享规则</TabsTrigger>}
                  {canManageLifecycle && <TabsTrigger value="danger">归档与删除</TabsTrigger>}
                </TabsList>
              </DialogTabsBar>
              <DialogScrollBody className="activity-modal-scroll">
                <TabsContent value="overview" className="mt-0">
                  <OverviewTab event={event} {...(onOpenEvent ? { onOpenEvent } : {})} />
                </TabsContent>
                <TabsContent value="basics" className="mt-0">
                  <BasicAndStatusSection client={client} userId={userId} teamId={teamId}
                    event={subsectionEvent} disabled={disabled} onUpdated={onUpdated} onBusy={notifyBusy} />
                </TabsContent>
                {canManage && (
                  <TabsContent value="schedule" className="mt-0">
                    <ScheduleEditorSection client={client} userId={userId} teamId={teamId}
                      event={subsectionEvent} disabled={disabled} onUpdated={onUpdated} onBusy={notifyBusy} />
                  </TabsContent>
                )}
                {canManage && (
                  <TabsContent value="sharing" className="mt-0">
                    <PortalDefaultsSection client={client} userId={userId} teamId={teamId}
                      event={subsectionEvent} disabled={disabled} onBusy={notifyBusy}
                      {...(onOpenEvent ? { onOpenPortalLinks: () => onOpenEvent(event.id) } : {})} />
                  </TabsContent>
                )}
                {canManageLifecycle && (
                  <TabsContent value="danger" className="mt-0">
                    <DangerSection client={client} userId={userId} teamId={teamId}
                      event={subsectionEvent} disabled={disabled}
                      onUpdated={onUpdated} onDeleted={onDeleted} onBusy={notifyBusy} />
                  </TabsContent>
                )}
              </DialogScrollBody>
            </Tabs>

            <DialogStickyFooter>
              {onOpenEvent && (
                <Button variant="secondary" size="sm" scene="crisp" onClick={() => onOpenEvent(event.id)}>
                  <ArrowRight size={13} aria-hidden="true" />进入活动
                </Button>
              )}
              <Button variant="ghost" size="sm" scene="crisp" onClick={() => onOpenChange(false)}>关闭</Button>
            </DialogStickyFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------- ActivityDeleteDialog ----------

export function ActivityDeleteDialog({
  open, onOpenChange, client, userId, teamId, target, onDeleted, onArchived, onBusyChange,
}: ActivityDeleteDialogProps) {
  const [confirmInput, setConfirmInput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputId = useId();

  useEffect(() => {
    setConfirmInput('');
    setError('');
  }, [open, target?.id]);

  if (!target) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent size="sm" scene="crisp">
          <DialogHeader>
            <DialogTitle>删除活动</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <p className="activity-panel-help">请先选择一场活动。</p>
          </DialogBody>
        </DialogContent>
      </Dialog>
    );
  }

  const isProtected = !target.recordCounts || target.recordCounts.hasRecords;

  async function doDelete(force: boolean) {
    if (!target) return;
    setBusy(true); setError(''); onBusyChange?.(true);
    try {
      await deleteTeamEvent(client, userId, teamId, target.id, force ? confirmInput.trim() : undefined);
      onDeleted(target.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除失败，请重试。');
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  async function doArchive() {
    if (!target) return;
    setBusy(true); setError(''); onBusyChange?.(true);
    try {
      await batchArchiveTeamEvents(client, userId, teamId, [target.id]);
      onArchived?.(target.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '归档失败，请重试。');
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
      <DialogContent size="md" scene="crisp">
        <DialogHeader>
          <DialogTitle>{isProtected ? '确认删除活动' : '确认删除空活动'}</DialogTitle>
          <DialogDescription>{target.name}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {isProtected ? (
            <>
              <div className="activity-delete-callout" role="alert">
                <strong><AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />
                  {target.recordCounts ? '此活动包含历史账目' : '尚未获取账目统计，按受保护活动处理'}
                </strong>
                <span>{formatRecordCountsSummary(target.recordCounts)}</span>
                <span>为避免误删历史账目，强烈建议改为「归档」保留只读历史。</span>
              </div>
              <p className="activity-panel-help" style={{ marginTop: 10 }}>
                如仍需彻底删除，请输入完整活动名称
                「<strong>{target.name}</strong>」以解锁强制彻底删除。
              </p>
              <div className="activity-panel-field" style={{ marginTop: 8 }}>
                <label htmlFor={inputId}>二次确认</label>
                <input id={inputId} type="text" className="activity-delete-input" autoComplete="off"
                  value={confirmInput} disabled={busy}
                  placeholder={target.name}
                  onChange={ev => setConfirmInput(ev.currentTarget.value)} />
              </div>
            </>
          ) : (
            <p className="activity-panel-help">
              该活动目前无任务、现场购买收据与结算记录，可直接彻底删除。
            </p>
          )}
          {error && <p className="activity-panel-alert" role="alert" style={{ marginTop: 10 }}>{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
          {isProtected ? (
            <>
              {onArchived && (
                <Button variant="secondary" size="sm" scene="crisp" disabled={busy} loading={busy}
                  onClick={() => void doArchive()}>
                  <Archive size={13} aria-hidden="true" />改为归档（推荐）
                </Button>
              )}
              <Button variant="danger" size="sm" scene="crisp"
                disabled={busy || confirmInput.trim() !== target.name}
                loading={busy}
                onClick={() => void doDelete(true)}>
                <Trash2 size={13} aria-hidden="true" />强制彻底删除
              </Button>
            </>
          ) : (
            <Button variant="danger" size="sm" scene="crisp" disabled={busy} loading={busy}
              onClick={() => void doDelete(false)}>
              <Trash2 size={13} aria-hidden="true" />确认删除
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- ActivityBatchActionDialog ----------

export function ActivityBatchActionDialog({
  open, mode, onOpenChange, client, userId, teamId, targets, onCompleted, onBusyChange,
}: ActivityBatchActionDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { setError(''); }, [open, mode, targets]);

  const classification = useMemo(() => classifyBatchDeletion(targets), [targets]);
  const totalCount = targets.length;
  const displayList = targets.slice(0, 10);

  async function archiveAll(ids: readonly string[]) {
    if (!ids.length) return;
    setBusy(true); setError(''); onBusyChange?.(true);
    try {
      const result = await batchArchiveTeamEvents(client, userId, teamId, ids);
      onCompleted({ action: 'archive', ids: result.archivedIds, message: `已归档 ${result.archivedCount} 场活动。` });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '批量归档未完成，请重试。');
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  async function deleteAll(ids: readonly string[]) {
    if (!ids.length) return;
    setBusy(true); setError(''); onBusyChange?.(true);
    try {
      const result = await batchDeleteTeamEvents(client, userId, teamId, ids);
      onCompleted({ action: 'delete', ids: result.deletedIds, message: `已删除 ${result.deletedCount} 场活动。` });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '批量删除未完成，请重试。');
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
      <DialogContent size="lg" scene="crisp">
        <DialogHeader>
          <DialogTitle>{mode === 'archive' ? '批量归档活动' : '批量删除活动'}</DialogTitle>
          <DialogDescription>
            {mode === 'archive'
              ? '归档后状态固定为「已归档」，不会被活动时间规则自动覆写，所有任务与账目历史完整保留。'
              : '批量删除会优先拦截含有任务或账目的活动。'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {mode === 'archive' ? (
            <>
              <p className="activity-panel-help">已选 {totalCount} 场活动：</p>
              <ul className="activity-dialog-list">
                {displayList.map(entry => (
                  <li key={entry.id}>
                    <span>{entry.name}</span>
                    <small>{activityStatusLabel(entry.status)}</small>
                  </li>
                ))}
              </ul>
              {totalCount > displayList.length && (
                <p className="activity-panel-help">等共 {totalCount} 场。</p>
              )}
            </>
          ) : (
            <>
              {classification.protected.length > 0 && (
                <div className="activity-delete-callout" role="alert">
                  <strong><AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />
                    已自动拦截 {classification.protected.length} 场含任务、购买收据或结算记录的活动
                  </strong>
                  <ul className="activity-dialog-list" style={{ maxHeight: 180 }}>
                    {classification.protected.slice(0, 10).map(entry => (
                      <li key={entry.id}>
                        <span>{entry.name}</span>
                        <small>{formatRecordCountsSummary(entry.recordCounts)}</small>
                      </li>
                    ))}
                  </ul>
                  <span>受保护活动不可批量删除，建议改用归档；若确需彻底清除，请退出批量模式并在单项删除中输入活动名称二次确认。</span>
                </div>
              )}
              {classification.empty.length > 0 && (
                <>
                  <p className="activity-panel-help" style={{ marginTop: 10 }}>
                    可直接批量删除 {classification.empty.length} 场空活动：
                  </p>
                  <ul className="activity-dialog-list">
                    {classification.empty.slice(0, 10).map(entry => (
                      <li key={entry.id}>
                        <span>{entry.name}</span>
                        <small>空活动</small>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
          {error && <p className="activity-panel-alert" role="alert" style={{ marginTop: 10 }}>{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
          {mode === 'archive' ? (
            <Button variant="primary" size="sm" scene="crisp" disabled={busy || totalCount === 0} loading={busy}
              onClick={() => void archiveAll(targets.map(t => t.id))}>
              <Archive size={13} aria-hidden="true" />确认批量归档（{totalCount} 场）
            </Button>
          ) : (
            <>
              {classification.protected.length > 0 && (
                <Button variant="secondary" size="sm" scene="crisp" disabled={busy}
                  onClick={() => void archiveAll(classification.protected.map(e => e.id))}>
                  <Archive size={13} aria-hidden="true" />
                  {classification.empty.length === 0
                    ? `全部改为批量归档（${classification.protected.length} 场）`
                    : `将受保护活动改为批量归档（${classification.protected.length} 场）`}
                </Button>
              )}
              {classification.empty.length > 0 && classification.protected.length > 0 && (
                <Button variant="danger" size="sm" scene="crisp" disabled={busy} loading={busy}
                  onClick={() => void deleteAll(classification.empty.map(e => e.id))}>
                  <Trash2 size={13} aria-hidden="true" />仅删除 {classification.empty.length} 场空活动
                </Button>
              )}
              {classification.protected.length === 0 && classification.empty.length > 0 && (
                <Button variant="danger" size="sm" scene="crisp" disabled={busy} loading={busy}
                  onClick={() => void deleteAll(classification.empty.map(e => e.id))}>
                  <Trash2 size={13} aria-hidden="true" />确认批量删除（{classification.empty.length} 场空活动）
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
