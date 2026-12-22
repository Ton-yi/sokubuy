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
  activityStatusTone,
  batchArchiveTeamEvents,
  batchDeleteTeamEvents,
  classifyBatchDeletion,
  computeScheduleBounds,
  defaultActivityInitialPortalDefaults,
  deleteTeamEvent,
  isActivityStatus,
  isManualProtectedStatus,
  updateEventManagement,
  type ActivityInitialPortalDefaults,
  type ActivityRecordCounts,
  type ActivityStatus,
} from '../lib/activity-lifecycle.ts';
import {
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
import { getLocale, type SupportedLocale } from '../i18n/index.ts';
import {
  getWorkspaceTranslator,
  useWorkspaceMessages,
  workspaceActivityStatusDesc,
  workspaceActivityStatusLabel,
  workspaceFormatRecordCountsSummary,
  workspaceFormatTokyoDateTime,
  workspacePriorityModeDesc,
  workspacePriorityModeLabel,
  workspaceSummarizePortalPriority,
  type WorkspaceMessageKey,
} from '../i18n/workspace.ts';
import { EventBannerArt, EventBannerEditor } from './EventBannerCropDialog.tsx';
import EventSlugField from './EventSlugField.tsx';
import { EventPriorityStyleSelector } from './PriorityStyleManager.tsx';
import './activity-management.css';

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
  const { locale } = useWorkspaceMessages();
  return (
    <div className="activity-lifecycle-bar">
      {title && <h4 className="activity-lifecycle-bar-title">{title}</h4>}
      <div className="activity-lifecycle-cells">
        <div className="activity-lifecycle-cell">
          <span>{startLabel}</span>
          <strong className="ui-num">{workspaceFormatTokyoDateTime(startsAt ?? null, locale)}</strong>
          {startCaption && <small>{startCaption}</small>}
        </div>
        <div className="activity-lifecycle-cell">
          <span>{endLabel}</span>
          <strong className="ui-num">{workspaceFormatTokyoDateTime(endsAt ?? null, locale)}</strong>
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
  const { t } = useWorkspaceMessages();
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
        const msg = getWorkspaceTranslator(getLocale());
        setError(
          cause instanceof Error
            ? cause.message
            : kind === 'upload'
              ? msg('mgmtBannerUploadErr')
              : kind === 'recrop'
                ? msg('mgmtBannerCropErr')
                : msg('mgmtBannerRemoveErr'),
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
    setNotice(getWorkspaceTranslator(getLocale())('mgmtBannerUpdated'));
    onChanged();
  });

  const uploadDual = (file: File, crop: DualAspectBannerCrop) => run('upload', async signal => {
    const result = await uploadAndSaveDualAspectEventBanner(client, userId, teamId, event.id, file, crop, signal);
    if (signal.aborted) return;
    setOverride({ kind: 'uploaded', path: result.bannerPath, url: URL.createObjectURL(file), crop: result.bannerCrop });
    setNotice(getWorkspaceTranslator(getLocale())('mgmtDualBannerUpdated'));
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
    setNotice(getWorkspaceTranslator(getLocale())('mgmtDualCropSaved'));
    onChanged();
  });

  const remove = () => run('remove', async signal => {
    await setEventBanner(client, userId, teamId, event.id, null, signal);
    if (signal.aborted) return;
    setOverride({ kind: 'removed', previousPath: storedPath });
    setNotice(getWorkspaceTranslator(getLocale())('mgmtBannerRemoved'));
    onChanged();
  });

  return (
    <section className="activity-panel-section activity-banner-section" aria-labelledby={`${event.id}-banner`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-banner`}><ImageIcon size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{t('mgmtBannerHeading')}</h3>
        <small>{t('mgmtBannerSubheading')}</small>
      </div>
      <EventBannerEditor eventId={event.id} eventName={event.name} url={displayUrl} bannerPath={currentPath} crop={displayCrop} hasBanner={hasBanner}
        disabled={disabled} working={working}
        onCropped={file => void upload(file)}
        onDualCropped={({ file, crop }) => void uploadDual(file, crop)}
        onRecrop={currentPath ? nextCrop => void recrop(nextCrop) : undefined}
        onRemove={() => void remove()} />
      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      {notice && !error && <p className="activity-panel-help" role="status">{notice}</p>}
      <p className="activity-panel-help">{t('mgmtBannerHelp')}</p>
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
  const { t, locale } = useWorkspaceMessages();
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
      setNotice(getWorkspaceTranslator(getLocale())('mgmtPrefsSaved'));
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('rehearsalPrefSaveErr'));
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
      setNotice(getWorkspaceTranslator(getLocale())('mgmtBasicSaved'));
      onUpdated();
    } catch (cause) {
      const msg = getWorkspaceTranslator(getLocale());
      const detail = cause instanceof Error ? cause.message : msg('profileSaveErr');
      if (savedCore) {
        preserveUrlDraftRef.current = true;
        setError(msg('mgmtBasicSavedUrlFailed', { detail }));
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
        <h3 id={`${event.id}-basic`}><Settings2 size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{t('mgmtBasicHeading')}</h3>
        <span className="activity-pill" data-tone={activityStatusTone(effectiveStatus)}>
          {t('mgmtCurrentStatusPill', { status: workspaceActivityStatusLabel(effectiveStatus, locale) })}
        </span>
      </div>

      <div className="activity-basics-top">
        <div className="activity-panel-field">
          <label htmlFor={`${event.id}-name`}>{t('actNameLabel')}</label>
          <input id={`${event.id}-name`} type="text" maxLength={200} required
            value={name} disabled={controlsDisabled}
            onChange={ev => setName(ev.currentTarget.value)} />
        </div>
        <div className="activity-panel-field">
          <label htmlFor={`${event.id}-official-url`}>
            {t('actOfficialUrlLabel')}
            {normalizedOfficialUrl && (
              <a href={normalizedOfficialUrl} target="_blank" rel="noopener noreferrer"
                style={{ marginLeft: 8, fontWeight: 500, fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <ExternalLink size={12} aria-hidden="true" />{t('mgmtOpenConfirmLink')}
              </a>
            )}
          </label>
          <input id={`${event.id}-official-url`} type="url" maxLength={1000}
            placeholder="https://example.com/"
            value={officialUrl} disabled={controlsDisabled}
            aria-invalid={officialUrlInvalid || undefined}
            onChange={ev => setOfficialUrl(ev.currentTarget.value)} />
          {officialUrlInvalid ? (
            <p className="activity-panel-alert" role="alert">{t('mgmtUrlInvalidAlert')}</p>
          ) : (
            <p className="activity-panel-help">{t('mgmtUrlCardHelp')}</p>
          )}
        </div>
        <div className="activity-panel-field">
          <span className="activity-panel-label" id={`${event.id}-priority-label`}>{t('actPriorityModeLabel')}</span>
          <SegmentedControl<EventPriorityMode> scene="crisp" size="sm" value={priorityMode}
            aria-labelledby={`${event.id}-priority-label`}
            onValueChange={setPriorityMode} disabled={controlsDisabled}>
            <SegmentedControlItem value="five_tier">{t('actPriorityFiveTier')}</SegmentedControlItem>
            <SegmentedControlItem value="three_tier">{t('actPriorityThreeTier')}</SegmentedControlItem>
            <SegmentedControlItem value="off">{t('actPriorityOff')}</SegmentedControlItem>
          </SegmentedControl>
          <p className="activity-panel-help">{workspacePriorityModeDesc(priorityMode, locale)}</p>
        </div>
      </div>

      {hasChanges && (
        <p className="activity-panel-help" role="status">
          {t('mgmtUnsavedBasicBanner')}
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
        <span className="activity-panel-label" id={`${event.id}-status-label`}>{t('mgmtSixStateLabel')}</span>
        <ul className="activity-status-grid" aria-labelledby={`${event.id}-status-label`}>
          {ACTIVITY_STATUSES.map(key => {
            const desc = workspaceActivityStatusDesc(key, locale);
            return (
              <li key={key}>
                <button type="button" aria-pressed={status === key}
                  title={desc}
                  disabled={controlsDisabled}
                  onClick={() => setStatus(key)}>
                  <strong>{workspaceActivityStatusLabel(key, locale)}</strong>
                  <small>{desc}</small>
                </button>
              </li>
            );
          })}
        </ul>
        {divergent && (
          <p className="activity-panel-help">
            {t('mgmtDerivedStatusNote', {
              stored: workspaceActivityStatusLabel(storedStatus, locale),
              effective: workspaceActivityStatusLabel(effectiveStatus, locale),
            })}
          </p>
        )}
        {isManualProtectedStatus(status) && (
          <p className="activity-panel-help">
            {t('mgmtManualProtectedNote', { status: workspaceActivityStatusLabel(status, locale) })}
          </p>
        )}
        {(event.effectiveStartsAt || event.effectiveEndsAt) && (
          <LifecycleBar
            startLabel={t('actScheduleStartShort')} endLabel={t('actScheduleEndShort')}
            startsAt={event.effectiveStartsAt} endsAt={event.effectiveEndsAt}
            startCaption={t('mgmtAutoActiveShort')} endCaption={t('mgmtAutoClosedShort')}
            note={t('mgmtLifecycleFullNote')} />
        )}
      </div>

      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      {notice && <p className="activity-panel-help" role="status">{notice}</p>}

      <div className="activity-action-bar">
        <Button variant="primary" size="sm" scene="crisp" loading={saving}
          disabled={!canSave}
          onClick={() => void save()}>
          <Save size={13} aria-hidden="true" />{t('mgmtSaveBasicBtn')}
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
  const { t } = useWorkspaceMessages();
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
          setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtScheduleLoadErr'));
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
      setNotice(getWorkspaceTranslator(getLocale())('mgmtScheduleSaved'));
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtSaveFailedRetry'));
    } finally {
      setSaving(false); onBusy(false);
    }
  }

  return (
    <section className="activity-panel-section activity-schedule" aria-labelledby={`${event.id}-schedule`}>
      <div className="activity-panel-section-heading activity-title-row">
        <div className="activity-title-row-main">
          <h3 id={`${event.id}-schedule`}><CalendarClock size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{t('actScheduleBlockTitle')}</h3>
          {!loading && calendar && (
            <>
              <span className="activity-pill ui-num">{t('actScheduleTotalDays', { count: dates.length })}</span>
              <span className="activity-pill ui-num">{t('mgmtVersionPill', { revision: calendar.revision })}</span>
            </>
          )}
        </div>
        <div className="activity-title-row-actions">
          <label className="activity-switch-inline">
            <span>{t('actScheduleToggleTimes')}</span>
            <ActivitySwitch checked={timesEnabled} onCheckedChange={toggleTimes} disabled={editDisabled}
              aria-describedby={timesEnabled ? timesNoteId : undefined} />
          </label>
          <Button variant="ghost" size="sm" scene="crisp" disabled={saving || loading}
            onClick={() => setReload(value => value + 1)}>{t('commonRefresh')}</Button>
          <Button variant="secondary" size="sm" scene="crisp"
            disabled={editDisabled || dates.length >= maxEventDays}
            onClick={addDay}>
            <Plus size={13} aria-hidden="true" />{t('actScheduleAddDay')}
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="activity-panel-help" role="status">{t('mgmtScheduleLoading')}</p>
      ) : error && !calendar ? (
        <p className="activity-panel-alert" role="alert">{error}</p>
      ) : (
        <>
          <div className="activity-schedule-list" data-times={timesEnabled ? 'on' : 'off'}>
            {timesEnabled && (
              <div className="activity-schedule-head" aria-hidden="true">
                <span>{t('actScheduleColDay')}</span>
                <span>{t('actScheduleColDateJst')}</span>
                <span>{t('actScheduleColStart')}</span>
                <span>{t('actScheduleColEnd')}</span>
                <span />
              </div>
            )}
            {dates.map((date, index) => {
              const dayHours = draftDayHours(hours, index);
              const overnight = isDayHours(dayHours) && dayHours.closeTime < dayHours.openTime;
              const dayLabel = t('shellDayNumbered', { number: index + 1 });
              return (
                <div className="activity-schedule-row" key={index} role="group" aria-label={dayLabel}>
                  <span className="activity-schedule-day ui-num">{dayLabel}</span>
                  <input type="date" className="activity-schedule-input activity-schedule-date ui-num" required
                    aria-label={t('actScheduleDateAria', { day: dayLabel })}
                    min={dates[index - 1] || undefined} value={date} disabled={editDisabled}
                    onInput={ev => updateDate(index, ev.currentTarget.value)}
                    onChange={ev => updateDate(index, ev.currentTarget.value)} />
                  {timesEnabled && (
                    <>
                      <div className="activity-schedule-cell activity-schedule-cell--open">
                        <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleStartShort')}</span>
                        <input type="time" className="activity-schedule-input ui-num"
                          aria-label={t('actScheduleStartAria', { day: dayLabel })}
                          value={dayHours.openTime} disabled={editDisabled}
                          onInput={ev => updateDayHours(index, { openTime: ev.currentTarget.value })}
                          onChange={ev => updateDayHours(index, { openTime: ev.currentTarget.value })} />
                      </div>
                      <div className="activity-schedule-cell activity-schedule-cell--close">
                        <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleEndShort')}</span>
                        <input type="time" className="activity-schedule-input ui-num"
                          aria-label={t('actScheduleEndAria', { day: dayLabel })}
                          value={dayHours.closeTime} disabled={editDisabled}
                          onInput={ev => updateDayHours(index, { closeTime: ev.currentTarget.value })}
                          onChange={ev => updateDayHours(index, { closeTime: ev.currentTarget.value })} />
                        {overnight && <span className="activity-schedule-overnight">{t('actScheduleOvernight')}</span>}
                      </div>
                    </>
                  )}
                  <button type="button" className="activity-icon-button"
                    aria-label={t('actScheduleRemoveDayAria', { day: dayLabel })}
                    title={t('actScheduleRemoveDayAria', { day: dayLabel })}
                    disabled={editDisabled || dates.length <= 1}
                    onClick={() => removeDay(index)}>
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
          {timesEnabled && (
            <p className="activity-panel-help" id={timesNoteId}>{t('actScheduleTimesHelp')}</p>
          )}

          <LifecycleBar
            startLabel={t('actLifecycleStartJst')} endLabel={t('actLifecycleEndJst')}
            startsAt={bounds.startsAt} endsAt={bounds.endsAt}
            startCaption={t('mgmtAutoActiveShort')} endCaption={t('mgmtAutoClosedShort')} />

          {error && <p className="activity-panel-alert" role="alert">{error}</p>}
          {notice && <p className="activity-panel-help" role="status">{notice}</p>}
          <div className="activity-action-bar">
            <Button variant="primary" size="sm" scene="crisp" loading={saving}
              disabled={disabled || saving || !calendar || dates.length === 0}
              onClick={() => void save()}>
              <Save size={13} aria-hidden="true" />{t('mgmtSaveScheduleBtn')}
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
        // Each group is its own fieldset so the disclosure switch (outside any fieldset) stays usable
        // for reviewing settings even while editing is disabled.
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

function DangerSection({ client, userId, teamId, event, disabled, onUpdated, onDeleted, onBusy }: {
  client: SupabaseClient; userId: string; teamId: string;
  event: ActivitySettingsPanelProps['event'];
  disabled: boolean;
  onUpdated: () => void;
  onDeleted?: (eventId: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t, locale } = useWorkspaceMessages();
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
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtArchiveErr'));
    } finally {
      setArchiving(false); onBusy(false);
    }
  }

  return (
    <section className="activity-panel-section activity-danger-section" aria-labelledby={`${event.id}-danger`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-danger`} style={{ color: 'var(--ui-danger-fg)' }}>
          <Shield size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{t('mgmtDangerHeading')}
        </h3>
        <small>{workspaceFormatRecordCountsSummary(event.recordCounts, locale)}</small>
      </div>
      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      <div className="activity-danger-rows">
        <div className="activity-danger-row">
          <span className="activity-row-text">
            <strong><Archive size={14} aria-hidden="true" />{t('mgmtArchiveTitle')}<span className="activity-pill" data-tone="ok">{t('mgmtRecommendedBadge')}</span></strong>
            <small>
              {alreadyArchived
                ? t('mgmtAlreadyArchived')
                : t('mgmtArchiveDesc')}
            </small>
          </span>
          <Button variant="secondary" size="sm" scene="crisp"
            disabled={disabled || archiving || alreadyArchived}
            loading={archiving}
            onClick={() => void archive()}>
            <Archive size={13} aria-hidden="true" />{t('mgmtArchiveTitle')}
          </Button>
        </div>
        <div className="activity-danger-row" data-tone="danger">
          <span className="activity-row-text">
            <strong><Trash2 size={14} aria-hidden="true" />{t('mgmtDeleteTitle')}</strong>
            <small>{t('mgmtDeleteDesc')}</small>
          </span>
          <Button variant="danger" size="sm" scene="crisp" disabled={disabled || archiving}
            onClick={() => setDeleteOpen(true)}>
            <Trash2 size={13} aria-hidden="true" />{t('mgmtDeleteBtnEllipsis')}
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
  const { t } = useWorkspaceMessages();
  const notifyBusy = (busy: boolean) => { onBusyChange?.(busy); };

  return (
    <div className="activity-panel" aria-label={t('mgmtManageEventAria', { name: event.name })}>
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

function formatOverviewDate(value: string | null | undefined, locale: SupportedLocale): string {
  const t = getWorkspaceTranslator(locale);
  if (!value) return t('commonNotSetDate');
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) return value.replaceAll('-', '/');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t('commonNotSetDate');
  return new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : locale === 'en' ? 'en-US' : 'zh-CN', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric',
  }).format(date);
}

function OverviewTab({ event, onOpenEvent }: { event: TeamActivityEntry; onOpenEvent?: (eventId: string) => void }) {
  const { t, locale } = useWorkspaceMessages();
  const effectiveStatus = isActivityStatus(event.status) ? event.status : (event.storedStatus ?? 'draft');
  const storedStatus = event.storedStatus ?? effectiveStatus;
  const divergent = storedStatus !== effectiveStatus;
  const priorityMode = event.priorityMode ?? 'three_tier';
  const priorityShort = priorityMode === 'five_tier'
    ? t('actPriorityFiveTier')
    : priorityMode === 'three_tier'
      ? t('actPriorityThreeTier')
      : t('mgmtPriorityOffShort');
  const dayCount = event.days?.length ?? 0;
  const firstDay = dayCount > 0 ? formatOverviewDate(event.days[0], locale) : formatOverviewDate(event.startsAt, locale);
  const lastDay = dayCount > 1 ? formatOverviewDate(event.days[dayCount - 1], locale) : null;
  const scheduleHead = dayCount === 0 ? t('commonNotSetDate') : lastDay ? `${firstDay} → ${lastDay}` : firstDay;
  const scheduleSub = dayCount > 0 ? t('actScheduleTotalDays', { count: dayCount }) : undefined;
  const rc = event.recordCounts;
  const recordsHead = !rc
    ? t('mgmtRecordsUnread')
    : !rc.hasRecords
      ? t('mgmtRecordsEmpty')
      : t('mgmtRecordsInline', { tasks: rc.tasks, purchases: rc.purchases, settlements: rc.settlements });

  return (
    <div className="activity-modal-overview">
      <div className="activity-modal-kpi-grid">
        <div className="activity-modal-kpi" data-tone="info">
          <span className="activity-modal-kpi-label">{t('mgmtKpiStatus')}</span>
          <strong>{workspaceActivityStatusLabel(effectiveStatus, locale)}</strong>
          {divergent && <small>{t('mgmtKpiStoredStatus', { status: workspaceActivityStatusLabel(storedStatus, locale) })}</small>}
        </div>
        <div className="activity-modal-kpi" data-tone="ok">
          <span className="activity-modal-kpi-label">{t('mgmtKpiSchedule')}</span>
          <strong className="ui-num">{scheduleHead}</strong>
          {scheduleSub && <small>{scheduleSub}</small>}
        </div>
        <div className="activity-modal-kpi" data-tone="accent">
          <span className="activity-modal-kpi-label">{t('mgmtKpiPriority')}</span>
          <strong>{priorityShort}</strong>
          <small>{workspacePriorityModeLabel(priorityMode, locale)}</small>
        </div>
        <div className="activity-modal-kpi" data-tone="warn">
          <span className="activity-modal-kpi-label">{t('mgmtKpiRecords')}</span>
          <strong>{recordsHead}</strong>
        </div>
      </div>

      <LifecycleBar
        title={<><CalendarClock size={14} aria-hidden="true" />{t('mgmtAutoTransitionTitle')}</>}
        startLabel={t('actScheduleStartShort')} endLabel={t('actScheduleEndShort')}
        startsAt={event.effectiveStartsAt} endsAt={event.effectiveEndsAt}
        startCaption={t('mgmtAutoActiveShort')} endCaption={t('mgmtAutoClosedShort')}
        note={t('mgmtAutoTransitionNote')} />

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
          <span>{t('mgmtPortalFullPageBtn')}</span>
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
  const { t } = useWorkspaceMessages();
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
          <TabsList variant="underline" className="border-b-0" aria-label={t('mgmtTabsAria')}>
            <TabsTrigger value="overview">{t('mgmtTabOverview')}</TabsTrigger>
            <TabsTrigger value="basics">{t('mgmtTabBasics')}</TabsTrigger>
            {canManage && <TabsTrigger value="schedule">{t('mgmtTabSchedule')}</TabsTrigger>}
            {canManage && <TabsTrigger value="sharing">{t('mgmtTabSharing')}</TabsTrigger>}
            {canManageLifecycle && <TabsTrigger value="danger">{t('mgmtTabDanger')}</TabsTrigger>}
          </TabsList>
        </div>
        {onEnterEvent && (
          <Button variant="secondary" size="sm" scene="crisp" className="activity-modal-enter-btn" onClick={onEnterEvent}>
            <ArrowRight size={13} aria-hidden="true" />{t('dirOpenEvent')}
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
  const { t, locale } = useWorkspaceMessages();
  return (
    <div className="activity-modal-head-top">
      <span className="activity-pill" data-tone={activityStatusTone(event.status)}>
        {workspaceActivityStatusLabel(event.status, locale)}
      </span>
      <span className="activity-modal-head-meta">
        {event.days?.length ? t('mgmtDaysBadge', { count: event.days.length }) : t('commonUndated')}
        {event.priorityMode && ` · ${workspacePriorityModeLabel(event.priorityMode, locale)}`}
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
export function ActivityManagementPane({ onEnterEvent, enterLabel, ...props }: ActivityManagementPaneProps) {
  const { t, locale } = useWorkspaceMessages();
  const { event, bannerUrl } = props;
  const resolvedEnterLabel = enterLabel ?? t('dirOpenEvent');
  return (
    <section className="activity-pane" aria-label={t('mgmtManageEventAria', { name: event.name })}>
      <header className="activity-pane-header">
        <EventBannerArt eventId={event.id} name={event.name} url={bannerUrl} crop={event.bannerCrop} size="hero" ratio="strip" className="activity-pane-banner" />
        <div className="activity-pane-head">
          <div className="activity-modal-head-text">
            <ActivityHeadSummary event={event} />
            <h2 className="activity-pane-title">{event.name}</h2>
            <p className="activity-modal-head-desc">{workspaceFormatRecordCountsSummary(event.recordCounts, locale)}</p>
          </div>
          {onEnterEvent && (
            <Button variant="primary" size="sm" scene="crisp" className="activity-pane-enter" onClick={onEnterEvent}>
              {resolvedEnterLabel}<ArrowRight size={13} aria-hidden="true" />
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
  const { t, locale } = useWorkspaceMessages();
  const openEvent = event && onOpenEvent ? () => onOpenEvent(event.id) : undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" scene="crisp" scrollable fixedHeight showClose>
        {!event ? (
          <>
            <DialogCompactHeader>
              <DialogTitle>{t('mgmtSettingsDialogTitle')}</DialogTitle>
            </DialogCompactHeader>
            <DialogScrollBody hideScrollbar className="activity-modal-scroll">
              <p className="activity-panel-help">{t('mgmtSelectEventFirst')}</p>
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
                    {workspaceFormatRecordCountsSummary(event.recordCounts, locale)}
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
  const { t, locale } = useWorkspaceMessages();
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
            <DialogTitle>{t('mgmtDeleteDialogTitle')}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <p className="activity-panel-help">{t('mgmtSelectEventFirst')}</p>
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
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtDeleteErr'));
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
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtArchiveErr'));
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
      <DialogContent size="md" scene="crisp">
        <DialogHeader>
          <DialogTitle>{isProtected ? t('mgmtConfirmDeleteProtected') : t('mgmtConfirmDeleteEmpty')}</DialogTitle>
          <DialogDescription>{target.name}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {isProtected ? (
            <>
              <div className="activity-delete-callout" role="alert">
                <strong><AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />
                  {target.recordCounts ? t('mgmtDeleteHasRecords') : t('mgmtDeleteRecordsUnknown')}
                </strong>
                <span>{workspaceFormatRecordCountsSummary(target.recordCounts, locale)}</span>
                <span>{t('mgmtDeleteArchiveSuggest')}</span>
              </div>
              <p className="activity-panel-help" style={{ marginTop: 10 }}>
                {t('mgmtDeleteTypeNamePrefix')}
                「<strong>{target.name}</strong>」{t('mgmtDeleteTypeNameSuffix')}
              </p>
              <div className="activity-panel-field" style={{ marginTop: 8 }}>
                <label htmlFor={inputId}>{t('mgmtDeleteConfirmInputLabel')}</label>
                <input id={inputId} type="text" className="activity-delete-input" autoComplete="off"
                  value={confirmInput} disabled={busy}
                  placeholder={target.name}
                  onChange={ev => setConfirmInput(ev.currentTarget.value)} />
              </div>
            </>
          ) : (
            <p className="activity-panel-help">
              {t('mgmtDeleteEmptyDirectDesc')}
            </p>
          )}
          {error && <p className="activity-panel-alert" role="alert" style={{ marginTop: 10 }}>{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => onOpenChange(false)}>{t('commonCancel')}</Button>
          {isProtected ? (
            <>
              {onArchived && (
                <Button variant="secondary" size="sm" scene="crisp" disabled={busy} loading={busy}
                  onClick={() => void doArchive()}>
                  <Archive size={13} aria-hidden="true" />{t('mgmtSwitchToArchiveBtn')}
                </Button>
              )}
              <Button variant="danger" size="sm" scene="crisp"
                disabled={busy || confirmInput.trim() !== target.name}
                loading={busy}
                onClick={() => void doDelete(true)}>
                <Trash2 size={13} aria-hidden="true" />{t('mgmtForceDeleteBtn')}
              </Button>
            </>
          ) : (
            <Button variant="danger" size="sm" scene="crisp" disabled={busy} loading={busy}
              onClick={() => void doDelete(false)}>
              <Trash2 size={13} aria-hidden="true" />{t('commonConfirmDelete')}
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
  const { t, locale } = useWorkspaceMessages();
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
      onCompleted({
        action: 'archive',
        ids: result.archivedIds,
        message: getWorkspaceTranslator(getLocale())('mgmtBatchArchivedNotice', { count: result.archivedCount }),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtBatchArchiveErr'));
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  async function deleteAll(ids: readonly string[]) {
    if (!ids.length) return;
    setBusy(true); setError(''); onBusyChange?.(true);
    try {
      const result = await batchDeleteTeamEvents(client, userId, teamId, ids);
      onCompleted({
        action: 'delete',
        ids: result.deletedIds,
        message: getWorkspaceTranslator(getLocale())('mgmtBatchDeletedNotice', { count: result.deletedCount }),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtBatchDeleteErr'));
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
      <DialogContent size="lg" scene="crisp">
        <DialogHeader>
          <DialogTitle>{mode === 'archive' ? t('mgmtBatchArchiveDialogTitle') : t('mgmtBatchDeleteDialogTitle')}</DialogTitle>
          <DialogDescription>
            {mode === 'archive'
              ? t('mgmtBatchArchiveDesc')
              : t('mgmtBatchDeleteDesc')}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {mode === 'archive' ? (
            <>
              <p className="activity-panel-help">{t('mgmtBatchSelectedListLabel', { count: totalCount })}</p>
              <ul className="activity-dialog-list">
                {displayList.map(entry => (
                  <li key={entry.id}>
                    <span>{entry.name}</span>
                    <small>{workspaceActivityStatusLabel(entry.status, locale)}</small>
                  </li>
                ))}
              </ul>
              {totalCount > displayList.length && (
                <p className="activity-panel-help">{t('mgmtBatchOverflowTail', { count: totalCount })}</p>
              )}
            </>
          ) : (
            <>
              {classification.protected.length > 0 && (
                <div className="activity-delete-callout" role="alert">
                  <strong><AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />
                    {t('mgmtBatchBlockedCount', { count: classification.protected.length })}
                  </strong>
                  <ul className="activity-dialog-list" style={{ maxHeight: 180 }}>
                    {classification.protected.slice(0, 10).map(entry => (
                      <li key={entry.id}>
                        <span>{entry.name}</span>
                        <small>{workspaceFormatRecordCountsSummary(entry.recordCounts, locale)}</small>
                      </li>
                    ))}
                  </ul>
                  <span>{t('mgmtBatchBlockedHint')}</span>
                </div>
              )}
              {classification.empty.length > 0 && (
                <>
                  <p className="activity-panel-help" style={{ marginTop: 10 }}>
                    {t('mgmtBatchDeletableEmpty', { count: classification.empty.length })}
                  </p>
                  <ul className="activity-dialog-list">
                    {classification.empty.slice(0, 10).map(entry => (
                      <li key={entry.id}>
                        <span>{entry.name}</span>
                        <small>{t('mgmtRecordsEmpty')}</small>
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
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => onOpenChange(false)}>{t('commonCancel')}</Button>
          {mode === 'archive' ? (
            <Button variant="primary" size="sm" scene="crisp" disabled={busy || totalCount === 0} loading={busy}
              onClick={() => void archiveAll(targets.map(item => item.id))}>
              <Archive size={13} aria-hidden="true" />{t('mgmtBatchConfirmArchive', { count: totalCount })}
            </Button>
          ) : (
            <>
              {classification.protected.length > 0 && (
                <Button variant="secondary" size="sm" scene="crisp" disabled={busy}
                  onClick={() => void archiveAll(classification.protected.map(e => e.id))}>
                  <Archive size={13} aria-hidden="true" />
                  {classification.empty.length === 0
                    ? t('mgmtBatchSwitchAllToArchive', { count: classification.protected.length })
                    : t('mgmtBatchSwitchProtectedToArchive', { count: classification.protected.length })}
                </Button>
              )}
              {classification.empty.length > 0 && classification.protected.length > 0 && (
                <Button variant="danger" size="sm" scene="crisp" disabled={busy} loading={busy}
                  onClick={() => void deleteAll(classification.empty.map(e => e.id))}>
                  <Trash2 size={13} aria-hidden="true" />{t('mgmtBatchDeleteOnlyEmpty', { count: classification.empty.length })}
                </Button>
              )}
              {classification.protected.length === 0 && classification.empty.length > 0 && (
                <Button variant="danger" size="sm" scene="crisp" disabled={busy} loading={busy}
                  onClick={() => void deleteAll(classification.empty.map(e => e.id))}>
                  <Trash2 size={13} aria-hidden="true" />{t('mgmtBatchConfirmDeleteEmpty', { count: classification.empty.length })}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
