import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CalendarPlus,
  Check,
  ClipboardCheck,
  Crop,
  Globe,
  ImagePlus,
  Info,
  KeyRound,
  Lock,
  MapPin,
  Pencil,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  STANDARD_PRIORITY_DISPLAY_LABELS,
  allowedPrioritiesForEventMode,
  type DemandPriority,
  type EventPriorityMode,
} from '../domain/priority.ts';
import {
  activityStatusTone,
  type ActivityInitialPortalDefaults,
} from '../lib/activity-lifecycle.ts';
import {
  ACTIVITY_CREATE_STEPS,
  ACTIVITY_CREATE_STEP_METAS,
  MAX_INITIAL_EVENT_MEMBERS,
  activityCreateStepMeta,
  appendWizardScheduleDay,
  evaluateActivityCreateWizard,
  nextActivityCreateStep,
  previousActivityCreateStep,
  removeWizardScheduleDay,
  summarizeActivityLocations,
  summarizeActivityMembers,
  summarizeActivitySchedule,
  type ActivityCreateStepId,
  type ResolvedSummaryHall,
} from '../lib/activity-create-wizard.ts';
import {
  expiryDaysToState,
  tryResolveExpiryDays,
  type ExpiryDaysChoice,
} from '../lib/customer-portal-settings.ts';
import type { CustomerPortalFieldMode, CustomerPortalFieldPolicy } from '../lib/customer-portal.ts';
import type { ActivityLocationsInput } from '../lib/activity-locations.ts';
import {
  draftDayHours,
  isDayHours,
  maxEventDays,
  validEventDates,
  type DayHours,
} from '../lib/event-calendar.ts';
import type { EventAttempt, InitialEventStatus } from '../lib/event-attempt.ts';
import type { DualAspectBannerCrop } from '../lib/dual-aspect-crop.ts';
import { isValidEventOfficialUrl } from '../lib/event-official-url.ts';
import type { MapCatalog } from '../lib/map-management.ts';
import type { TeamMember } from '../lib/team-members.ts';
import { initialEventRole, type TeamRole } from '../lib/workspace-selection.ts';
import {
  useWorkspaceMessages,
  workspaceActivityStatusDesc,
  workspaceActivityStatusLabel,
  workspaceCreateStepMeta,
  workspaceEventRoleLabel,
  workspaceFormatTokyoDateTime,
  workspacePriorityModeDesc,
  workspaceSummarizePortalDefaults,
  workspaceSummarizePortalPriority,
  type WorkspaceMessageKey,
  type WorkspaceTranslator,
} from '../i18n/workspace.ts';
import ActivityLocationFields from './ActivityLocationFields.tsx';
import { ActivityCreationPassphraseField } from './AccessPassphrases.tsx';
import { ActivitySwitch, ActivitySwitchRow } from './ActivityManagementPanel.tsx';
import { EventBannerArt, useEventBannerPicker } from './EventBannerCropDialog.tsx';
import {
  Button,
  Dialog,
  DialogCompactHeader,
  DialogContent,
  DialogDescription,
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
import './activity-management.css';
import './activity-create-venue-step.css';

export interface ActivityCreatePanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teamName?: string;
  client: SupabaseClient;
  userId: string;
  teamId: string;
  teamRole: TeamRole;
  busy: boolean;
  creating: boolean;
  pendingEvent: EventAttempt | null;
  eventName: string;
  onEventNameChange: (value: string) => void;
  officialUrl?: string;
  onOfficialUrlChange?: (value: string) => void;
  /** Banner master (or legacy 16:9) staged for upload right after the activity is created. */
  bannerFile?: File | null;
  onBannerFileChange?: (file: File | null) => void;
  bannerCrop?: DualAspectBannerCrop | null;
  onBannerCropChange?: (crop: DualAspectBannerCrop | null) => void;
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
  hasDraft?: boolean;
  onResetDraft?: () => void;
  error: string;
  onSubmit: () => void;
  onCancel: () => void;
}

type EditableStep = Exclude<ActivityCreateStepId, 'review'>;
type StepFlags = Partial<Record<ActivityCreateStepId, true>>;
type BadgeStatus = 'complete' | 'error' | 'warn' | 'idle';

const EDITABLE_STEPS: readonly EditableStep[] = ['basics', 'schedule', 'locations', 'portal', 'members'];
/** Steps that start out incomplete; they show a check as soon as they are satisfied. */
const REQUIRED_STEPS: ReadonlySet<ActivityCreateStepId> = new Set<ActivityCreateStepId>(['basics', 'schedule', 'locations']);

const STEP_ICONS: Record<ActivityCreateStepId, LucideIcon> = {
  basics: Sparkles,
  schedule: CalendarClock,
  locations: MapPin,
  portal: Settings2,
  members: Users,
  review: ClipboardCheck,
};

/** Step-specific helper line under each step title (the header already shows the step description). */
const STEP_HINT_KEYS: Record<ActivityCreateStepId, WorkspaceMessageKey> = {
  basics: 'actStepBasicsHint',
  schedule: 'actStepScheduleHint',
  locations: 'actStepLocationsHint',
  portal: 'actStepPortalHint',
  members: 'actStepMembersHint',
  review: 'actStepReviewHint',
};

const STATUS_OPTION_SPECS: readonly {
  value: InitialEventStatus;
  titleKey: WorkspaceMessageKey;
  badgeKey: WorkspaceMessageKey;
  tone: 'info' | 'ok';
}[] = [
  { value: 'draft', titleKey: 'statusDraft', badgeKey: 'actInitBadgeDraft', tone: 'info' },
  { value: 'prepared', titleKey: 'statusPrepared', badgeKey: 'actInitBadgePrepared', tone: 'ok' },
];

const FIELD_MODES: readonly CustomerPortalFieldMode[] = ['hidden', 'optional', 'required'];
const FIELD_MODE_KEYS: Record<CustomerPortalFieldMode, WorkspaceMessageKey> = {
  hidden: 'actFieldModeHidden',
  optional: 'actFieldModeOptional',
  required: 'actFieldModeRequired',
};
const CONFIG_FIELD_KEYS: Record<'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'note' | 'priority', WorkspaceMessageKey> = {
  referenceUnitPriceMinor: 'actFieldRefPrice',
  maxUnitPriceMinor: 'actFieldMaxPrice',
  note: 'actFieldOrderNote',
  priority: 'actFieldPriority',
};

const WIZARD_ISSUE_KEY_MAP: Readonly<Record<string, WorkspaceMessageKey>> = {
  '请核对活动合言葉格式。': 'actValPassphraseFormat',
  '请填写活动名称。': 'actValNameRequired',
  '请填写 1–200 字的活动名称，不含控制字符。': 'actValNameLength',
  '官方网址请填写以 http:// 或 https:// 开头的有效网址（不含空格与账号密码，最多 1000 字符）。': 'actValUrlInvalid',
  '请为每个举办日选择日期。': 'actValDateRequired',
  '请按先后顺序填写有效且不重复的举办日期。': 'actValDatesOrder',
  '请填写完整的开始和结束时间，或全部留空。': 'actValHoursInvalid',
  '请填写不同的开始和结束时间，或将两个时间都留空。': 'actValHoursInvalid',
  '请先在「举办日程」填写有效的举办日期。': 'actValNeedValidDatesForLoc',
  '请至少选择一个举办展厅并补全新增名称。': 'actValNeedHall',
  '自定义默认链接有效期请填写 1–365 之间的整数天数。': 'actValExpiryInvalid',
  '正在读取团队成员名单，请稍候或点击刷新名单。': 'actValRosterLoading',
};

const TOO_MANY_MEMBERS_RE = /^初始参会成员一次最多勾选 (\d+) 位（当前已选 (\d+) 位，请减少 (\d+) 位）。$/u;

function localizeWizardIssue(message: string, t: WorkspaceTranslator): string {
  const mappedKey = WIZARD_ISSUE_KEY_MAP[message];
  if (mappedKey) return t(mappedKey);
  const match = TOO_MANY_MEMBERS_RE.exec(message);
  if (match) {
    return t('actValTooManyMembers', { max: match[1], count: match[2], excess: match[3] });
  }
  return message;
}

function localizeSummaryHall(
  hall: ResolvedSummaryHall,
  locations: ActivityLocationsInput,
  catalog: MapCatalog | undefined,
  t: WorkspaceTranslator,
): ResolvedSummaryHall {
  const draftHall = locations.newHalls.find(item => item.id.toLowerCase() === hall.id);
  if (draftHall) {
    const venueId = draftHall.venueId.toLowerCase();
    const newVenue = locations.newVenues.find(item => item.id.toLowerCase() === venueId);
    const existingVenue = catalog?.venues.find(item => item.id.toLowerCase() === venueId);
    return {
      ...hall,
      hallName: draftHall.name.trim() || t('locUnnamedHall'),
      venueName: (newVenue ? newVenue.name.trim() || t('locUnnamedVenue') : existingVenue?.name) ?? t('locUnnamedVenue'),
    };
  }
  const existingHall = catalog?.halls.find(item => item.id.toLowerCase() === hall.id);
  if (existingHall) {
    const existingVenue = catalog?.venues.find(item => item.id.toLowerCase() === existingHall.venue_id.toLowerCase());
    return {
      ...hall,
      hallName: existingHall.name,
      venueName: existingVenue?.name ?? t('locUnnamedVenue'),
    };
  }
  return {
    ...hall,
    hallName: t('locSelectedTitle'),
    venueName: t('locCatalogueTitle'),
  };
}

function isStepId(value: unknown): value is ActivityCreateStepId {
  return typeof value === 'string' && (ACTIVITY_CREATE_STEPS as readonly string[]).includes(value);
}

function hasAnyTime(hours: readonly (DayHours | undefined)[]): boolean {
  return hours.some(item => Boolean(item?.openTime || item?.closeTime));
}

function formatFileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// ---------- Small building blocks ----------

function StepIntro({ step, aside }: { step: ActivityCreateStepId; aside?: ReactNode }) {
  const { t, locale } = useWorkspaceMessages();
  const meta = workspaceCreateStepMeta(step, locale);
  const Icon = STEP_ICONS[step];
  return (
    <div className="activity-create-step-intro">
      <span className="activity-create-step-intro-icon" aria-hidden="true"><Icon size={15} /></span>
      <div className="activity-create-step-intro-text">
        {/* Title row: the heading and an optional status pill share one line, even on 360px phones. */}
        <div className="activity-create-step-intro-head">
          <h3>{meta.label}</h3>
          {aside && <div className="activity-create-step-intro-aside">{aside}</div>}
        </div>
        <p>{t(STEP_HINT_KEYS[step])}</p>
      </div>
    </div>
  );
}

function StepIssues({ messages }: { messages: readonly string[] }) {
  if (messages.length === 0) return null;
  return (
    <div className="activity-create-step-alert" role="alert">
      <AlertTriangle size={14} aria-hidden="true" />
      {messages.length === 1 ? (
        <p>{messages[0]}</p>
      ) : (
        <ul>{messages.map(message => <li key={message}>{message}</li>)}</ul>
      )}
    </div>
  );
}

function ReviewCard({ title, icon: Icon, hasIssue, editable, wide, onEdit, children }: {
  title: string;
  icon: LucideIcon;
  hasIssue: boolean;
  editable: boolean;
  wide?: boolean;
  onEdit: () => void;
  children: ReactNode;
}) {
  const { t } = useWorkspaceMessages();
  const titleId = useId();
  return (
    <section className="activity-review-card" aria-labelledby={titleId}
      data-status={hasIssue ? 'issue' : undefined} data-wide={wide ? '' : undefined}>
      <header className="activity-review-card-head">
        <span className="activity-review-card-icon" aria-hidden="true"><Icon size={14} /></span>
        <h4 id={titleId}>{title}</h4>
        {hasIssue && <span className="activity-pill" data-tone="danger">{t('actReviewPendingBadge')}</span>}
        {editable && (
          <Button variant="ghost" size="sm" scene="crisp" className="activity-review-edit"
            aria-label={t('actReviewEditAria', { title })} onClick={onEdit}>
            <Pencil size={12} aria-hidden="true" />{t('actReviewEditBtn')}
          </Button>
        )}
      </header>
      <div className="activity-review-card-body">{children}</div>
    </section>
  );
}

function HallTags({ halls }: { halls: readonly ResolvedSummaryHall[] }) {
  const { t } = useWorkspaceMessages();
  return (
    <ul className="activity-review-halls">
      {halls.map(hall => (
        <li key={hall.id} className="activity-review-hall">
          <span>{hall.venueName} · {hall.hallName}</span>
          {hall.isNew && <span className="activity-review-new">{t('actReviewNewTag')}</span>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Activity name input with the banner upload folded into it: an image button sits inside the
 * field, and the field itself accepts dropped or pasted images. Nothing extra renders until an
 * image has been cropped; then a compact 16:9 preview strip appears below. The preview object
 * URL is owned by the wizard so header, this strip and the review card share a single URL.
 */
function ActivityNameWithBanner({
  teamId, value, onChange, disabled, invalid, bannerFile, bannerCrop, previewUrl, onBannerFileChange, onBannerCropChange,
}: {
  teamId: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  invalid: boolean;
  bannerFile: File | null;
  bannerCrop: DualAspectBannerCrop | null;
  previewUrl: string | null;
  onBannerFileChange?: ((file: File | null) => void) | undefined;
  onBannerCropChange?: ((crop: DualAspectBannerCrop | null) => void) | undefined;
}) {
  const { t } = useWorkspaceMessages();
  const uploadEnabled = Boolean(onBannerFileChange);
  const picker = useEventBannerPicker({
    disabled: disabled || !uploadEnabled,
    onCropped: file => { onBannerFileChange?.(file); onBannerCropChange?.(null); },
    onDualCropped: onBannerCropChange
      ? ({ file, crop }) => { onBannerFileChange?.(file); onBannerCropChange(crop); }
      : undefined,
    previewTitle: value.trim() || t('actBannerPreviewFallback'),
  });
  const resetPicker = picker.reset;
  useEffect(() => { if (!bannerFile) resetPicker(); }, [bannerFile]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="activity-panel-field activity-create-name-field">
      <label htmlFor="activity-create-name">{t('actNameLabel')}</label>
      <div className="activity-name-upload" data-dragging={picker.dragging || undefined}
        {...(uploadEnabled ? { onPaste: picker.onPaste, ...picker.dropHandlers } : {})}>
        <input id="activity-create-name" type="text" required maxLength={200}
          placeholder={t('actNamePlaceholder')}
          value={value} disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={event => onChange(event.currentTarget.value)} />
        {uploadEnabled && (
          <button type="button" className="activity-name-upload-btn" data-active={bannerFile ? '' : undefined}
            disabled={disabled || picker.decoding}
            aria-label={bannerFile ? t('actBannerReplaceAria') : t('actBannerAddAria')}
            title={t('actBannerAddTitle')}
            onClick={picker.openPicker}>
            <ImagePlus size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {picker.error && <p className="activity-panel-alert" role="alert">{picker.error}</p>}
      {bannerFile && previewUrl && (
        <div className="activity-banner-staged">
          <EventBannerArt eventId={teamId || 'draft'} name={value || t('bannerFallbackEventName')} url={previewUrl} crop={bannerCrop}
            size="thumb" className="activity-banner-staged-thumb" />
          <span className="activity-banner-staged-text">
            <strong>{t('actBannerReadyTitle')}</strong>
            <small className="ui-num">
              {t('actBannerReadyMeta', { aspect: bannerCrop ? '16:9 ＋ 9:16' : '16:9', size: formatFileSize(bannerFile.size) })}
            </small>
          </span>
          <span className="activity-banner-staged-actions">
            {picker.hasSource && (
              <Button variant="ghost" size="sm" scene="crisp" disabled={disabled} onClick={picker.reopenCrop}>
                <Crop size={13} aria-hidden="true" />{t('teamRecropBtn')}
              </Button>
            )}
            <Button variant="ghost" size="sm" scene="crisp" disabled={disabled}
              onClick={() => { onBannerFileChange?.(null); onBannerCropChange?.(null); picker.reset(); }}>
              <Trash2 size={13} aria-hidden="true" />{t('commonRemove')}
            </Button>
          </span>
        </div>
      )}
      {picker.elements}
    </div>
  );
}

function PortalDefaultsEditor({ priorityMode, value, onChange, disabled, onExpiryInvalidChange }: {
  priorityMode: EventPriorityMode;
  value: ActivityInitialPortalDefaults;
  onChange: (v: ActivityInitialPortalDefaults) => void;
  disabled: boolean;
  onExpiryInvalidChange?: ((invalid: boolean) => void) | undefined;
}) {
  const { t, locale } = useWorkspaceMessages();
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

  // Report the local-only invalid state so the wizard step and review can block submission.
  const invalidCallbackRef = useRef(onExpiryInvalidChange);
  invalidCallbackRef.current = onExpiryInvalidChange;
  useEffect(() => { invalidCallbackRef.current?.(customDaysInvalid); }, [customDaysInvalid]);

  const allowedTiers = allowedPrioritiesForEventMode(priorityMode);
  const policy = value.fieldPolicy;
  const currentAllowed = policy.allowedPriorities ?? [...allowedTiers];
  const setPolicy = (patch: Partial<CustomerPortalFieldPolicy>) => {
    onChange({ ...value, fieldPolicy: { ...policy, ...patch } });
  };
  const togglePriorityTier = (tier: DemandPriority) => {
    const base = currentAllowed.filter(item => allowedTiers.includes(item));
    const nextSet = base.includes(tier) ? base.filter(item => item !== tier) : [...base, tier];
    if (nextSet.length === 0) return;
    const ordered = allowedTiers.filter(item => nextSet.includes(item));
    setPolicy({ allowedPriorities: ordered });
  };
  const configurableFields = ['referenceUnitPriceMinor', 'maxUnitPriceMinor', 'note', 'priority'] as const;
  const policyBodyId = `${baseId}-policy`;
  const priorityLabels = STANDARD_PRIORITY_DISPLAY_LABELS[locale];
  return (
    // Each group is its own fieldset so the disclosure switch (outside any fieldset) stays usable
    // for reviewing settings even while editing is disabled.
    <div className="activity-portal-form" role="group" aria-label={t('actPortalGroupAria')}>
      <fieldset disabled={disabled} className="activity-flat-section" aria-labelledby={`${baseId}-g1`}>
        <h4 className="activity-flat-title" id={`${baseId}-g1`}>{t('actPortalGroupAccessExpiry')}</h4>
        <div className="activity-inline-row">
          <span className="activity-row-text">
            <strong id={`${baseId}-access`}>{t('actPortalDefaultAccess')}</strong>
            <small>{t('actPortalDefaultAccessHelp')}</small>
          </span>
          <SegmentedControl<'editable' | 'read_only'> scene="crisp" size="sm" value={value.defaultAccessMode}
            aria-labelledby={`${baseId}-access`}
            onValueChange={mode => onChange({ ...value, defaultAccessMode: mode })} disabled={disabled}>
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
            onValueChange={handleChoiceChange} disabled={disabled}>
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
                value={customDaysText} disabled={disabled} placeholder="1–365"
                aria-invalid={customDaysInvalid || undefined}
                onChange={event => handleCustomDaysChange(event.currentTarget.value)} />
              <span aria-hidden="true">{t('actPortalDaysUnit')}</span>
            </div>
            {customDaysInvalid && (
              <small className="activity-panel-help" role="alert">{t('actPortalCustomDaysAlert')}</small>
            )}
          </div>
        )}
      </fieldset>

      <fieldset disabled={disabled} className="activity-flat-section" aria-labelledby={`${baseId}-g2`}>
        <h4 className="activity-flat-title" id={`${baseId}-g2`}>{t('actPortalGroupSyncCutoff')}</h4>
        <div className="activity-policy-rows">
          <ActivitySwitchRow title={t('actPortalRealtimeTitle')}
            description={t('actPortalRealtimeDesc')}
            checked={value.allowRealtimeImport} disabled={disabled}
            onCheckedChange={checked => onChange({ ...value, allowRealtimeImport: checked })} />
          <ActivitySwitchRow title={t('actPortalCutoffTitle')}
            description={t('actPortalCutoffDesc')}
            checked={value.cutoffLocked} disabled={disabled}
            onCheckedChange={checked => onChange({ ...value, cutoffLocked: checked })} />
        </div>
      </fieldset>

      <div className="activity-flat-section">
        <div className="activity-flat-head">
          <span className="activity-row-text">
            <strong className="activity-flat-title" id={`${baseId}-g3`}>{t('actPortalGroupFieldPolicy')}</strong>
            <small>{workspaceSummarizePortalPriority(priorityMode, policy, null, locale)}</small>
          </span>
          <label className="activity-switch-inline">
            <span>{t('actPortalExpandFields')}</span>
            <ActivitySwitch checked={policyExpanded} onCheckedChange={setPolicyExpanded}
              aria-controls={policyExpanded ? policyBodyId : undefined} />
          </label>
        </div>
        {policyExpanded && (
          <fieldset disabled={disabled} className="activity-policy-rows" id={policyBodyId}
            aria-labelledby={`${baseId}-g3`}>
            <ActivitySwitchRow title={t('actPortalAllowAdd')} checked={policy.allowAdd} disabled={disabled}
              onCheckedChange={checked => setPolicy({ allowAdd: checked })} />
            <ActivitySwitchRow title={t('actPortalAllowRemove')} checked={policy.allowRemove} disabled={disabled}
              onCheckedChange={checked => setPolicy({ allowRemove: checked })} />
            {configurableFields.map(field => (
              <div className="activity-policy-row" key={field} data-mode={policy[field]}>
                <span className="activity-row-text">
                  <strong id={`${baseId}-field-${field}`}>{t(CONFIG_FIELD_KEYS[field])}</strong>
                </span>
                <SegmentedControl<CustomerPortalFieldMode> scene="crisp" size="sm" value={policy[field]}
                  aria-labelledby={`${baseId}-field-${field}`}
                  onValueChange={mode => setPolicy({ [field]: mode } as Partial<CustomerPortalFieldPolicy>)}
                  disabled={disabled}>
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
                      <button type="button" key={tier} className="activity-priority-pill"
                        aria-pressed={active} disabled={disabled}
                        onClick={() => togglePriorityTier(tier)}>
                        {priorityLabels[tier]}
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

// ---------- Wizard ----------

export default function ActivityCreatePanel(props: ActivityCreatePanelProps) {
  const { t, locale } = useWorkspaceMessages();
  const {
    open, onOpenChange, teamName,
    client, userId, teamId,
    busy, creating, pendingEvent,
    eventName, onEventNameChange,
    officialUrl = '', onOfficialUrlChange,
    bannerFile = null, onBannerFileChange,
    bannerCrop = null, onBannerCropChange,
    initialStatus, onInitialStatusChange,
    priorityMode, onPriorityModeChange,
    portalDefaults, onPortalDefaultsChange,
    passphrase, onPassphraseChange,
    dates, onDatesChange, hours, onHoursChange,
    locations, onLocationsChange,
    memberIds, onMemberIdsChange,
    roster, onReloadRoster,
    hasDraft = false, onResetDraft,
    error, onSubmit, onCancel,
  } = props;

  const settingsDisabled = busy || Boolean(pendingEvent);
  /** Every draft-editing control is read-only while busy, creating, or recovering a pending attempt. */
  const editLocked = settingsDisabled || creating;
  const members = roster?.members ?? [];
  const configurePassphrase = !pendingEvent || pendingEvent.input.configurePassphrase === true;

  const [activeStep, setActiveStep] = useState<ActivityCreateStepId>(() => (pendingEvent ? 'review' : 'basics'));
  const [attemptedSteps, setAttemptedSteps] = useState<StepFlags>({});
  const [visitedSteps, setVisitedSteps] = useState<StepFlags>({});
  const [confirmReset, setConfirmReset] = useState(false);
  const [timesEnabled, setTimesEnabled] = useState(() => hasAnyTime(hours));
  const [catalog, setCatalog] = useState<MapCatalog>();
  const [portalExpiryInvalid, setPortalExpiryInvalid] = useState(false);
  const [passphraseClearedNotice, setPassphraseClearedNotice] = useState(false);
  /** Bumped by「清空草稿」to remount the banner picker and portal editor with fresh local state. */
  const [resetSignal, setResetSignal] = useState(0);
  const [bannerPreviewUrl, setBannerPreviewUrl] = useState<string | null>(null);
  // Hours the user had before switching times OFF, so flipping back ON restores them.
  const stashedHours = useRef<(DayHours | undefined)[] | null>(null);
  const panelsRef = useRef<HTMLDivElement>(null);
  const timesNoteId = useId();
  const priorityLabelId = useId();

  const scrollToTop = () => {
    const body = panelsRef.current?.closest('.activity-create-scroll');
    if (body) body.scrollTop = 0;
  };

  // Single shared object URL for the staged banner (header thumb, step 1 strip, review card).
  useEffect(() => {
    if (!bannerFile) { setBannerPreviewUrl(null); return; }
    const url = URL.createObjectURL(bannerFile);
    setBannerPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [bannerFile]);

  // Dialog open transitions: fresh drafts restart at step 1, pending attempts land on the review.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      if (pendingEvent) {
        setActiveStep('review');
      } else if (!hasDraft) {
        setActiveStep('basics');
        setAttemptedSteps({});
        setVisitedSteps({ basics: true });
        setPassphraseClearedNotice(false);
      } else {
        setActiveStep(prev => (isStepId(prev) ? prev : 'basics'));
      }
      setConfirmReset(false);
    }
    wasOpen.current = open;
  }, [open, pendingEvent, hasDraft]);

  // A newly pending attempt (e.g. an interrupted submit) jumps straight to the review.
  const pendingId = pendingEvent?.id ?? null;
  const lastPendingId = useRef(pendingId);
  useEffect(() => {
    if (pendingId && pendingId !== lastPendingId.current && open) setActiveStep('review');
    lastPendingId.current = pendingId;
  }, [pendingId, open]);

  // Switching team invalidates catalogue and step progress.
  const lastTeamId = useRef(teamId);
  useEffect(() => {
    if (lastTeamId.current === teamId) return;
    lastTeamId.current = teamId;
    setCatalog(undefined);
    setActiveStep(pendingEvent ? 'review' : 'basics');
    setAttemptedSteps({});
    setVisitedSteps({});
    setConfirmReset(false);
    setPassphraseClearedNotice(false);
  }, [teamId, pendingEvent]);

  useEffect(() => {
    if (passphrase.trim() || pendingEvent) setPassphraseClearedNotice(false);
  }, [passphrase, pendingEvent]);

  // Inline reset confirmation never survives a close or a cleared draft.
  useEffect(() => {
    if (!open || !hasDraft) setConfirmReset(false);
  }, [open, hasDraft]);

  useEffect(() => {
    setVisitedSteps(prev => (prev[activeStep] ? prev : { ...prev, [activeStep]: true }));
    scrollToTop();
  }, [activeStep]); // eslint-disable-line react-hooks/exhaustive-deps

  // Times switch follows the data: recovered / restored hours turn it on; a fully cleared draft turns it off.
  useEffect(() => {
    if (hasAnyTime(hours)) setTimesEnabled(true);
  }, [hours]);
  const blankSchedule = dates.length === 1 && !dates[0] && hours.length === 0;
  const wasBlankSchedule = useRef(blankSchedule);
  useEffect(() => {
    if (blankSchedule && !wasBlankSchedule.current && !hasDraft) {
      setTimesEnabled(false);
      stashedHours.current = null;
    }
    wasBlankSchedule.current = blankSchedule;
  }, [blankSchedule, hasDraft]);

  const evaluation = useMemo(() => evaluateActivityCreateWizard({
    eventName,
    officialUrl,
    initialStatus,
    bannerFile,
    dates,
    hours,
    locations,
    priorityMode,
    portalDefaults,
    portalExpiryInvalid,
    passphrase,
    memberIds,
    rosterLoaded: Boolean(roster?.members),
    rosterError: roster?.error,
    pendingEvent,
  }), [eventName, officialUrl, initialStatus, bannerFile, dates, hours, locations, priorityMode, portalDefaults,
    portalExpiryInvalid, passphrase, memberIds, roster, pendingEvent]);
  const officialUrlInvalid = Boolean(officialUrl.trim()) && !isValidEventOfficialUrl(officialUrl);

  const scheduleSummary = useMemo(
    () => summarizeActivitySchedule(dates, hours, initialStatus),
    [dates, hours, initialStatus],
  );
  const locationsSummary = useMemo(() => {
    const raw = summarizeActivityLocations(dates, locations, catalog);
    return {
      ...raw,
      sharedHalls: raw.sharedHalls.map(hall => localizeSummaryHall(hall, locations, catalog, t)),
      byDay: raw.byDay.map(day => ({
        ...day,
        halls: day.halls.map(hall => localizeSummaryHall(hall, locations, catalog, t)),
      })),
    };
  }, [dates, locations, catalog, t]);
  const portalSummary = useMemo(
    () => workspaceSummarizePortalDefaults(priorityMode, portalDefaults, locale),
    [priorityMode, portalDefaults, locale],
  );
  const lockedMemberIds = pendingEvent?.input.memberIds;
  const membersSummary = useMemo(() => {
    const raw = summarizeActivityMembers({
      memberIds: pendingEvent ? (lockedMemberIds ?? []) : memberIds,
      rosterMembers: roster?.members,
      passphrase,
      pendingEvent,
    });
    let headline: string;
    if (raw.selectedCount === 0) {
      headline = t('actSumMembersCreatorOnly');
    } else if (raw.selectedNames.length > 0) {
      const preview = raw.selectedNames.slice(0, 4).join('、');
      headline = raw.selectedNames.length < raw.selectedCount || raw.selectedNames.length > 4
        ? t('actSumMembersPreviewMore', { preview, count: raw.selectedCount })
        : t('actSumMembersPreviewAll', { preview, count: raw.selectedCount });
    } else {
      headline = t('actSumMembersSelectedCount', { count: raw.selectedCount });
    }
    let passphraseLabel: string;
    if (pendingEvent) {
      if (pendingEvent.input.configurePassphrase) {
        passphraseLabel = passphrase.trim()
          ? t('actSumPassphrasePendingRefilled')
          : t('actSumPassphrasePendingBlank');
      } else {
        passphraseLabel = t('actSumPassphraseUnset');
      }
    } else if (passphrase.trim()) {
      passphraseLabel = t('actSumPassphraseConfigured');
    } else {
      passphraseLabel = t('actSumPassphraseLater');
    }
    return { ...raw, headline, passphraseLabel };
  }, [pendingEvent, lockedMemberIds, memberIds, roster, passphrase, t]);

  const localizedStepIssues = useMemo(() => ({
    basics: evaluation.stepIssues.basics.map(msg => localizeWizardIssue(msg, t)),
    schedule: evaluation.stepIssues.schedule.map(msg => localizeWizardIssue(msg, t)),
    locations: evaluation.stepIssues.locations.map(msg => localizeWizardIssue(msg, t)),
    portal: evaluation.stepIssues.portal.map(msg => localizeWizardIssue(msg, t)),
    members: evaluation.stepIssues.members.map(msg => localizeWizardIssue(msg, t)),
  }), [evaluation.stepIssues, t]);

  const activeMeta = { ...activityCreateStepMeta(activeStep), ...workspaceCreateStepMeta(activeStep, locale) };
  const prevStep = previousActivityCreateStep(activeStep);
  const statusMatchesPlan = scheduleSummary.effectiveStatus === initialStatus;
  const effectiveStatusLabel = workspaceActivityStatusLabel(scheduleSummary.effectiveStatus, locale);
  const effectiveStatusText = statusMatchesPlan
    ? t('actStatusMatchesPlan')
    : t('actStatusWillBecome', { label: effectiveStatusLabel });

  // ---------- Navigation ----------

  function goToStep(step: ActivityCreateStepId) {
    setActiveStep(step);
  }

  function markAttempted(step: ActivityCreateStepId) {
    setAttemptedSteps(prev => (prev[step] ? prev : { ...prev, [step]: true }));
  }

  function handleNextStep() {
    if (activeStep === 'review') return;
    if (!pendingEvent && evaluation.stepIssues[activeStep].length > 0) {
      markAttempted(activeStep);
      scrollToTop();
      return;
    }
    const next = nextActivityCreateStep(activeStep);
    if (next) goToStep(next);
  }

  function handleOpenChange(next: boolean) {
    if (next) { onOpenChange(true); return; }
    if (creating) return;
    if (!pendingEvent && passphrase.trim()) setPassphraseClearedNotice(true);
    onCancel();
    onOpenChange(false);
  }

  function confirmResetDraft() {
    onResetDraft?.();
    stashedHours.current = null;
    setTimesEnabled(false);
    setPortalExpiryInvalid(false);
    setPassphraseClearedNotice(false);
    setResetSignal(value => value + 1);
    setAttemptedSteps({});
    setVisitedSteps({ basics: true });
    setActiveStep('basics');
    setConfirmReset(false);
  }

  function showIssues(step: EditableStep): boolean {
    return evaluation.stepIssues[step].length > 0
      && Boolean(attemptedSteps[step] || evaluation.stepStatuses[step] === 'error');
  }

  function badgeStatus(step: ActivityCreateStepId): BadgeStatus {
    if (step === 'review') return 'idle';
    const status = evaluation.stepStatuses[step];
    const seen = Boolean(visitedSteps[step] || attemptedSteps[step]);
    if (status === 'error' && (seen || pendingEvent)) return 'error';
    if (status === 'incomplete' && attemptedSteps[step]) return 'warn';
    if (status === 'complete' && (REQUIRED_STEPS.has(step) || seen || pendingEvent)) return 'complete';
    return 'idle';
  }

  // ---------- Schedule editing ----------

  /** Hours array index-aligned with `dates` (undefined entries keep inheriting day 1). */
  function alignedHours(): (DayHours | undefined)[] {
    return dates.map((_, index) => hours[index]);
  }

  function updateDate(index: number, value: string) {
    if (dates[index] === value) return;
    onDatesChange(dates.map((day, dayIndex) => (dayIndex === index ? value : day)));
  }

  function updateDayHours(index: number, patch: Partial<DayHours>) {
    const next = alignedHours();
    next[index] = { ...draftDayHours(hours, index), ...patch };
    onHoursChange(next);
  }

  function addDay() {
    if (editLocked || dates.length >= maxEventDays) return;
    const next = appendWizardScheduleDay(dates, hours, stashedHours.current);
    stashedHours.current = next.stashedHours;
    onDatesChange(next.dates);
    onHoursChange(timesEnabled ? next.hours : []);
  }

  function removeDay(index: number) {
    if (editLocked || dates.length <= 1) return;
    const next = removeWizardScheduleDay(dates, hours, index, stashedHours.current);
    stashedHours.current = next.stashedHours;
    onDatesChange(next.dates);
    onHoursChange(timesEnabled ? next.hours : []);
  }

  function toggleTimes(next: boolean) {
    if (next === timesEnabled) return;
    if (!next) {
      stashedHours.current = alignedHours();
      onHoursChange([]);
    } else if (stashedHours.current) {
      const stash = stashedHours.current;
      onHoursChange(dates.map((_, index) => stash[index]));
      stashedHours.current = null;
    }
    setTimesEnabled(next);
  }

  // ---------- Members ----------

  const selectableCap = Math.min(members.length, MAX_INITIAL_EVENT_MEMBERS);
  const allMembersChecked = members.length > 0 && (
    members.length <= MAX_INITIAL_EVENT_MEMBERS
      ? members.every(member => memberIds.includes(member.userId))
      : memberIds.length >= MAX_INITIAL_EVENT_MEMBERS
  );
  const toggleMember = (id: string, checked: boolean) => {
    if (checked) {
      if (!memberIds.includes(id)) onMemberIdsChange([...memberIds, id]);
    } else {
      onMemberIdsChange(memberIds.filter(value => value !== id));
    }
  };
  const memberStepMessages = localizedStepIssues.members.filter(message => message !== roster?.error);

  const issueGroups = EDITABLE_STEPS
    .map(step => ({ step, messages: localizedStepIssues[step] }))
    .filter(group => group.messages.length > 0);
  const canResetDraft = Boolean(!pendingEvent && hasDraft && onResetDraft);

  // ---------- Render ----------

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal>
      <DialogContent size="xl" scene="crisp" scrollable fixedHeight showClose={!creating}
        closeLabel={pendingEvent ? t('actCloseVerifyLater') : t('actCloseSaveDraft')}>
        <DialogCompactHeader className="activity-modal-compact-header activity-create-header"
          data-has-reset={canResetDraft ? '' : undefined}>
          <div className="activity-modal-header">
            {bannerPreviewUrl
              ? <EventBannerArt eventId={teamId || 'draft'} name={eventName || t('bannerFallbackEventName')} url={bannerPreviewUrl} crop={bannerCrop} size="mini" className="activity-modal-banner-thumb" />
              : <div className="activity-modal-icon" aria-hidden="true"><CalendarPlus size={18} /></div>}
            <div className="activity-modal-head-text">
              <div className="activity-modal-head-top">
                {teamName && <span className="activity-create-team">{teamName}</span>}
                {pendingEvent
                  ? <span className="activity-pill" data-tone="warn">{t('actPillPendingVerify')}</span>
                  : hasDraft && <span className="activity-pill" data-tone="info">{t('actPillDraftSaved')}</span>}
                <span className="activity-modal-head-meta ui-num">
                  {t('actProgressMeta', { completed: evaluation.completedEditableSteps })}
                </span>
              </div>
              <DialogTitle className="activity-modal-head-title">
                {pendingEvent ? t('actTitleVerifyLast') : t('dirNewEvent')}
              </DialogTitle>
              <DialogDescription className="activity-modal-head-desc">{activeMeta.description}</DialogDescription>
            </div>
          </div>
          {canResetDraft && (
            <div className="activity-create-head-actions" data-confirming={confirmReset ? '' : undefined}
              role="group" aria-label={t('actDraftActionsAria')}>
              {confirmReset ? (
                <>
                  <Button variant="ghost" size="sm" scene="crisp" className="activity-create-reset-confirm"
                    disabled={creating} onClick={confirmResetDraft}>
                    <Trash2 size={12} aria-hidden="true" />{t('actConfirmClearDraft')}
                  </Button>
                  <Button variant="ghost" size="sm" scene="crisp" className="activity-create-reset-cancel"
                    onClick={() => setConfirmReset(false)}>
                    {t('actKeepDraft')}
                  </Button>
                </>
              ) : (
                <button type="button" className="activity-create-icon-action"
                  disabled={busy || creating}
                  aria-label={t('actClearDraftLabel')} title={t('actClearDraftLabel')}
                  onClick={() => setConfirmReset(true)}>
                  <RotateCcw size={15} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </DialogCompactHeader>

        {/* All panels stay mounted (keepMounted) so the map catalogue loads once and the banner
            picker keeps its decoded source while moving between steps. */}
        <Tabs value={activeStep} onValueChange={value => { if (isStepId(value)) goToStep(value); }}
          className="flex min-h-0 flex-1 flex-col">
          <DialogTabsBar className="activity-modal-tabs activity-create-tabs-bar">
            <div className="activity-modal-tabs-scroll">
              <TabsList variant="underline" className="border-b-0 activity-create-tabs-list" aria-label={t('actStepsTabsAria')}>
                {ACTIVITY_CREATE_STEP_METAS.map(step => {
                  const status = badgeStatus(step.id);
                  const stepMeta = workspaceCreateStepMeta(step.id, locale);
                  return (
                    <TabsTrigger key={step.id} value={step.id} disabled={false} className="activity-create-step-tab">
                      <span className="activity-create-step-badge" data-status={status} aria-hidden="true">
                        {status === 'complete'
                          ? <Check size={11} strokeWidth={3} />
                          : <span className="ui-num">{step.index}</span>}
                      </span>
                      <span className="activity-create-step-label">{stepMeta.shortLabel}</span>
                      {status === 'complete' && <span className="activity-create-sr">{t('actStepSrComplete')}</span>}
                      {(status === 'error' || status === 'warn') && <span className="activity-create-sr">{t('actStepSrNeedsFix')}</span>}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </div>
          </DialogTabsBar>

          <DialogScrollBody hideScrollbar className="activity-modal-scroll activity-create-scroll">
            <div ref={panelsRef} className="activity-create-panels">
              {/* Step 1 — basics */}
              <TabsContent keepMounted value="basics" className="mt-0">
                <div className="activity-create-step">
                  <StepIntro step="basics" />
                  {showIssues('basics') && <StepIssues messages={localizedStepIssues.basics} />}
                  <ActivityNameWithBanner key={`banner-${resetSignal}`}
                    teamId={teamId}
                    value={eventName} onChange={onEventNameChange} disabled={editLocked}
                    invalid={showIssues('basics') && !eventName.trim()}
                    bannerFile={bannerFile} bannerCrop={bannerCrop} previewUrl={bannerPreviewUrl}
                    onBannerFileChange={onBannerFileChange} onBannerCropChange={onBannerCropChange} />

                  {onOfficialUrlChange && (
                    <div className="activity-panel-field">
                      <label htmlFor="activity-create-official-url">{t('actOfficialUrlLabel')}</label>
                      <input
                        id="activity-create-official-url"
                        type="url"
                        maxLength={1000}
                        placeholder="https://example.com/"
                        value={officialUrl}
                        disabled={editLocked}
                        aria-invalid={officialUrlInvalid || undefined}
                        onChange={event => onOfficialUrlChange(event.currentTarget.value)}
                      />
                      <p className="activity-panel-help">{t('actOfficialUrlCreateHelp')}</p>
                    </div>
                  )}

                  <div className="activity-panel-field">
                    <span className="activity-panel-label" id={`${priorityLabelId}-status`}>{t('actInitialStatusLabel')}</span>
                    <div className="activity-create-status-cards" role="group" aria-labelledby={`${priorityLabelId}-status`}>
                      {STATUS_OPTION_SPECS.map(option => {
                        const selected = initialStatus === option.value;
                        return (
                          <button type="button" key={option.value} className="activity-create-status-card"
                            aria-pressed={selected} disabled={editLocked}
                            onClick={() => onInitialStatusChange(option.value)}>
                            <span className="activity-create-status-card-head">
                              <span className="activity-create-status-radio" aria-hidden="true">
                                {selected && <Check size={11} strokeWidth={3} />}
                              </span>
                              <strong>{t(option.titleKey)}</strong>
                              <span className="activity-pill" data-tone={option.tone}>{t(option.badgeKey)}</span>
                            </span>
                            <small>{workspaceActivityStatusDesc(option.value, locale)}</small>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </TabsContent>

              {/* Step 2 — schedule */}
              <TabsContent keepMounted value="schedule" className="mt-0">
                <div className="activity-create-step">
                  <StepIntro step="schedule" />
                  {showIssues('schedule') && <StepIssues messages={localizedStepIssues.schedule} />}
                  <div className="activity-create-toolbar">
                    <div className="activity-title-row-main">
                      <h4 className="activity-create-block-title">{t('actScheduleBlockTitle')}</h4>
                      <span className="activity-pill ui-num">{t('actScheduleTotalDays', { count: dates.length })}</span>
                    </div>
                    <div className="activity-title-row-actions">
                      <label className="activity-switch-inline">
                        <span>{t('actScheduleToggleTimes')}</span>
                        <ActivitySwitch checked={timesEnabled} onCheckedChange={toggleTimes} disabled={editLocked}
                          aria-describedby={timesEnabled ? timesNoteId : undefined} />
                      </label>
                      <Button variant="secondary" size="sm" scene="crisp"
                        disabled={editLocked || dates.length >= maxEventDays}
                        onClick={addDay}>
                        <Plus size={13} aria-hidden="true" />{t('actScheduleAddDay')}
                      </Button>
                    </div>
                  </div>

                  <p className="activity-create-flow-note">
                    <ArrowRight size={12} aria-hidden="true" />
                    {t('actScheduleTip')}
                  </p>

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
                            aria-invalid={(showIssues('schedule') && !date) || undefined}
                            min={dates[index - 1] || undefined} value={date} disabled={editLocked}
                            onInput={event => updateDate(index, event.currentTarget.value)}
                            onChange={event => updateDate(index, event.currentTarget.value)} />
                          {timesEnabled && (
                            <>
                              <div className="activity-schedule-cell activity-schedule-cell--open">
                                <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleStartShort')}</span>
                                <input type="time" className="activity-schedule-input ui-num"
                                  aria-label={t('actScheduleStartAria', { day: dayLabel })}
                                  value={dayHours.openTime} disabled={editLocked}
                                  onInput={event => updateDayHours(index, { openTime: event.currentTarget.value })}
                                  onChange={event => updateDayHours(index, { openTime: event.currentTarget.value })} />
                              </div>
                              <div className="activity-schedule-cell activity-schedule-cell--close">
                                <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleEndShort')}</span>
                                <input type="time" className="activity-schedule-input ui-num"
                                  aria-label={t('actScheduleEndAria', { day: dayLabel })}
                                  value={dayHours.closeTime} disabled={editLocked}
                                  onInput={event => updateDayHours(index, { closeTime: event.currentTarget.value })}
                                  onChange={event => updateDayHours(index, { closeTime: event.currentTarget.value })} />
                                {overnight && <span className="activity-schedule-overnight">{t('actScheduleOvernight')}</span>}
                              </div>
                            </>
                          )}
                          <button type="button" className="activity-icon-button"
                            aria-label={t('actScheduleRemoveDayAria', { day: dayLabel })}
                            title={t('actScheduleRemoveDayAria', { day: dayLabel })}
                            disabled={editLocked || dates.length <= 1}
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

                  <div className="activity-lifecycle-bar activity-create-lifecycle" role="group" aria-label={t('actLifecyclePreviewAria')}>
                    <div className="activity-create-lifecycle-head">
                      <h4 className="activity-lifecycle-bar-title"><CalendarClock size={14} aria-hidden="true" />{t('actLifecyclePreviewAria')}</h4>
                      <span className="activity-pill" data-tone={statusMatchesPlan ? 'ok' : 'warn'}>{effectiveStatusText}</span>
                    </div>
                    <div className="activity-lifecycle-cells">
                      <div className="activity-lifecycle-cell">
                        <span>{t('actLifecycleStartJst')}</span>
                        <strong className="ui-num">{workspaceFormatTokyoDateTime(scheduleSummary.bounds.startsAt, locale)}</strong>
                        <small>{t('actLifecycleAutoActive')}</small>
                      </div>
                      <div className="activity-lifecycle-cell">
                        <span>{t('actLifecycleEndJst')}</span>
                        <strong className="ui-num">{workspaceFormatTokyoDateTime(scheduleSummary.bounds.endsAt, locale)}</strong>
                        <small>{t('actLifecycleAutoClosed')}</small>
                      </div>
                    </div>
                    <p className="activity-lifecycle-note">{t('actLifecycleAutoNote')}</p>
                  </div>
                </div>
              </TabsContent>

              {/* Step 3 — locations */}
              <TabsContent keepMounted value="locations" className="mt-0">
                <div className="activity-create-step">
                  <StepIntro step="locations" aside={(
                    <span className="activity-pill ui-num" data-tone={locationsSummary.totalUniqueHalls > 0 ? 'ok' : 'warn'}>
                      {locationsSummary.totalUniqueHalls > 0
                        ? t('actLocationsSelectedCount', { count: locationsSummary.totalUniqueHalls })
                        : t('actLocationsNeedOne')}
                    </span>
                  )} />
                  {showIssues('locations') && <StepIssues messages={localizedStepIssues.locations} />}
                  {validEventDates(dates) && (
                    <div className="activity-create-context" role="group" aria-label={t('actLocationsContextAria')}>
                      {/* Title row keeps 「修改日程」 on the right of 「举办日程」 at every width. */}
                      <div className="activity-create-context-head">
                        <span className="activity-create-context-icon" aria-hidden="true"><CalendarClock size={14} /></span>
                        <strong className="ui-num">{locale === 'zh-CN' ? `举办日程 · 共 ${scheduleSummary.dayCount} 天` : t('actLocationsScheduleSummary', { count: scheduleSummary.dayCount })}</strong>
                        <Button variant="ghost" size="sm" scene="crisp" className="activity-create-context-edit"
                          onClick={() => goToStep('schedule')}>
                          <Pencil size={12} aria-hidden="true" />{t('actLocationsEditSchedule')}
                        </Button>
                      </div>
                      <ul className="activity-create-context-days">
                        {scheduleSummary.days.map(day => (
                          <li key={day.dayNumber} className="ui-num">
                            {t('actLocationsDayItem', {
                              number: day.dayNumber,
                              date: dates[day.dayNumber - 1]?.trim() || t('actReviewNoDateSelected'),
                            })}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {!validEventDates(dates) && (
                    <div className="activity-create-inline-note" data-tone="warn">
                      <Info size={14} aria-hidden="true" />
                      <p>{t('actLocationsNeedDatesPrompt')}</p>
                      <Button variant="secondary" size="sm" scene="crisp" onClick={() => goToStep('schedule')}>
                        {t('actLocationsGoFillDates')}
                      </Button>
                    </div>
                  )}
                  <ActivityLocationFields client={client} userId={userId} teamId={teamId}
                    dates={dates} value={locations} disabled={editLocked}
                    onChange={onLocationsChange} onCatalogLoaded={setCatalog} />
                  <p className="activity-create-hint">
                    <Info size={13} aria-hidden="true" />
                    {t('actLocationsMapTip')}
                  </p>
                </div>
              </TabsContent>

              {/* Step 4 — portal & priority */}
              <TabsContent keepMounted value="portal" className="mt-0">
                <div className="activity-create-step">
                  <StepIntro step="portal" />
                  {showIssues('portal') && <StepIssues messages={localizedStepIssues.portal} />}
                  <div className="activity-panel-field">
                    <span className="activity-panel-label" id={`${priorityLabelId}-priority`}>{t('actPriorityModeLabel')}</span>
                    <SegmentedControl<EventPriorityMode> scene="crisp" size="sm" value={priorityMode}
                      aria-labelledby={`${priorityLabelId}-priority`}
                      onValueChange={onPriorityModeChange} disabled={editLocked}>
                      <SegmentedControlItem value="five_tier">{t('actPriorityFiveTier')}</SegmentedControlItem>
                      <SegmentedControlItem value="three_tier">{t('actPriorityThreeTier')}</SegmentedControlItem>
                      <SegmentedControlItem value="off">{t('actPriorityOff')}</SegmentedControlItem>
                    </SegmentedControl>
                    <p className="activity-panel-help">{workspacePriorityModeDesc(priorityMode, locale)}</p>
                  </div>
                  <div className="activity-create-divider" role="separator" />
                  <PortalDefaultsEditor key={`portal-${resetSignal}`} priorityMode={priorityMode} value={portalDefaults}
                    onChange={onPortalDefaultsChange} disabled={editLocked}
                    onExpiryInvalidChange={setPortalExpiryInvalid} />
                </div>
              </TabsContent>

              {/* Step 5 — members & passphrase */}
              <TabsContent keepMounted value="members" className="mt-0">
                <div className="activity-create-step">
                  <StepIntro step="members" />
                  {showIssues('members') && memberStepMessages.length > 0 && <StepIssues messages={memberStepMessages} />}
                  <section className="activity-create-block" aria-label={t('actEventPassphraseHeading')}>
                    <h4 className="activity-create-block-title"><KeyRound size={14} aria-hidden="true" />{t('actEventPassphraseHeading')}</h4>
                    {passphraseClearedNotice && !pendingEvent && (
                      <div className="activity-create-inline-note" data-tone="warn" role="status">
                        <Info size={14} aria-hidden="true" />
                        <p>{t('actPassphraseClearedWarn')}</p>
                      </div>
                    )}
                    {configurePassphrase ? (
                      <ActivityCreationPassphraseField value={passphrase} pending={Boolean(pendingEvent)}
                        disabled={busy || creating} onChange={onPassphraseChange} />
                    ) : (
                      <p className="activity-panel-help">{t('actPassphraseRetryUnset')}</p>
                    )}
                  </section>
                  <div className="activity-create-divider" role="separator" />
                  <section className="activity-create-block" aria-label={t('actParticipantsAria')}>
                    {!pendingEvent ? (
                      <>
                        <div className="activity-member-toolbar">
                          <Users size={14} aria-hidden="true" />
                          <span className="activity-panel-label" style={{ margin: 0 }}>
                            {t('actTeamMembersCount', { count: members.length })}
                          </span>
                          {members.length > 1 && (
                            <>
                              <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating || allMembersChecked}
                                onClick={() => onMemberIdsChange(members.slice(0, selectableCap).map(m => m.userId))}>
                                <Check size={13} aria-hidden="true" />
                                {members.length > MAX_INITIAL_EVENT_MEMBERS
                                  ? t('actSelectFirstMembers', { max: MAX_INITIAL_EVENT_MEMBERS })
                                  : t('actSelectAllMembers')}
                              </Button>
                              <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating || memberIds.length === 0}
                                onClick={() => onMemberIdsChange([])}>
                                <X size={13} aria-hidden="true" />{t('commonClear')}
                              </Button>
                            </>
                          )}
                          <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating}
                            onClick={onReloadRoster}>{t('actRefreshRoster')}</Button>
                        </div>
                        {roster?.error && <p className="activity-panel-alert" role="alert">{roster.error}</p>}
                        {members.length === 0 ? (
                          <p className="activity-panel-help">
                            {roster?.members ? t('actNoOtherTeamMembers') : t('actLoadingTeamRoster')}
                          </p>
                        ) : (
                          <ul className="activity-member-list">
                            {members.map(member => (
                              <li key={member.userId}>
                                <label className="activity-member-item">
                                  <input type="checkbox" checked={memberIds.includes(member.userId)}
                                    disabled={busy || creating}
                                    onChange={event => toggleMember(member.userId, event.currentTarget.checked)} />
                                  <strong>{member.displayName}</strong>
                                  <small>{t('roleEventPrefix', { role: workspaceEventRoleLabel(initialEventRole(member.role), locale) })}</small>
                                </label>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    ) : (
                      <div className="activity-create-locked-card">
                        <Lock size={15} aria-hidden="true" />
                        <div>
                          <strong className="ui-num">{t('actLockedInitialMembers', { count: lockedMemberIds?.length ?? 0 })}</strong>
                          {membersSummary.selectedNames.length > 0 && <p>{membersSummary.selectedNames.join('、')}</p>}
                          <small>{t('actLockedMembersHelp')}</small>
                        </div>
                      </div>
                    )}
                  </section>
                </div>
              </TabsContent>

              {/* Step 6 — review */}
              <TabsContent keepMounted value="review" className="mt-0">
                <div className="activity-create-step">
                  <StepIntro step="review" />
                  {pendingEvent && (
                    <div className="activity-panel-recovery activity-create-recovery" role="status">
                      <AlertTriangle size={15} aria-hidden="true" />
                      <p>{t('actPendingReviewBanner')}</p>
                    </div>
                  )}
                  {pendingEvent && pendingEvent.input.configurePassphrase === true && (
                    <div className="activity-create-focus-card">
                      <ActivityCreationPassphraseField value={passphrase} pending
                        disabled={busy || creating} onChange={onPassphraseChange} />
                      {showIssues('members') && <StepIssues messages={localizedStepIssues.members} />}
                    </div>
                  )}
                  {!pendingEvent && issueGroups.length > 0 && (
                    <div className="activity-create-checklist" role="group" aria-label={t('actChecklistAria')}>
                      <div className="activity-create-checklist-head">
                        <AlertTriangle size={14} aria-hidden="true" />
                        <strong className="ui-num">{t('actChecklistHeading', { count: evaluation.issues.length })}</strong>
                        <small>{t('actChecklistSub')}</small>
                      </div>
                      <ul>
                        {issueGroups.map(group => (
                          <li key={group.step} className="activity-create-checklist-row">
                            <span className="activity-create-checklist-step">{workspaceCreateStepMeta(group.step, locale).label}</span>
                            <span className="activity-create-checklist-msgs">
                              {group.messages.map(message => <span key={message}>{message}</span>)}
                            </span>
                            <Button variant="ghost" size="sm" scene="crisp" className="activity-create-checklist-go"
                              onClick={() => { markAttempted(group.step); goToStep(group.step); }}>
                              {t('actChecklistGoFix')}
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {!pendingEvent && issueGroups.length === 0 && (
                    <div className="activity-create-ready" role="status">
                      <Check size={14} strokeWidth={3} aria-hidden="true" />
                      <p>{t('actReviewReadyBanner')}</p>
                    </div>
                  )}

                  <div className="activity-review-grid">
                    <ReviewCard title={t('actStepBasicsLabel')} icon={Sparkles} editable={!pendingEvent}
                      hasIssue={evaluation.stepIssues.basics.length > 0} onEdit={() => goToStep('basics')}>
                      <div className="activity-review-basics">
                        {bannerPreviewUrl && (
                          <EventBannerArt eventId={teamId || 'draft'} name={eventName || t('bannerFallbackEventName')} url={bannerPreviewUrl}
                            crop={bannerCrop} size="thumb" className="activity-review-thumb" />
                        )}
                        <div className="activity-review-basics-text">
                          <strong className="activity-review-name" data-empty={eventName.trim() ? undefined : ''}>
                            {eventName.trim() || t('commonUnfilled')}
                          </strong>
                          {bannerPreviewUrl && (
                            <small>
                              {t('actReviewBannerAttached', { aspect: bannerCrop ? t('actReviewBannerDual') : '16:9' })}
                            </small>
                          )}
                          {officialUrl.trim() && (
                            <small className="activity-review-url">
                              <Globe size={11} aria-hidden="true" />
                              <span>{officialUrl.trim()}</span>
                            </small>
                          )}
                          <div className="activity-review-pills">
                            <span className="activity-pill">
                              {t('actReviewInitialStatus', { label: workspaceActivityStatusLabel(initialStatus, locale) })}
                            </span>
                            <span className="activity-pill" data-tone={statusMatchesPlan ? 'ok' : activityStatusTone(scheduleSummary.effectiveStatus)}>
                              {effectiveStatusText}
                            </span>
                          </div>
                        </div>
                      </div>
                    </ReviewCard>

                    <ReviewCard title={t('actStepScheduleLabel')} icon={CalendarClock} editable={!pendingEvent}
                      hasIssue={evaluation.stepIssues.schedule.length > 0} onEdit={() => goToStep('schedule')}>
                      <div className="activity-review-pills">
                        <span className="activity-pill ui-num">{t('actScheduleTotalDays', { count: scheduleSummary.dayCount })}</span>
                        <span className="activity-pill" data-tone={scheduleSummary.hasCustomTimes ? 'info' : undefined}>
                          {scheduleSummary.hasCustomTimes ? t('actReviewTimesCustom') : t('actReviewTimesAllDay')}
                        </span>
                      </div>
                      <ul className="activity-review-days" data-scroll={scheduleSummary.days.length > 6 ? '' : undefined}>
                        {scheduleSummary.days.map(day => {
                          const displayDate = dates[day.dayNumber - 1]?.trim() || t('actReviewNoDateSelected');
                          const displayTime = day.timeLabel === '全天（未指定时段）'
                            ? t('actReviewAllDayUnspecified')
                            : day.overnight
                              ? day.timeLabel.replace('次日 ', t('actReviewTimeOvernightPrefix'))
                              : day.timeLabel;
                          return (
                            <li key={day.dayNumber}>
                              <span className="activity-review-day-no ui-num">{t('shellDayNumbered', { number: day.dayNumber })}</span>
                              <span className="ui-num">{displayDate}</span>
                              <span className="activity-review-day-time ui-num">{displayTime}</span>
                            </li>
                          );
                        })}
                      </ul>
                      <dl className="activity-review-defs">
                        <div><dt>{t('actReviewStartJst')}</dt><dd className="ui-num">{workspaceFormatTokyoDateTime(scheduleSummary.bounds.startsAt, locale)}</dd></div>
                        <div><dt>{t('actReviewEndJst')}</dt><dd className="ui-num">{workspaceFormatTokyoDateTime(scheduleSummary.bounds.endsAt, locale)}</dd></div>
                      </dl>
                    </ReviewCard>

                    <ReviewCard title={t('actStepLocationsLabel')} icon={MapPin} editable={!pendingEvent}
                      hasIssue={evaluation.stepIssues.locations.length > 0} onEdit={() => goToStep('locations')}>
                      {locationsSummary.totalUniqueHalls === 0 ? (
                        <p className="activity-review-muted" data-tone="warn">{t('actReviewNoHallsSelected')}</p>
                      ) : locationsSummary.allDaysSame ? (
                        <>
                          <p className="activity-review-caption ui-num">
                            {dates.length > 1
                              ? t('actReviewAllDaysShared', { count: dates.length })
                              : t('actReviewTotalHalls', { count: locationsSummary.totalUniqueHalls })}
                          </p>
                          <HallTags halls={locationsSummary.sharedHalls} />
                        </>
                      ) : (
                        <ul className="activity-review-byday">
                          {locationsSummary.byDay.map(day => (
                            <li key={day.dayNumber}>
                              <span className="activity-review-day-no ui-num">{t('shellDayNumbered', { number: day.dayNumber })}</span>
                              {day.halls.length > 0
                                ? <HallTags halls={day.halls} />
                                : <span className="activity-review-muted" data-tone="warn">{t('actReviewDayNoHall')}</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                      {(locationsSummary.newVenueCount > 0 || locationsSummary.newHallCount > 0) && (
                        <p className="activity-review-muted ui-num">
                          {t('actReviewNewLocationsNote', {
                            venues: locationsSummary.newVenueCount,
                            halls: locationsSummary.newHallCount,
                          })}
                        </p>
                      )}
                    </ReviewCard>

                    <ReviewCard title={t('actStepPortalLabel')} icon={Settings2} editable={!pendingEvent}
                      hasIssue={evaluation.stepIssues.portal.length > 0} onEdit={() => goToStep('portal')}>
                      <dl className="activity-review-defs" data-layout="rows">
                        <div><dt>{t('actReviewPriorityModeTerm')}</dt><dd>{portalSummary.priorityModeLabel}</dd></div>
                        <div><dt>{t('actPortalDefaultAccess')}</dt><dd>{portalSummary.accessModeLabel}</dd></div>
                        <div><dt>{t('actReviewDefaultExpiryTerm')}</dt><dd className="ui-num">{portalExpiryInvalid ? t('actReviewCustomDaysInvalid') : portalSummary.expiryLabel}</dd></div>
                        <div><dt>{t('actPortalRealtimeTitle')}</dt><dd>{portalSummary.realtimeImportLabel}</dd></div>
                        <div><dt>{t('actPortalCutoffTitle')}</dt><dd>{portalSummary.cutoffLockedLabel}</dd></div>
                        <div><dt>{t('actReviewFieldPolicyTerm')}</dt><dd>{portalSummary.fieldPolicySummary}</dd></div>
                        <div><dt>{t('actReviewPriorityPolicyTerm')}</dt><dd>{portalSummary.priorityPolicySummary}</dd></div>
                      </dl>
                    </ReviewCard>

                    <ReviewCard title={t('actStepMembersLabel')} icon={Users} editable={!pendingEvent} wide
                      hasIssue={evaluation.stepIssues.members.length > 0} onEdit={() => goToStep('members')}>
                      <div className="activity-review-members">
                        <div className="activity-review-members-line">
                          <Users size={13} aria-hidden="true" />
                          <span>{membersSummary.headline}</span>
                        </div>
                        <div className="activity-review-members-line">
                          <KeyRound size={13} aria-hidden="true" />
                          <span className="activity-pill" data-tone={membersSummary.passphraseConfigured ? 'ok' : undefined}>
                            {membersSummary.passphraseLabel}
                          </span>
                        </div>
                        {passphraseClearedNotice && !pendingEvent && (
                          <div className="activity-create-inline-note" data-tone="warn" role="status">
                            <Info size={14} aria-hidden="true" />
                            <p>{t('actReviewPassphraseCleared')}</p>
                            <Button variant="secondary" size="sm" scene="crisp" onClick={() => goToStep('members')}>
                              {t('actReviewGoRefill')}
                            </Button>
                          </div>
                        )}
                        {!pendingEvent && roster?.error && (
                          <div className="activity-review-members-error" role="alert">
                            <span>{roster.error}</span>
                            <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating} onClick={onReloadRoster}>
                              {t('commonReload')}
                            </Button>
                          </div>
                        )}
                      </div>
                    </ReviewCard>
                  </div>
                </div>
              </TabsContent>
            </div>
          </DialogScrollBody>
        </Tabs>

        {error && (
          <div className="activity-create-error-bar" role="alert">
            <AlertTriangle size={14} aria-hidden="true" />
            <p>{error}</p>
          </div>
        )}

        <DialogStickyFooter className="activity-create-footer">
          <div className="activity-create-footer-hint">
            {pendingEvent ? (
              <span className="activity-create-footer-lock">
                <Lock size={12} aria-hidden="true" />{t('actFooterLockedOpId')}
              </span>
            ) : (
              <span className="ui-num">{t('actFooterStepCounter', { index: activeMeta.index, label: activeMeta.label })}</span>
            )}
          </div>
          <div className="activity-create-footer-actions">
            <Button variant="ghost" size="sm" scene="crisp" disabled={creating} onClick={() => handleOpenChange(false)}>
              {pendingEvent ? t('actCloseVerifyLater') : t('actCloseSaveDraftShort')}
            </Button>
            {activeStep !== 'review' ? (
              <>
                {prevStep && (
                  <Button variant="secondary" size="sm" scene="crisp" disabled={creating} onClick={() => goToStep(prevStep)}>
                    {t('actFooterPrevStep')}
                  </Button>
                )}
                {pendingEvent && (
                  <Button variant="tonal" size="sm" scene="crisp" onClick={() => goToStep('review')}>{t('actFooterBackToReview')}</Button>
                )}
                <Button variant="primary" size="sm" scene="crisp" disabled={creating} onClick={handleNextStep}>
                  {t('actFooterNextStep')}<ArrowRight size={13} aria-hidden="true" />
                </Button>
              </>
            ) : (
              <>
                {!pendingEvent && (
                  <Button variant="secondary" size="sm" scene="crisp" disabled={creating} onClick={() => goToStep('members')}>
                    {t('actFooterPrevStep')}
                  </Button>
                )}
                <Button className="activity-footer-primary" variant="primary" size="md" scene="crisp"
                  loading={creating}
                  disabled={busy || creating || !evaluation.canSubmit}
                  onClick={onSubmit}>
                  {creating ? t('commonCreating') : pendingEvent ? t('homeVerifyLastCreate') : t('actFooterCreateEvent')}
                </Button>
              </>
            )}
          </div>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}
