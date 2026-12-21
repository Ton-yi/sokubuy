import { readEventPreferences, type EventPreferences } from '../lib/event-preferences.ts';
import { saveEventPreference } from '../lib/event-preference-write.ts';
import { EventPreferenceSwitches } from './EventPreferenceSwitches.tsx';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, Archive, ArrowRight, CalendarClock, CalendarDays, ExternalLink, Globe, ImageIcon, Plus, Save, Settings2, Share2, Shield, Trash2 } from 'lucide-react';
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
  allowedPrioritiesForEventMode,
  resolvePriorityDisplayTier,
  type DemandPriority,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
} from '../domain/priority.ts';
// Import from the focused sub-modules (not the `customer-portal.ts` barrel) so this panel's chunk
// never statically pulls in the anonymous portal, media and chat runtime.
import { loadCustomerPortalLinks } from '../lib/customer-portal/manager-links.ts';
import { cloneCustomerPortalFieldPolicy } from '../lib/customer-portal/field-policy.ts';
import { updateCustomerPortalEventSettings } from '../lib/customer-portal-event-settings.ts';
import type {
  CustomerPortalChatPermissionGrant,
  CustomerPortalFieldMode,
  CustomerPortalFieldPolicy,
  CustomerPortalNoticeConfig,
} from '../lib/customer-portal/types.ts';
import type { CustomerPortalIntakeDefaults } from '../lib/customer-portal-intake-model.ts';
import {
  expiryDaysToState,
  summarizePortalPriority,
  tryResolveExpiryDays,
  type ExpiryDaysChoice,
} from '../lib/customer-portal-settings.ts';
import { loadEventDays, saveEventSchedule, type EventDays } from '../lib/map-management.ts';
import {
  blankDayHours,
  draftDayHours,
  isDayHours,
  maxEventDays,
  resolveEventHours,
  type DayHours,
} from '../lib/event-calendar.ts';
import { operationId } from '../lib/id.ts';
import type { TeamActivityEntry } from '../lib/workspace-directory.ts';
import { dualAspectBannerCropsEqual, type DualAspectBannerCrop } from '../lib/dual-aspect-crop.ts';
import {
  setEventBanner,
  setEventBannerWithCrop,
  uploadAndSaveDualAspectEventBanner,
  uploadAndSaveEventBanner,
} from '../lib/event-banner.ts';
import { normalizeEventOfficialUrl, setEventOfficialUrl } from '../lib/event-official-url.ts';
import { EventBannerArt, EventBannerEditor } from './EventBannerCropDialog.tsx';
import EventSlugField from './EventSlugField.tsx';
import { EventPriorityStyleSelector } from './PriorityStyleManager.tsx';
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
  event: Partial<EventPreferences> & {
    id: string;
    name: string;
    slug?: string | null;
    teamSlug?: string | null;
    status: string;
    storedStatus?: ActivityStatus;
    startsAt: string | null;
    effectiveStartsAt?: string | null;
    effectiveEndsAt?: string | null;
    priorityMode?: EventPriorityMode;
    priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
    canManage: boolean;
    canManageLifecycle?: boolean;
    recordCounts?: ActivityRecordCounts;
    bannerPath?: string | null;
    bannerCrop?: DualAspectBannerCrop | null;
    officialUrl?: string | null;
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
  teamSlug?: string | null | undefined;
  event: TeamActivityEntry | null;
  /** Signed URL of the event banner, when one is stored and already signed. */
  bannerUrl?: string | null | undefined;
  disabled?: boolean;
  onUpdated: () => void;
  /** Banner upload/removal refreshes the directory without closing the dialog. Defaults to `onUpdated`. */
  onBannerChanged?: () => void;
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

// ---------- Shared building blocks ----------

export interface ActivitySwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean | undefined;
  id?: string | undefined;
  'aria-label'?: string | undefined;
  'aria-describedby'?: string | undefined;
  'aria-controls'?: string | undefined;
}

/** 38×22 pill switch (native checkbox with role="switch"), same visual language as the customer portal page. */
export function ActivitySwitch({
  checked, onCheckedChange, disabled, id,
  'aria-label': ariaLabel, 'aria-describedby': ariaDescribedBy, 'aria-controls': ariaControls,
}: ActivitySwitchProps) {
  return (
    <span className="activity-switch">
      <input type="checkbox" role="switch" id={id} checked={checked} disabled={disabled}
        aria-checked={checked}
        aria-label={ariaLabel} aria-describedby={ariaDescribedBy} aria-controls={ariaControls}
        onChange={ev => onCheckedChange(ev.currentTarget.checked)} />
      <span className="activity-switch-track" aria-hidden="true" />
    </span>
  );
}

export interface ActivitySwitchRowProps {
  title: ReactNode;
  description?: ReactNode | undefined;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean | undefined;
}

/** Full-width row: title (+ one-line helper) on the left, pill switch on the right. The whole row is clickable. */
export function ActivitySwitchRow({ title, description, checked, onCheckedChange, disabled }: ActivitySwitchRowProps) {
  const descriptionId = useId();
  return (
    <label className="activity-switch-row" data-checked={checked || undefined}>
      <span className="activity-row-text">
        <strong>{title}</strong>
        {description && <small id={descriptionId}>{description}</small>}
      </span>
      <ActivitySwitch checked={checked} onCheckedChange={onCheckedChange} disabled={disabled}
        aria-describedby={description ? descriptionId : undefined} />
    </label>
  );
}

function LifecycleBar({ startLabel, endLabel, startsAt, endsAt, startCaption, endCaption, note, title }: {
  startLabel: string;
  endLabel: string;
  startsAt: string | null | undefined;
  endsAt: string | null | undefined;
  startCaption?: string | undefined;
  endCaption?: string | undefined;
  note?: ReactNode | undefined;
  title?: ReactNode | undefined;
}) {
  return (
    <div className="activity-lifecycle-bar">
      {title && <h4 className="activity-lifecycle-bar-title">{title}</h4>}
      <div className="activity-lifecycle-cells">
        <div className="activity-lifecycle-cell">
          <span>{startLabel}</span>
          <strong className="ui-num">{formatTokyoDateTime(startsAt ?? null)}</strong>
          {startCaption && <small>{startCaption}</small>}
        </div>
        <div className="activity-lifecycle-cell">
          <span>{endLabel}</span>
          <strong className="ui-num">{formatTokyoDateTime(endsAt ?? null)}</strong>
          {endCaption && <small>{endCaption}</small>}
        </div>
      </div>
      {note && <p className="activity-lifecycle-note">{note}</p>}
    </div>
  );
}

function nextIsoDate(value: string | undefined): string {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value) : null;
  if (!match) return '';
  const next = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1));
  return Number.isNaN(next.getTime()) ? '' : next.toISOString().slice(0, 10);
}

// ---------- Banner (16:9 display image) ----------

type BannerOverride =
  | { kind: 'uploaded'; path: string; url: string; crop: DualAspectBannerCrop | null }
  | { kind: 'recropped'; path: string; crop: DualAspectBannerCrop }
  | { kind: 'removed'; previousPath: string | null };

function BannerSection({ client, userId, teamId, event, bannerUrl, disabled, onChanged, onBusy }: {
  client: SupabaseClient; userId: string; teamId: string;
  event: ActivitySettingsPanelProps['event'];
  bannerUrl: string | null | undefined;
  disabled: boolean;
  onChanged: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [working, setWorking] = useState<'upload' | 'recrop' | 'remove' | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [override, setOverride] = useState<BannerOverride | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const storedPath = event.bannerPath ?? null;
  const storedCrop = event.bannerCrop ?? null;

  useEffect(() => () => { controllerRef.current?.abort(); }, []);
  useEffect(() => {
    setError(''); setNotice(''); setOverride(null);
  }, [event.id]);
  // The fresh local preview is released once the directory delivers the signed URL for it.
  useEffect(() => () => {
    if (override?.kind === 'uploaded') URL.revokeObjectURL(override.url);
  }, [override]);
  useEffect(() => {
    if (override?.kind === 'uploaded' && storedPath === override.path && bannerUrl) setOverride(null);
    if (override?.kind === 'recropped' && storedPath === override.path && dualAspectBannerCropsEqual(storedCrop, override.crop)) {
      setOverride(null);
    }
    if (override?.kind === 'removed' && storedPath !== override.previousPath) setOverride(null);
  }, [override, storedPath, storedCrop, bannerUrl]);

  const removedLocally = override?.kind === 'removed';
  const uploaded = override?.kind === 'uploaded' ? override : null;
  const displayUrl = removedLocally ? null : uploaded ? uploaded.url : bannerUrl;
  const currentPath = removedLocally ? null : uploaded ? uploaded.path : storedPath;
  const displayCrop = removedLocally
    ? null
    : uploaded
      ? uploaded.crop
      : override?.kind === 'recropped'
        ? override.crop
        : storedCrop;
  const hasBanner = removedLocally ? false : Boolean(uploaded || storedPath);

  async function run(kind: 'upload' | 'recrop' | 'remove', action: (signal: AbortSignal) => Promise<void>) {
    if (working || disabled) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setWorking(kind); setError(''); setNotice(''); onBusy(true);
    try {
      await action(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(
          cause instanceof Error
            ? cause.message
            : kind === 'upload'
              ? '横幅上传未完成，请重试。'
              : kind === 'recrop'
                ? '横幅裁切保存未完成，请重试。'
                : '横幅移除未完成，请重试。',
        );
      }
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      setWorking(null); onBusy(false);
    }
  }

  const upload = (file: File) => run('upload', async signal => {
    const result = await uploadAndSaveEventBanner(client, userId, teamId, event.id, file, signal);
    if (signal.aborted) return;
    setOverride({ kind: 'uploaded', path: result.bannerPath, url: URL.createObjectURL(file), crop: null });
    setNotice('活动横幅已更新，团队活动目录会同步显示。');
    onChanged();
  });

  const uploadDual = (file: File, crop: DualAspectBannerCrop) => run('upload', async signal => {
    const result = await uploadAndSaveDualAspectEventBanner(client, userId, teamId, event.id, file, crop, signal);
    if (signal.aborted) return;
    setOverride({ kind: 'uploaded', path: result.bannerPath, url: URL.createObjectURL(file), crop: result.bannerCrop });
    setNotice('活动双比例横幅已更新，桌面 16:9 与手机 9:16 均已同步。');
    onChanged();
  });

  const recrop = (crop: DualAspectBannerCrop) => run('recrop', async signal => {
    if (!currentPath) return;
    const result = await setEventBannerWithCrop(client, userId, teamId, event.id, currentPath, crop, signal, { recropOnly: true });
    if (signal.aborted) return;
    if (result.bannerCrop) {
      setOverride(prev => (
        prev?.kind === 'uploaded' && prev.path === currentPath
          ? { ...prev, crop: result.bannerCrop }
          : { kind: 'recropped', path: currentPath, crop: result.bannerCrop! }
      ));
    }
    setNotice('双比例裁切已保存（无需重新上传图片）。');
    onChanged();
  });

  const remove = () => run('remove', async signal => {
    await setEventBanner(client, userId, teamId, event.id, null, signal);
    if (signal.aborted) return;
    setOverride({ kind: 'removed', previousPath: storedPath });
    setNotice('已移除活动横幅，卡片将显示默认色块。');
    onChanged();
  });

  return (
    <section className="activity-panel-section activity-banner-section" aria-labelledby={`${event.id}-banner`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-banner`}><ImageIcon size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />活动展示横幅（16:9 ＋ 9:16）</h3>
        <small>同一原图驱动桌面 16:9 卡片与手机 9:16 列表缩略图</small>
      </div>
      <EventBannerEditor eventId={event.id} eventName={event.name} url={displayUrl} bannerPath={currentPath} crop={displayCrop} hasBanner={hasBanner}
        disabled={disabled} working={working}
        onCropped={file => void upload(file)}
        onDualCropped={({ file, crop }) => void uploadDual(file, crop)}
        onRecrop={currentPath ? nextCrop => void recrop(nextCrop) : undefined}
        onRemove={() => void remove()} />
      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      {notice && !error && <p className="activity-panel-help" role="status">{notice}</p>}
      <p className="activity-panel-help">支持 JPG、PNG、WebP；上传后可随时点击「调整裁切」分别微调 16:9 与 9:16 构图。</p>
    </section>
  );
}

// ---------- ActivitySettingsPanel ----------

function BasicAndStatusSection({ client, userId, teamId, event, disabled, onUpdated, onPartialUpdated, onBusy }: {
  client: SupabaseClient; userId: string; teamId: string;
  event: ActivitySettingsPanelProps['event'];
  disabled: boolean;
  onUpdated: () => void;
  /** Refreshes backing data without closing the modal when core settings saved but officialUrl failed. */
  onPartialUpdated?: (() => void) | undefined;
  onBusy: (busy: boolean) => void;
}) {
  const initialStatus: ActivityStatus = isActivityStatus(event.status) ? event.status : (event.storedStatus ?? 'draft');
  const initialPriorityMode: EventPriorityMode = event.priorityMode ?? 'three_tier';
  const initialOfficialUrl = event.officialUrl ?? '';
  const [baseline, setBaseline] = useState({
    name: event.name,
    status: initialStatus,
    priorityMode: initialPriorityMode,
    officialUrl: initialOfficialUrl,
  });
  const [name, setName] = useState(event.name);
  const [officialUrl, setOfficialUrl] = useState(initialOfficialUrl);
  const [status, setStatus] = useState<ActivityStatus>(initialStatus);
  const [priorityMode, setPriorityMode] = useState<EventPriorityMode>(initialPriorityMode);
  const preserveUrlDraftRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lastEventIdRef = useRef(event.id);

  useEffect(() => {
    const eventChanged = lastEventIdRef.current !== event.id;
    lastEventIdRef.current = event.id;
    setBaseline({
      name: event.name,
      status: initialStatus,
      priorityMode: initialPriorityMode,
      officialUrl: initialOfficialUrl,
    });
    setName(event.name);
    setStatus(initialStatus);
    setPriorityMode(initialPriorityMode);
    if (eventChanged || !preserveUrlDraftRef.current) {
      setOfficialUrl(initialOfficialUrl);
      preserveUrlDraftRef.current = false;
      setError('');
      setNotice('');
    }
  }, [event.id, event.name, initialOfficialUrl, initialStatus, initialPriorityMode]);

  const [preferences, setPreferences] = useState(() => readEventPreferences(event));
  useEffect(() => {
    setPreferences(readEventPreferences(event));
  }, [event.id, event.assignmentEnabled, event.aiBoothNoteEnabled, event.dualDeferralEnabled, event.requireTaskProducts, event.mapBoothHyphenated]);

  async function togglePreference(key: keyof EventPreferences) {
    if (disabled || saving || !event.canManage) return;
    const next = !preferences[key];
    setSaving(true); setError(''); setNotice(''); onBusy(true);
    try {
      setPreferences(await saveEventPreference(client, userId, teamId, event.id, key, next));
      setNotice('活动首选项已保存。');
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '活动首选项未能保存。');
    } finally {
      setSaving(false); onBusy(false);
    }
  }

  const canManageLifecycle = event.canManageLifecycle ?? event.canManage;
  const trimmedName = name.trim();
  const trimmedOfficialUrl = officialUrl.trim();
  const normalizedOfficialUrl = trimmedOfficialUrl ? normalizeEventOfficialUrl(trimmedOfficialUrl) : null;
  const officialUrlInvalid = Boolean(trimmedOfficialUrl) && !normalizedOfficialUrl;
  const nameChanged = trimmedName !== baseline.name.trim();
  const officialUrlChanged = (normalizedOfficialUrl ?? '') !== baseline.officialUrl.trim();
  const statusChanged = status !== baseline.status;
  const priorityChanged = priorityMode !== baseline.priorityMode;
  const coreChanged = nameChanged || statusChanged || priorityChanged;
  const hasChanges = coreChanged || officialUrlChanged;
  const canSave = canManageLifecycle && !disabled && !saving && hasChanges && Boolean(trimmedName) && !officialUrlInvalid;
  const effectiveStatus = isActivityStatus(event.status) ? event.status : status;
  const storedStatus = event.storedStatus ?? effectiveStatus;
  const divergent = storedStatus !== effectiveStatus;
  const controlsDisabled = disabled || saving || !canManageLifecycle;

  async function save() {
    if (!canSave) return;
    setSaving(true); setError(''); setNotice(''); onBusy(true);
    let savedCore = false;
    try {
      if (coreChanged) {
        await updateEventManagement(client, userId, {
          teamId, eventId: event.id,
          ...(nameChanged ? { name: trimmedName } : {}),
          ...(statusChanged ? { status } : {}),
          ...(priorityChanged ? { priorityMode } : {}),
        });
        savedCore = true;
        setBaseline(prev => ({ ...prev, name: trimmedName, status, priorityMode }));
      }
      if (officialUrlChanged) {
        await setEventOfficialUrl(client, userId, teamId, event.id, normalizedOfficialUrl);
        setBaseline(prev => ({ ...prev, officialUrl: normalizedOfficialUrl ?? '' }));
      }
      preserveUrlDraftRef.current = false;
      setNotice('活动基本与状态设置已保存。');
      onUpdated();
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : '暂时无法保存，请重试。';
      if (savedCore) {
        preserveUrlDraftRef.current = true;
        setError(`基本与状态已保存，但官方网址保存失败：${detail}。可直接修改或再次点击保存重试。`);
        onPartialUpdated?.();
      } else {
        setError(detail);
      }
    } finally {
      setSaving(false); onBusy(false);
    }
  }

  return (
    <section className="activity-panel-section activity-basics" aria-labelledby={`${event.id}-basic`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-basic`}><Settings2 size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />基本信息与六态生命周期流转</h3>
        <span className="activity-pill" data-tone={activityStatusTone(effectiveStatus)}>当前：{activityStatusLabel(effectiveStatus)}</span>
      </div>

      <div className="activity-basics-top">
        <div className="activity-panel-field">
          <label htmlFor={`${event.id}-name`}>活动名称</label>
          <input id={`${event.id}-name`} type="text" maxLength={200} required
            value={name} disabled={controlsDisabled}
            onChange={ev => setName(ev.currentTarget.value)} />
        </div>
        <div className="activity-panel-field">
          <label htmlFor={`${event.id}-official-url`}>
            活动官方网址（选填）
            {normalizedOfficialUrl && (
              <a href={normalizedOfficialUrl} target="_blank" rel="noopener noreferrer"
                style={{ marginLeft: 8, fontWeight: 500, fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <ExternalLink size={12} aria-hidden="true" />打开确认
              </a>
            )}
          </label>
          <input id={`${event.id}-official-url`} type="url" maxLength={1000}
            placeholder="https://example.com/"
            value={officialUrl} disabled={controlsDisabled}
            aria-invalid={officialUrlInvalid || undefined}
            onChange={ev => setOfficialUrl(ev.currentTarget.value)} />
          {officialUrlInvalid ? (
            <p className="activity-panel-alert" role="alert">请填写以 http:// 或 https:// 开头的有效网址（不含空格与账号密码）。</p>
          ) : (
            <p className="activity-panel-help">配置后，活动卡片角标可一键直达展会官网或主页面。</p>
          )}
        </div>
        <div className="activity-panel-field">
          <span className="activity-panel-label" id={`${event.id}-priority-label`}>优先级分档模式</span>
          <SegmentedControl<EventPriorityMode> scene="crisp" size="sm" value={priorityMode}
            aria-labelledby={`${event.id}-priority-label`}
            onValueChange={setPriorityMode} disabled={controlsDisabled}>
            <SegmentedControlItem value="five_tier">5 档</SegmentedControlItem>
            <SegmentedControlItem value="three_tier">3 档</SegmentedControlItem>
            <SegmentedControlItem value="off">关闭优先级</SegmentedControlItem>
          </SegmentedControl>
          <p className="activity-panel-help">{EVENT_PRIORITY_MODE_DESCRIPTIONS[priorityMode]}</p>
        </div>
      </div>

      {hasChanges && (
        <p className="activity-panel-help" role="status">
          上方基本与状态设置存在未保存修改，请先点击「保存基本与状态设置」后再调整短路径或优先级显示样式。
        </p>
      )}

      <EventSlugField
        client={client}
        userId={userId}
        teamId={teamId}
        eventId={event.id}
        slug={event.slug}
        teamSlug={event.teamSlug}
        disabled={controlsDisabled || hasChanges}
        onSaved={() => (onPartialUpdated ?? onUpdated)()}
        onBusyChange={onBusy}
      />

      {event.canManage && (
        <EventPriorityStyleSelector
          client={client}
          userId={userId}
          teamId={teamId}
          eventId={event.id}
          priorityMode={baseline.priorityMode}
          value={event.priorityDisplayStyle}
          disabled={disabled || saving || hasChanges}
          onUpdated={() => (onPartialUpdated ?? onUpdated)()}
        />
      )}

      <EventPreferenceSwitches preferences={preferences} disabled={disabled || saving || !event.canManage}
        onToggle={key => void togglePreference(key)} />

      <div className="activity-basics-status">
        <span className="activity-panel-label" id={`${event.id}-status-label`}>六态状态</span>
        <ul className="activity-status-grid" aria-labelledby={`${event.id}-status-label`}>
          {ACTIVITY_STATUSES.map(key => (
            <li key={key}>
              <button type="button" aria-pressed={status === key}
                title={ACTIVITY_STATUS_DESCRIPTIONS[key]}
                disabled={controlsDisabled}
                onClick={() => setStatus(key)}>
                <strong>{ACTIVITY_STATUS_LABELS[key]}</strong>
                <small>{ACTIVITY_STATUS_DESCRIPTIONS[key]}</small>
              </button>
            </li>
          ))}
        </ul>
        {divergent && (
          <p className="activity-panel-help">
            存储状态为「{activityStatusLabel(storedStatus)}」，由时间规则推导为「{activityStatusLabel(effectiveStatus)}」。
          </p>
        )}
        {isManualProtectedStatus(status) && (
          <p className="activity-panel-help">
            已选择手动保护状态「{ACTIVITY_STATUS_LABELS[status]}」，之后不会被时间规则自动覆写。
          </p>
        )}
        {(event.effectiveStartsAt || event.effectiveEndsAt) && (
          <LifecycleBar
            startLabel="开始" endLabel="结束"
            startsAt={event.effectiveStartsAt} endsAt={event.effectiveEndsAt}
            startCaption="→ 自动进入进行中" endCaption="→ 自动进入已结束"
            note="「结算中」「已归档」为手动保护状态，不受时间规则覆写；「活动已结束」仍可在对照结算页正常记账与对账结算。" />
        )}
      </div>

      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      {notice && <p className="activity-panel-help" role="status">{notice}</p>}

      <div className="activity-action-bar">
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
  const [timesEnabled, setTimesEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  // Hours the user had before switching times OFF, so flipping back ON in the same session restores them.
  const stashedHours = useRef<(DayHours | undefined)[] | null>(null);
  const scope = `${userId}:${teamId}:${event.id}`;
  const timesNoteId = useId();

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
        setTimesEnabled(result.schedules?.some(schedule => Boolean(schedule.openTime) || Boolean(schedule.closeTime)) ?? false);
        stashedHours.current = null;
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

  const editDisabled = disabled || saving || loading || !calendar;

  /** Hours array index-aligned with `dates` (undefined entries keep inheriting day 1). */
  function alignedHours(): (DayHours | undefined)[] {
    return dates.map((_, index) => hours[index]);
  }

  function updateDate(index: number, value: string) {
    setDates(dates.map((day, dayIndex) => dayIndex === index ? value : day));
  }

  function updateDayHours(index: number, patch: Partial<DayHours>) {
    const next = alignedHours();
    next[index] = { ...draftDayHours(hours, index), ...patch };
    setHours(next);
  }

  function addDay() {
    if (dates.length >= maxEventDays) return;
    const nextHours = alignedHours();
    // With custom times on, a new day inherits day 1 (undefined entry); otherwise keep it explicitly blank.
    nextHours.push(timesEnabled ? undefined : { ...blankDayHours });
    setDates([...dates, nextIsoDate(dates[dates.length - 1])]);
    setHours(nextHours);
  }

  function removeDay(index: number) {
    if (dates.length <= 1) return;
    // Removing day 1 would change what inheriting days resolve to, so pin their current values first.
    const nextHours = dates.map((_, dayIndex) => {
      const own = hours[dayIndex];
      if (own || index !== 0) return own;
      return { ...draftDayHours(hours, dayIndex) };
    });
    nextHours.splice(index, 1);
    setDates(dates.filter((_, dayIndex) => dayIndex !== index));
    setHours(nextHours);
  }

  function toggleTimes(next: boolean) {
    if (next === timesEnabled) return;
    if (!next) {
      stashedHours.current = alignedHours();
      setHours(dates.map(() => ({ ...blankDayHours })));
    } else if (stashedHours.current) {
      const stash = stashedHours.current;
      setHours(dates.map((_, index) => stash[index]));
      stashedHours.current = null;
    }
    setTimesEnabled(next);
  }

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
    <section className="activity-panel-section activity-schedule" aria-labelledby={`${event.id}-schedule`}>
      <div className="activity-panel-section-heading activity-title-row">
        <div className="activity-title-row-main">
          <h3 id={`${event.id}-schedule`}><CalendarClock size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />举办日与起止时间</h3>
          {!loading && calendar && (
            <>
              <span className="activity-pill ui-num">共 {dates.length} 天</span>
              <span className="activity-pill ui-num">版本 v{calendar.revision}</span>
            </>
          )}
        </div>
        <div className="activity-title-row-actions">
          <label className="activity-switch-inline">
            <span>指定开闭场时间</span>
            <ActivitySwitch checked={timesEnabled} onCheckedChange={toggleTimes} disabled={editDisabled}
              aria-describedby={timesEnabled ? timesNoteId : undefined} />
          </label>
          <Button variant="ghost" size="sm" scene="crisp" disabled={saving || loading}
            onClick={() => setReload(value => value + 1)}>刷新</Button>
          <Button variant="secondary" size="sm" scene="crisp"
            disabled={editDisabled || dates.length >= maxEventDays}
            onClick={addDay}>
            <Plus size={13} aria-hidden="true" />添加一天
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="activity-panel-help" role="status">正在读取举办日程…</p>
      ) : error && !calendar ? (
        <p className="activity-panel-alert" role="alert">{error}</p>
      ) : (
        <>
          <div className="activity-schedule-list" data-times={timesEnabled ? 'on' : 'off'}>
            {timesEnabled && (
              <div className="activity-schedule-head" aria-hidden="true">
                <span>举办日</span>
                <span>日期（日本时间）</span>
                <span>开始时间</span>
                <span>结束时间</span>
                <span />
              </div>
            )}
            {dates.map((date, index) => {
              const dayHours = draftDayHours(hours, index);
              const overnight = isDayHours(dayHours) && dayHours.closeTime < dayHours.openTime;
              const dayLabel = `第 ${index + 1} 天`;
              return (
                <div className="activity-schedule-row" key={index} role="group" aria-label={dayLabel}>
                  <span className="activity-schedule-day ui-num">{dayLabel}</span>
                  <input type="date" className="activity-schedule-input activity-schedule-date ui-num" required
                    aria-label={`${dayLabel}日期`}
                    min={dates[index - 1] || undefined} value={date} disabled={editDisabled}
                    onInput={ev => updateDate(index, ev.currentTarget.value)}
                    onChange={ev => updateDate(index, ev.currentTarget.value)} />
                  {timesEnabled && (
                    <>
                      <div className="activity-schedule-cell activity-schedule-cell--open">
                        <span className="activity-schedule-cell-label" aria-hidden="true">开始</span>
                        <input type="time" className="activity-schedule-input ui-num"
                          aria-label={`${dayLabel}开始时间`}
                          value={dayHours.openTime} disabled={editDisabled}
                          onInput={ev => updateDayHours(index, { openTime: ev.currentTarget.value })}
                          onChange={ev => updateDayHours(index, { openTime: ev.currentTarget.value })} />
                      </div>
                      <div className="activity-schedule-cell activity-schedule-cell--close">
                        <span className="activity-schedule-cell-label" aria-hidden="true">结束</span>
                        <input type="time" className="activity-schedule-input ui-num"
                          aria-label={`${dayLabel}结束时间`}
                          value={dayHours.closeTime} disabled={editDisabled}
                          onInput={ev => updateDayHours(index, { closeTime: ev.currentTarget.value })}
                          onChange={ev => updateDayHours(index, { closeTime: ev.currentTarget.value })} />
                        {overnight && <span className="activity-schedule-overnight">次日结束</span>}
                      </div>
                    </>
                  )}
                  <button type="button" className="activity-icon-button"
                    aria-label={`移除${dayLabel}`} title={`移除${dayLabel}`}
                    disabled={editDisabled || dates.length <= 1}
                    onClick={() => removeDay(index)}>
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
          {timesEnabled && (
            <p className="activity-panel-help" id={timesNoteId}>时间可留空，后续日期默认沿用第 1 天的时间。</p>
          )}

          <LifecycleBar
            startLabel="开始时间 (JST)" endLabel="结束时间 (JST)"
            startsAt={bounds.startsAt} endsAt={bounds.endsAt}
            startCaption="→ 自动进入进行中" endCaption="→ 自动进入已结束" />

          {error && <p className="activity-panel-alert" role="alert">{error}</p>}
          {notice && <p className="activity-panel-help" role="status">{notice}</p>}
          <div className="activity-action-bar">
            <Button variant="primary" size="sm" scene="crisp" loading={saving}
              disabled={disabled || saving || !calendar || dates.length === 0}
              onClick={() => void save()}>
              <Save size={13} aria-hidden="true" />保存举办日程
            </Button>
          </div>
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
  const customDaysInvalid = expiryChoice === 'custom' && tryResolveExpiryDays('custom', customDaysText) === 'invalid';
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
  const policyBodyId = `${baseId}-policy`;
  const fieldsDisabled = disabled || saving || !event.canManage;

  return (
    <section className="activity-panel-section activity-portal-section" aria-labelledby={`${event.id}-portal`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-portal`}><Share2 size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />默认客户分享与活动期实时直通规则</h3>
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
          <div>
            <Button variant="secondary" size="sm" scene="crisp" onClick={() => setReload(v => v + 1)}>重试</Button>
          </div>
        </>
      ) : (
        // Each group is its own fieldset so the disclosure switch (outside any fieldset) stays usable
        // for reviewing settings even while editing is disabled.
        <div className="activity-portal-form" role="group" aria-label="默认客户分享">
          <fieldset disabled={fieldsDisabled} className="activity-flat-section" aria-labelledby={`${baseId}-g1`}>
            <h4 className="activity-flat-title" id={`${baseId}-g1`}>访问权限与有效期</h4>
            <div className="activity-inline-row">
              <span className="activity-row-text">
                <strong id={`${baseId}-access`}>默认访问权限</strong>
                <small>新建客户分享链接时默认采用的权限。</small>
              </span>
              <SegmentedControl<'editable' | 'read_only'> scene="crisp" size="sm"
                aria-labelledby={`${baseId}-access`}
                value={draft.defaultAccessMode}
                onValueChange={mode => setDraft({ ...draft, defaultAccessMode: mode })}>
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
                onValueChange={handleChoiceChange}>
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
                    value={customDaysText} placeholder="1–365"
                    aria-invalid={customDaysInvalid || undefined}
                    onChange={ev => handleCustomDaysChange(ev.currentTarget.value)} />
                  <span aria-hidden="true">天</span>
                </div>
                {customDaysInvalid && (
                  <small className="activity-panel-help" role="alert">请输入 1–365 之间的整数天数（未生效前沿用上一个有效值）。</small>
                )}
              </div>
            )}
          </fieldset>

          <fieldset disabled={fieldsDisabled} className="activity-flat-section" aria-labelledby={`${baseId}-g2`}>
            <h4 className="activity-flat-title" id={`${baseId}-g2`}>活动期同步与截单控制</h4>
            <div className="activity-policy-rows">
              <ActivitySwitchRow title="活动期实时直通"
                description="开启后，客户在活动进行中提交的修改会实时同步至现场摊位清单。"
                checked={draft.allowRealtimeImport}
                onCheckedChange={checked => setDraft({ ...draft, allowRealtimeImport: checked })} />
              <ActivitySwitchRow title="整场截单锁定"
                description="开启后立即锁定全部客户分享链接，禁止客户新增或修改需求。"
                checked={draft.cutoffLocked}
                onCheckedChange={checked => setDraft({ ...draft, cutoffLocked: checked })} />
            </div>
          </fieldset>

          <div className="activity-flat-section">
            <div className="activity-flat-head">
              <span className="activity-row-text">
                <strong className="activity-flat-title" id={`${baseId}-g3`}>客户端表单字段与优先级控权</strong>
                <small>{summarizePortalPriority(priorityMode, policy, event.priorityDisplayStyle)}</small>
              </span>
              <label className="activity-switch-inline">
                <span>展开自定义字段</span>
                <ActivitySwitch checked={policyExpanded} onCheckedChange={setPolicyExpanded}
                  aria-controls={policyExpanded ? policyBodyId : undefined} />
              </label>
            </div>
            {policyExpanded && (
              <fieldset disabled={fieldsDisabled} className="activity-policy-rows" id={policyBodyId}
                aria-labelledby={`${baseId}-g3`}>
                <ActivitySwitchRow title="允许客户新增需求" checked={policy.allowAdd}
                  onCheckedChange={checked => setPolicy({ allowAdd: checked })} />
                <ActivitySwitchRow title="允许客户移除需求" checked={policy.allowRemove}
                  onCheckedChange={checked => setPolicy({ allowRemove: checked })} />
                {configurableFields.map(field => (
                  <div className="activity-policy-row" key={field} data-mode={policy[field]}>
                    <span className="activity-row-text">
                      <strong id={`${baseId}-field-${field}`}>{CONFIG_FIELD_LABELS[field]}</strong>
                    </span>
                    <SegmentedControl<CustomerPortalFieldMode> scene="crisp" size="sm" value={policy[field]}
                      aria-labelledby={`${baseId}-field-${field}`}
                      onValueChange={mode => setPolicy({ [field]: mode } as Partial<CustomerPortalFieldPolicy>)}>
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
                          <button type="button" key={tier} className="activity-priority-pill" aria-pressed={active}
                            onClick={() => togglePriorityTier(tier)}>
                            {resolvePriorityDisplayTier(tier, priorityMode, event.priorityDisplayStyle).label}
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
              <Save size={13} aria-hidden="true" />保存默认分享规则
            </Button>
          </div>
        </div>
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
    <section className="activity-panel-section activity-danger-section" aria-labelledby={`${event.id}-danger`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-danger`} style={{ color: 'var(--ui-danger-fg)' }}>
          <Shield size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />归档与删除（危险操作区）
        </h3>
        <small>{formatRecordCountsSummary(event.recordCounts)}</small>
      </div>
      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      <div className="activity-danger-rows">
        <div className="activity-danger-row">
          <span className="activity-row-text">
            <strong><Archive size={14} aria-hidden="true" />归档此活动<span className="activity-pill" data-tone="ok">推荐</span></strong>
            <small>
              {alreadyArchived
                ? '此活动已处于「已归档」状态。'
                : '归档后状态固定为「已归档」，不会被时间规则自动覆写，保留全部历史账目。'}
            </small>
          </span>
          <Button variant="secondary" size="sm" scene="crisp"
            disabled={disabled || archiving || alreadyArchived}
            loading={archiving}
            onClick={() => void archive()}>
            <Archive size={13} aria-hidden="true" />归档此活动
          </Button>
        </div>
        <div className="activity-danger-row" data-tone="danger">
          <span className="activity-row-text">
            <strong><Trash2 size={14} aria-hidden="true" />彻底删除活动</strong>
            <small>删除会彻底移除活动。含任务、购买收据或结算记录的活动须输入完整活动名称二次确认，建议优先归档。</small>
          </span>
          <Button variant="danger" size="sm" scene="crisp" disabled={disabled || archiving}
            onClick={() => setDeleteOpen(true)}>
            <Trash2 size={13} aria-hidden="true" />删除此活动…
          </Button>
        </div>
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

      <LifecycleBar
        title={<><CalendarClock size={14} aria-hidden="true" />自动流转时间</>}
        startLabel="开始" endLabel="结束"
        startsAt={event.effectiveStartsAt} endsAt={event.effectiveEndsAt}
        startCaption="→ 自动进入进行中" endCaption="→ 自动进入已结束"
        note="「结算中」「已归档」为手动保护状态，不受时间规则自动覆写。" />

      {event.officialUrl && normalizeEventOfficialUrl(event.officialUrl) && (
        <a className="activity-modal-overview-link" href={normalizeEventOfficialUrl(event.officialUrl)!}
          target="_blank" rel="noopener noreferrer">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            <Globe size={14} aria-hidden="true" style={{ flex: 'none' }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{event.officialUrl}</span>
          </span>
          <ExternalLink size={14} aria-hidden="true" style={{ flex: 'none' }} />
        </a>
      )}

      {onOpenEvent && (
        <button type="button" className="activity-modal-overview-link" onClick={() => onOpenEvent(event.id)}>
          <span>前往客户分享完整页</span>
          <ExternalLink size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

type ActivityManagementTabsProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  teamSlug?: string | null | undefined;
  event: TeamActivityEntry;
  bannerUrl?: string | null | undefined;
  disabled?: boolean;
  onUpdated: () => void;
  onBannerChanged?: (() => void) | undefined;
  onDeleted: (eventId: string) => void;
  /** Optional "进入活动" shortcut rendered at the end of the tab bar. */
  onEnterEvent?: (() => void) | undefined;
  /** Opens the full customer-portal page (overview shortcut + sharing tab link). */
  onOpenPortalLinks?: (() => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
  className?: string;
};

function toSectionEvent(event: TeamActivityEntry, teamSlug?: string | null): ActivitySettingsPanelProps['event'] {
  return {
    id: event.id,
    name: event.name,
    ...(event.slug !== undefined ? { slug: event.slug } : {}),
    ...(teamSlug !== undefined ? { teamSlug } : {}),
    status: event.status,
    ...(event.storedStatus !== undefined ? { storedStatus: event.storedStatus } : {}),
    startsAt: event.startsAt,
    ...(event.effectiveStartsAt !== undefined ? { effectiveStartsAt: event.effectiveStartsAt } : {}),
    ...(event.effectiveEndsAt !== undefined ? { effectiveEndsAt: event.effectiveEndsAt } : {}),
    ...readEventPreferences(event),
    ...(event.priorityMode !== undefined ? { priorityMode: event.priorityMode } : {}),
    ...(event.priorityDisplayStyle !== undefined ? { priorityDisplayStyle: event.priorityDisplayStyle } : {}),
    canManage: event.canManage,
    ...(event.canManageLifecycle !== undefined ? { canManageLifecycle: event.canManageLifecycle } : {}),
    ...(event.recordCounts !== undefined ? { recordCounts: event.recordCounts } : {}),
    ...(event.bannerPath !== undefined ? { bannerPath: event.bannerPath } : {}),
    ...(event.bannerCrop !== undefined ? { bannerCrop: event.bannerCrop } : {}),
    ...(event.officialUrl !== undefined ? { officialUrl: event.officialUrl } : {}),
  };
}

/**
 * Shared tabbed management body (tab bar + scrolling panels). Used by the dialog and by the
 * master-detail pane in the team directory, so both stay identical. Key it by event id to
 * reset the selected tab when the activity changes.
 */
export function ActivityManagementTabs({
  client, userId, teamId, teamSlug, event, bannerUrl, disabled = false,
  onUpdated, onBannerChanged, onDeleted, onEnterEvent, onOpenPortalLinks, onBusyChange, className,
}: ActivityManagementTabsProps) {
  const [tab, setTab] = useState<ActivityModalTab>('overview');
  useEffect(() => { setTab('overview'); }, [event.id]);
  const notifyBusy = (busy: boolean) => { onBusyChange?.(busy); };
  const canManage = event.canManage;
  const canManageLifecycle = event.canManageLifecycle ?? event.canManage;
  const sectionEvent = toSectionEvent(event, teamSlug);

  return (
    // All panels stay mounted (keepMounted) so schedule / sharing data loads once, and the
    // fixed-height frame never resizes or flashes a loading box when switching tabs.
    <Tabs value={tab} onValueChange={next => setTab(next as ActivityModalTab)}
      className={`flex min-h-0 flex-1 flex-col${className ? ` ${className}` : ''}`}>
      <DialogTabsBar className="activity-modal-tabs">
        <div className="activity-modal-tabs-scroll">
          <TabsList variant="underline" className="border-b-0" aria-label="活动管理分页">
            <TabsTrigger value="overview">概览</TabsTrigger>
            <TabsTrigger value="basics">基本信息</TabsTrigger>
            {canManage && <TabsTrigger value="schedule">举办日程</TabsTrigger>}
            {canManage && <TabsTrigger value="sharing">分享规则</TabsTrigger>}
            {canManageLifecycle && <TabsTrigger value="danger">归档与删除</TabsTrigger>}
          </TabsList>
        </div>
        {onEnterEvent && (
          <Button variant="secondary" size="sm" scene="crisp" className="activity-modal-enter-btn" onClick={onEnterEvent}>
            <ArrowRight size={13} aria-hidden="true" />进入活动
          </Button>
        )}
      </DialogTabsBar>
      <DialogScrollBody hideScrollbar className="activity-modal-scroll">
        <TabsContent keepMounted value="overview" className="mt-0">
          <OverviewTab event={event} {...(onOpenPortalLinks ? { onOpenEvent: () => onOpenPortalLinks() } : {})} />
        </TabsContent>
        <TabsContent keepMounted value="basics" className="mt-0">
          {canManageLifecycle && (
            <BannerSection client={client} userId={userId} teamId={teamId} event={sectionEvent} bannerUrl={bannerUrl}
              disabled={disabled} onChanged={onBannerChanged ?? onUpdated} onBusy={notifyBusy} />
          )}
          <BasicAndStatusSection client={client} userId={userId} teamId={teamId}
            event={sectionEvent} disabled={disabled} onUpdated={onUpdated} onPartialUpdated={onBannerChanged} onBusy={notifyBusy} />
        </TabsContent>
        {canManage && (
          <TabsContent keepMounted value="schedule" className="mt-0">
            <ScheduleEditorSection client={client} userId={userId} teamId={teamId}
              event={sectionEvent} disabled={disabled} onUpdated={onUpdated} onBusy={notifyBusy} />
          </TabsContent>
        )}
        {canManage && (
          <TabsContent keepMounted value="sharing" className="mt-0">
            <PortalDefaultsSection client={client} userId={userId} teamId={teamId}
              event={sectionEvent} disabled={disabled} onBusy={notifyBusy}
              {...(onOpenPortalLinks ? { onOpenPortalLinks } : {})} />
          </TabsContent>
        )}
        {canManageLifecycle && (
          <TabsContent keepMounted value="danger" className="mt-0">
            <DangerSection client={client} userId={userId} teamId={teamId}
              event={sectionEvent} disabled={disabled}
              onUpdated={onUpdated} onDeleted={onDeleted} onBusy={notifyBusy} />
          </TabsContent>
        )}
      </DialogScrollBody>
    </Tabs>
  );
}

function ActivityHeadSummary({ event }: { event: TeamActivityEntry }) {
  return (
    <div className="activity-modal-head-top">
      <span className="activity-pill" data-tone={activityStatusTone(event.status)}>{activityStatusLabel(event.status)}</span>
      <span className="activity-modal-head-meta">
        {event.days?.length ? `${event.days.length} 天` : '日期待定'}
        {event.priorityMode && ` · ${EVENT_PRIORITY_MODE_LABELS[event.priorityMode]}`}
      </span>
    </div>
  );
}

export interface ActivityManagementPaneProps extends Omit<ActivityManagementTabsProps, 'onEnterEvent' | 'className'> {
  /** Primary "进入活动" action in the pane header. */
  onEnterEvent?: (() => void) | undefined;
  enterLabel?: string;
}

/** Master-detail right column: 3:1 banner header + the shared tabbed management body. */
export function ActivityManagementPane({ onEnterEvent, enterLabel = '进入活动', ...props }: ActivityManagementPaneProps) {
  const { event, bannerUrl } = props;
  return (
    <section className="activity-pane" aria-label={`管理 ${event.name}`}>
      <header className="activity-pane-header">
        <EventBannerArt eventId={event.id} name={event.name} url={bannerUrl} crop={event.bannerCrop} size="hero" ratio="strip" className="activity-pane-banner" />
        <div className="activity-pane-head">
          <div className="activity-modal-head-text">
            <ActivityHeadSummary event={event} />
            <h2 className="activity-pane-title">{event.name}</h2>
            <p className="activity-modal-head-desc">{formatRecordCountsSummary(event.recordCounts)}</p>
          </div>
          {onEnterEvent && (
            <Button variant="primary" size="sm" scene="crisp" className="activity-pane-enter" onClick={onEnterEvent}>
              {enterLabel}<ArrowRight size={13} aria-hidden="true" />
            </Button>
          )}
        </div>
      </header>
      <ActivityManagementTabs {...props} className="activity-pane-tabs" />
    </section>
  );
}

export function ActivityManagementModal({
  open, onOpenChange, client, userId, teamId, teamSlug, event, bannerUrl, disabled = false,
  onUpdated, onBannerChanged, onDeleted, onOpenEvent, onBusyChange,
}: ActivityManagementModalProps) {
  const openEvent = event && onOpenEvent ? () => onOpenEvent(event.id) : undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" scene="crisp" scrollable fixedHeight showClose>
        {!event ? (
          <>
            <DialogCompactHeader>
              <DialogTitle>活动设置</DialogTitle>
            </DialogCompactHeader>
            <DialogScrollBody hideScrollbar className="activity-modal-scroll">
              <p className="activity-panel-help">请先选择一场活动。</p>
            </DialogScrollBody>
          </>
        ) : (
          <>
            <DialogCompactHeader className="activity-modal-compact-header activity-manage-header">
              <div className="activity-modal-header">
                {bannerUrl
                  ? <EventBannerArt eventId={event.id} name={event.name} url={bannerUrl} crop={event.bannerCrop} size="mini" className="activity-modal-banner-thumb" />
                  : <div className="activity-modal-icon" aria-hidden="true"><CalendarDays size={18} /></div>}
                <div className="activity-modal-head-text">
                  <ActivityHeadSummary event={event} />
                  <DialogTitle className="activity-modal-head-title">{event.name}</DialogTitle>
                  <DialogDescription className="activity-modal-head-desc">
                    {formatRecordCountsSummary(event.recordCounts)}
                  </DialogDescription>
                </div>
              </div>
            </DialogCompactHeader>
            <ActivityManagementTabs key={event.id} client={client} userId={userId} teamId={teamId} teamSlug={teamSlug} event={event}
              bannerUrl={bannerUrl} disabled={disabled}
              onUpdated={onUpdated} onBannerChanged={onBannerChanged} onDeleted={onDeleted}
              onEnterEvent={openEvent} onOpenPortalLinks={openEvent} onBusyChange={onBusyChange} />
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
