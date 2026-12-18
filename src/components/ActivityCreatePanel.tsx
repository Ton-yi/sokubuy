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
  EVENT_PRIORITY_MODE_DESCRIPTIONS,
  PRIORITY_SHORT_LABELS,
  allowedPrioritiesForEventMode,
  type DemandPriority,
  type EventPriorityMode,
} from '../domain/priority.ts';
import {
  ACTIVITY_STATUS_DESCRIPTIONS,
  activityStatusLabel,
  activityStatusTone,
  formatTokyoDateTime,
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
  summarizeActivityPortalDefaults,
  summarizeActivitySchedule,
  type ActivityCreateStepId,
  type ResolvedSummaryHall,
} from '../lib/activity-create-wizard.ts';
import {
  expiryDaysToState,
  summarizePortalPriority,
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
import { eventRoleLabels, initialEventRole, type TeamRole } from '../lib/workspace-selection.ts';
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
const STEP_HINTS: Record<ActivityCreateStepId, string> = {
  basics: '名称为必填；横幅可拖入、粘贴到名称输入框，或点击框内的图片按钮添加。',
  schedule: '日期按先后排列；开闭场时间决定自动流转的时刻（日本时间）。',
  locations: '至少选择 1 个展厅；多日活动可切换日期分别调整。',
  portal: '均可保留默认值，活动建立后仍可在活动设置的「分享规则」中修改。',
  members: '未勾选成员时仅创建者本人加入；合言葉可留空，之后在活动页开启。',
  review: '核对无误后提交；任一卡片可点「修改」返回对应步骤。',
};

const STATUS_OPTIONS: readonly {
  value: InitialEventStatus;
  title: string;
  badge: string;
  tone: 'info' | 'ok';
  description: string;
}[] = [
  { value: 'draft', title: '草稿', badge: '筹备草稿', tone: 'info', description: ACTIVITY_STATUS_DESCRIPTIONS.draft },
  { value: 'prepared', title: '准备中', badge: '筹备就绪', tone: 'ok', description: ACTIVITY_STATUS_DESCRIPTIONS.prepared },
];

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
  const meta = activityCreateStepMeta(step);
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
        <p>{STEP_HINTS[step]}</p>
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
  const titleId = useId();
  return (
    <section className="activity-review-card" aria-labelledby={titleId}
      data-status={hasIssue ? 'issue' : undefined} data-wide={wide ? '' : undefined}>
      <header className="activity-review-card-head">
        <span className="activity-review-card-icon" aria-hidden="true"><Icon size={14} /></span>
        <h4 id={titleId}>{title}</h4>
        {hasIssue && <span className="activity-pill" data-tone="danger">待补填</span>}
        {editable && (
          <Button variant="ghost" size="sm" scene="crisp" className="activity-review-edit"
            aria-label={`修改${title}`} onClick={onEdit}>
            <Pencil size={12} aria-hidden="true" />修改
          </Button>
        )}
      </header>
      <div className="activity-review-card-body">{children}</div>
    </section>
  );
}

function HallTags({ halls }: { halls: readonly ResolvedSummaryHall[] }) {
  return (
    <ul className="activity-review-halls">
      {halls.map(hall => (
        <li key={hall.id} className="activity-review-hall">
          <span>{hall.venueName} · {hall.hallName}</span>
          {hall.isNew && <span className="activity-review-new">新建</span>}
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
  const uploadEnabled = Boolean(onBannerFileChange);
  const picker = useEventBannerPicker({
    disabled: disabled || !uploadEnabled,
    onCropped: file => { onBannerFileChange?.(file); onBannerCropChange?.(null); },
    onDualCropped: onBannerCropChange
      ? ({ file, crop }) => { onBannerFileChange?.(file); onBannerCropChange(crop); }
      : undefined,
    previewTitle: value.trim() || '活动横幅',
  });
  const resetPicker = picker.reset;
  useEffect(() => { if (!bannerFile) resetPicker(); }, [bannerFile]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="activity-panel-field activity-create-name-field">
      <label htmlFor="activity-create-name">活动名称</label>
      <div className="activity-name-upload" data-dragging={picker.dragging || undefined}
        {...(uploadEnabled ? { onPaste: picker.onPaste, ...picker.dropHandlers } : {})}>
        <input id="activity-create-name" type="text" required maxLength={200}
          placeholder="例如：冬季同人即卖会 2026"
          value={value} disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={event => onChange(event.currentTarget.value)} />
        {uploadEnabled && (
          <button type="button" className="activity-name-upload-btn" data-active={bannerFile ? '' : undefined}
            disabled={disabled || picker.decoding}
            aria-label={bannerFile ? '更换活动横幅图片' : '添加活动横幅图片（16:9 ＋ 9:16，可拖入或粘贴）'}
            title="添加活动横幅（可拖入或粘贴图片）"
            onClick={picker.openPicker}>
            <ImagePlus size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {picker.error && <p className="activity-panel-alert" role="alert">{picker.error}</p>}
      {bannerFile && previewUrl && (
        <div className="activity-banner-staged">
          <EventBannerArt eventId={teamId || 'draft'} name={value || '活动'} url={previewUrl} crop={bannerCrop}
            size="thumb" className="activity-banner-staged-thumb" />
          <span className="activity-banner-staged-text">
            <strong>活动横幅已就绪</strong>
            <small className="ui-num">{bannerCrop ? '16:9 ＋ 9:16' : '16:9'} · {formatFileSize(bannerFile.size)} · 建立活动后自动上传</small>
          </span>
          <span className="activity-banner-staged-actions">
            {picker.hasSource && (
              <Button variant="ghost" size="sm" scene="crisp" disabled={disabled} onClick={picker.reopenCrop}>
                <Crop size={13} aria-hidden="true" />重新裁切
              </Button>
            )}
            <Button variant="ghost" size="sm" scene="crisp" disabled={disabled}
              onClick={() => { onBannerFileChange?.(null); onBannerCropChange?.(null); picker.reset(); }}>
              <Trash2 size={13} aria-hidden="true" />移除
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

// ---------- Wizard ----------

export default function ActivityCreatePanel(props: ActivityCreatePanelProps) {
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
  const locationsSummary = useMemo(
    () => summarizeActivityLocations(dates, locations, catalog),
    [dates, locations, catalog],
  );
  const portalSummary = useMemo(
    () => summarizeActivityPortalDefaults(priorityMode, portalDefaults),
    [priorityMode, portalDefaults],
  );
  const lockedMemberIds = pendingEvent?.input.memberIds;
  const membersSummary = useMemo(() => summarizeActivityMembers({
    memberIds: pendingEvent ? (lockedMemberIds ?? []) : memberIds,
    rosterMembers: roster?.members,
    passphrase,
    pendingEvent,
  }), [pendingEvent, lockedMemberIds, memberIds, roster, passphrase]);

  const activeMeta = activityCreateStepMeta(activeStep);
  const prevStep = previousActivityCreateStep(activeStep);
  const statusMatchesPlan = scheduleSummary.effectiveStatus === initialStatus;
  const effectiveStatusText = statusMatchesPlan ? '按计划执行' : `将变为「${scheduleSummary.effectiveStatusLabel}」`;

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
  const memberStepMessages = evaluation.stepIssues.members.filter(message => message !== roster?.error);

  const issueGroups = EDITABLE_STEPS
    .map(step => ({ step, messages: evaluation.stepIssues[step] }))
    .filter(group => group.messages.length > 0);
  const canResetDraft = Boolean(!pendingEvent && hasDraft && onResetDraft);

  // ---------- Render ----------

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal>
      <DialogContent size="xl" scene="crisp" scrollable fixedHeight showClose={!creating}
        closeLabel={pendingEvent ? '稍后核对' : '暂存并关闭'}>
        <DialogCompactHeader className="activity-modal-compact-header activity-create-header"
          data-has-reset={canResetDraft ? '' : undefined}>
          <div className="activity-modal-header">
            {bannerPreviewUrl
              ? <EventBannerArt eventId={teamId || 'draft'} name={eventName || '活动'} url={bannerPreviewUrl} crop={bannerCrop} size="mini" className="activity-modal-banner-thumb" />
              : <div className="activity-modal-icon" aria-hidden="true"><CalendarPlus size={18} /></div>}
            <div className="activity-modal-head-text">
              <div className="activity-modal-head-top">
                {teamName && <span className="activity-create-team">{teamName}</span>}
                {pendingEvent
                  ? <span className="activity-pill" data-tone="warn">待核对上次创建</span>
                  : hasDraft && <span className="activity-pill" data-tone="info">草稿已暂存</span>}
                <span className="activity-modal-head-meta ui-num">进度 {evaluation.completedEditableSteps}/5</span>
              </div>
              <DialogTitle className="activity-modal-head-title">{pendingEvent ? '核对上次活动创建' : '新建活动'}</DialogTitle>
              <DialogDescription className="activity-modal-head-desc">{activeMeta.description}</DialogDescription>
            </div>
          </div>
          {canResetDraft && (
            <div className="activity-create-head-actions" data-confirming={confirmReset ? '' : undefined}
              role="group" aria-label="草稿操作">
              {confirmReset ? (
                <>
                  <Button variant="ghost" size="sm" scene="crisp" className="activity-create-reset-confirm"
                    disabled={creating} onClick={confirmResetDraft}>
                    <Trash2 size={12} aria-hidden="true" />确认清空
                  </Button>
                  <Button variant="ghost" size="sm" scene="crisp" className="activity-create-reset-cancel"
                    onClick={() => setConfirmReset(false)}>
                    保留
                  </Button>
                </>
              ) : (
                <button type="button" className="activity-create-icon-action"
                  disabled={busy || creating}
                  aria-label="清空草稿" title="清空草稿"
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
              <TabsList variant="underline" className="border-b-0 activity-create-tabs-list" aria-label="新建活动步骤">
                {ACTIVITY_CREATE_STEP_METAS.map(step => {
                  const status = badgeStatus(step.id);
                  return (
                    <TabsTrigger key={step.id} value={step.id} disabled={false} className="activity-create-step-tab">
                      <span className="activity-create-step-badge" data-status={status} aria-hidden="true">
                        {status === 'complete'
                          ? <Check size={11} strokeWidth={3} />
                          : <span className="ui-num">{step.index}</span>}
                      </span>
                      <span className="activity-create-step-label">{step.shortLabel}</span>
                      {status === 'complete' && <span className="activity-create-sr">（已完成）</span>}
                      {(status === 'error' || status === 'warn') && <span className="activity-create-sr">（需处理）</span>}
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
                  {showIssues('basics') && <StepIssues messages={evaluation.stepIssues.basics} />}
                  <ActivityNameWithBanner key={`banner-${resetSignal}`}
                    teamId={teamId}
                    value={eventName} onChange={onEventNameChange} disabled={editLocked}
                    invalid={showIssues('basics') && !eventName.trim()}
                    bannerFile={bannerFile} bannerCrop={bannerCrop} previewUrl={bannerPreviewUrl}
                    onBannerFileChange={onBannerFileChange} onBannerCropChange={onBannerCropChange} />

                  {onOfficialUrlChange && (
                    <div className="activity-panel-field">
                      <label htmlFor="activity-create-official-url">活动官方网址（选填）</label>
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
                      <p className="activity-panel-help">仅支持 http:// 或 https:// 网址，建立后将在活动卡片与概览中提供一键直达入口。</p>
                    </div>
                  )}

                  <div className="activity-panel-field">
                    <span className="activity-panel-label" id={`${priorityLabelId}-status`}>初始状态</span>
                    <div className="activity-create-status-cards" role="group" aria-labelledby={`${priorityLabelId}-status`}>
                      {STATUS_OPTIONS.map(option => {
                        const selected = initialStatus === option.value;
                        return (
                          <button type="button" key={option.value} className="activity-create-status-card"
                            aria-pressed={selected} disabled={editLocked}
                            onClick={() => onInitialStatusChange(option.value)}>
                            <span className="activity-create-status-card-head">
                              <span className="activity-create-status-radio" aria-hidden="true">
                                {selected && <Check size={11} strokeWidth={3} />}
                              </span>
                              <strong>{option.title}</strong>
                              <span className="activity-pill" data-tone={option.tone}>{option.badge}</span>
                            </span>
                            <small>{option.description}</small>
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
                  {showIssues('schedule') && <StepIssues messages={evaluation.stepIssues.schedule} />}
                  <div className="activity-create-toolbar">
                    <div className="activity-title-row-main">
                      <h4 className="activity-create-block-title">举办日与起止时间</h4>
                      <span className="activity-pill ui-num">共 {dates.length} 天</span>
                    </div>
                    <div className="activity-title-row-actions">
                      <label className="activity-switch-inline">
                        <span>指定开闭场时间</span>
                        <ActivitySwitch checked={timesEnabled} onCheckedChange={toggleTimes} disabled={editLocked}
                          aria-describedby={timesEnabled ? timesNoteId : undefined} />
                      </label>
                      <Button variant="secondary" size="sm" scene="crisp"
                        disabled={editLocked || dates.length >= maxEventDays}
                        onClick={addDay}>
                        <Plus size={13} aria-hidden="true" />添加一天
                      </Button>
                    </div>
                  </div>

                  <p className="activity-create-flow-note">
                    <ArrowRight size={12} aria-hidden="true" />
                    先确定举办日；下一步「会场与展厅」会按这里的日期分别选择展厅。
                  </p>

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
                            aria-invalid={(showIssues('schedule') && !date) || undefined}
                            min={dates[index - 1] || undefined} value={date} disabled={editLocked}
                            onInput={event => updateDate(index, event.currentTarget.value)}
                            onChange={event => updateDate(index, event.currentTarget.value)} />
                          {timesEnabled && (
                            <>
                              <div className="activity-schedule-cell activity-schedule-cell--open">
                                <span className="activity-schedule-cell-label" aria-hidden="true">开始</span>
                                <input type="time" className="activity-schedule-input ui-num"
                                  aria-label={`${dayLabel}开始时间`}
                                  value={dayHours.openTime} disabled={editLocked}
                                  onInput={event => updateDayHours(index, { openTime: event.currentTarget.value })}
                                  onChange={event => updateDayHours(index, { openTime: event.currentTarget.value })} />
                              </div>
                              <div className="activity-schedule-cell activity-schedule-cell--close">
                                <span className="activity-schedule-cell-label" aria-hidden="true">结束</span>
                                <input type="time" className="activity-schedule-input ui-num"
                                  aria-label={`${dayLabel}结束时间`}
                                  value={dayHours.closeTime} disabled={editLocked}
                                  onInput={event => updateDayHours(index, { closeTime: event.currentTarget.value })}
                                  onChange={event => updateDayHours(index, { closeTime: event.currentTarget.value })} />
                                {overnight && <span className="activity-schedule-overnight">次日结束</span>}
                              </div>
                            </>
                          )}
                          <button type="button" className="activity-icon-button"
                            aria-label={`移除${dayLabel}`} title={`移除${dayLabel}`}
                            disabled={editLocked || dates.length <= 1}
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

                  <div className="activity-lifecycle-bar activity-create-lifecycle" role="group" aria-label="自动流转预览">
                    <div className="activity-create-lifecycle-head">
                      <h4 className="activity-lifecycle-bar-title"><CalendarClock size={14} aria-hidden="true" />自动流转预览</h4>
                      <span className="activity-pill" data-tone={statusMatchesPlan ? 'ok' : 'warn'}>{effectiveStatusText}</span>
                    </div>
                    <div className="activity-lifecycle-cells">
                      <div className="activity-lifecycle-cell">
                        <span>开始时间 (JST)</span>
                        <strong className="ui-num">{formatTokyoDateTime(scheduleSummary.bounds.startsAt)}</strong>
                        <small>→ 自动转为「活动进行中」</small>
                      </div>
                      <div className="activity-lifecycle-cell">
                        <span>结束时间 (JST)</span>
                        <strong className="ui-num">{formatTokyoDateTime(scheduleSummary.bounds.endsAt)}</strong>
                        <small>→ 自动转为「活动已结束」</small>
                      </div>
                    </div>
                    <p className="activity-lifecycle-note">到达设定时间后自动流转；手动设为「结算中」或「已归档」时不会被覆盖。</p>
                  </div>
                </div>
              </TabsContent>

              {/* Step 3 — locations */}
              <TabsContent keepMounted value="locations" className="mt-0">
                <div className="activity-create-step">
                  <StepIntro step="locations" aside={(
                    <span className="activity-pill ui-num" data-tone={locationsSummary.totalUniqueHalls > 0 ? 'ok' : 'warn'}>
                      {locationsSummary.totalUniqueHalls > 0 ? `已选 ${locationsSummary.totalUniqueHalls} 个展厅` : '至少选 1 个展厅'}
                    </span>
                  )} />
                  {showIssues('locations') && <StepIssues messages={evaluation.stepIssues.locations} />}
                  {validEventDates(dates) && (
                    <div className="activity-create-context" role="group" aria-label="已确定的举办日程">
                      {/* Title row keeps 「修改日程」 on the right of 「举办日程」 at every width. */}
                      <div className="activity-create-context-head">
                        <span className="activity-create-context-icon" aria-hidden="true"><CalendarClock size={14} /></span>
                        <strong className="ui-num">举办日程 · 共 {scheduleSummary.dayCount} 天</strong>
                        <Button variant="ghost" size="sm" scene="crisp" className="activity-create-context-edit"
                          onClick={() => goToStep('schedule')}>
                          <Pencil size={12} aria-hidden="true" />修改日程
                        </Button>
                      </div>
                      <ul className="activity-create-context-days">
                        {scheduleSummary.days.map(day => (
                          <li key={day.dayNumber} className="ui-num">第 {day.dayNumber} 天 · {day.date}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {!validEventDates(dates) && (
                    <div className="activity-create-inline-note" data-tone="warn">
                      <Info size={14} aria-hidden="true" />
                      <p>请先在「举办日程」填写有效的举办日期，再按日选择会场与展厅。</p>
                      <Button variant="secondary" size="sm" scene="crisp" onClick={() => goToStep('schedule')}>
                        前往填写日期
                      </Button>
                    </div>
                  )}
                  <ActivityLocationFields client={client} userId={userId} teamId={teamId}
                    dates={dates} value={locations} disabled={editLocked}
                    onChange={onLocationsChange} onCatalogLoaded={setCatalog} />
                  <p className="activity-create-hint">
                    <Info size={13} aria-hidden="true" />
                    提示：地图模板可在活动建立后前往「活动地图」按展厅套用。
                  </p>
                </div>
              </TabsContent>

              {/* Step 4 — portal & priority */}
              <TabsContent keepMounted value="portal" className="mt-0">
                <div className="activity-create-step">
                  <StepIntro step="portal" />
                  {showIssues('portal') && <StepIssues messages={evaluation.stepIssues.portal} />}
                  <div className="activity-panel-field">
                    <span className="activity-panel-label" id={`${priorityLabelId}-priority`}>优先级分档模式</span>
                    <SegmentedControl<EventPriorityMode> scene="crisp" size="sm" value={priorityMode}
                      aria-labelledby={`${priorityLabelId}-priority`}
                      onValueChange={onPriorityModeChange} disabled={editLocked}>
                      <SegmentedControlItem value="five_tier">5 档</SegmentedControlItem>
                      <SegmentedControlItem value="three_tier">3 档</SegmentedControlItem>
                      <SegmentedControlItem value="off">关闭优先级</SegmentedControlItem>
                    </SegmentedControl>
                    <p className="activity-panel-help">{EVENT_PRIORITY_MODE_DESCRIPTIONS[priorityMode]}</p>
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
                  <section className="activity-create-block" aria-label="活动合言葉">
                    <h4 className="activity-create-block-title"><KeyRound size={14} aria-hidden="true" />活动合言葉</h4>
                    {passphraseClearedNotice && !pendingEvent && (
                      <div className="activity-create-inline-note" data-tone="warn" role="status">
                        <Info size={14} aria-hidden="true" />
                        <p>上次暂存关闭已出于安全清空活动合言葉；如仍需启用，请重新输入。</p>
                      </div>
                    )}
                    {configurePassphrase ? (
                      <ActivityCreationPassphraseField value={passphrase} pending={Boolean(pendingEvent)}
                        disabled={busy || creating} onChange={onPassphraseChange} />
                    ) : (
                      <p className="activity-panel-help">上次创建未设置活动合言葉；重试保持一致，建立后可在活动页开启。</p>
                    )}
                  </section>
                  <div className="activity-create-divider" role="separator" />
                  <section className="activity-create-block" aria-label="参会成员">
                    {!pendingEvent ? (
                      <>
                        <div className="activity-member-toolbar">
                          <Users size={14} aria-hidden="true" />
                          <span className="activity-panel-label" style={{ margin: 0 }}>团队成员（{members.length}）</span>
                          {members.length > 1 && (
                            <>
                              <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating || allMembersChecked}
                                onClick={() => onMemberIdsChange(members.slice(0, selectableCap).map(m => m.userId))}>
                                <Check size={13} aria-hidden="true" />
                                {members.length > MAX_INITIAL_EVENT_MEMBERS ? `勾选前 ${MAX_INITIAL_EVENT_MEMBERS} 位` : '全选'}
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
                          <p className="activity-panel-help">
                            {roster?.members ? '当前团队暂无其他成员。活动创建后可再通过合言葉邀请加入。' : '正在读取团队成员名单…'}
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
                                  <small>活动{eventRoleLabels[initialEventRole(member.role)]}</small>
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
                          <strong className="ui-num">已锁定 {lockedMemberIds?.length ?? 0} 位初始成员</strong>
                          {membersSummary.selectedNames.length > 0 && <p>{membersSummary.selectedNames.join('、')}</p>}
                          <small>为保证重试与上次创建一致，成员选择已锁定；活动建立后可在活动成员页调整。</small>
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
                      <p>上次活动创建未确认完成。系统已锁定原操作编号与全部配置，请核对下方内容后点击「核对上次创建」，避免重复建立。</p>
                    </div>
                  )}
                  {pendingEvent && pendingEvent.input.configurePassphrase === true && (
                    <div className="activity-create-focus-card">
                      <ActivityCreationPassphraseField value={passphrase} pending
                        disabled={busy || creating} onChange={onPassphraseChange} />
                      {showIssues('members') && <StepIssues messages={evaluation.stepIssues.members} />}
                    </div>
                  )}
                  {!pendingEvent && issueGroups.length > 0 && (
                    <div className="activity-create-checklist" role="group" aria-label="尚需补填的内容">
                      <div className="activity-create-checklist-head">
                        <AlertTriangle size={14} aria-hidden="true" />
                        <strong className="ui-num">还有 {evaluation.issues.length} 项需要处理</strong>
                        <small>补齐后即可建立活动</small>
                      </div>
                      <ul>
                        {issueGroups.map(group => (
                          <li key={group.step} className="activity-create-checklist-row">
                            <span className="activity-create-checklist-step">{activityCreateStepMeta(group.step).label}</span>
                            <span className="activity-create-checklist-msgs">
                              {group.messages.map(message => <span key={message}>{message}</span>)}
                            </span>
                            <Button variant="ghost" size="sm" scene="crisp" className="activity-create-checklist-go"
                              onClick={() => { markAttempted(group.step); goToStep(group.step); }}>
                              前往补填 →
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {!pendingEvent && issueGroups.length === 0 && (
                    <div className="activity-create-ready" role="status">
                      <Check size={14} strokeWidth={3} aria-hidden="true" />
                      <p>配置已齐全，核对无误后点击「建立活动」。</p>
                    </div>
                  )}

                  <div className="activity-review-grid">
                    <ReviewCard title="基本信息" icon={Sparkles} editable={!pendingEvent}
                      hasIssue={evaluation.stepIssues.basics.length > 0} onEdit={() => goToStep('basics')}>
                      <div className="activity-review-basics">
                        {bannerPreviewUrl && (
                          <EventBannerArt eventId={teamId || 'draft'} name={eventName || '活动'} url={bannerPreviewUrl}
                            crop={bannerCrop} size="thumb" className="activity-review-thumb" />
                        )}
                        <div className="activity-review-basics-text">
                          <strong className="activity-review-name" data-empty={eventName.trim() ? undefined : ''}>
                            {eventName.trim() || '未填写'}
                          </strong>
                          {bannerPreviewUrl && <small>已附带 {bannerCrop ? '16:9 ＋ 9:16 双比例' : '16:9'} 横幅（建立后自动上传）</small>}
                          {officialUrl.trim() && (
                            <small className="activity-review-url">
                              <Globe size={11} aria-hidden="true" />
                              <span>{officialUrl.trim()}</span>
                            </small>
                          )}
                          <div className="activity-review-pills">
                            <span className="activity-pill">初始：{activityStatusLabel(initialStatus)}</span>
                            <span className="activity-pill" data-tone={statusMatchesPlan ? 'ok' : activityStatusTone(scheduleSummary.effectiveStatus)}>
                              {effectiveStatusText}
                            </span>
                          </div>
                        </div>
                      </div>
                    </ReviewCard>

                    <ReviewCard title="举办日程" icon={CalendarClock} editable={!pendingEvent}
                      hasIssue={evaluation.stepIssues.schedule.length > 0} onEdit={() => goToStep('schedule')}>
                      <div className="activity-review-pills">
                        <span className="activity-pill ui-num">共 {scheduleSummary.dayCount} 天</span>
                        <span className="activity-pill" data-tone={scheduleSummary.hasCustomTimes ? 'info' : undefined}>
                          {scheduleSummary.hasCustomTimes ? '已指定开闭场时间' : '全天'}
                        </span>
                      </div>
                      <ul className="activity-review-days" data-scroll={scheduleSummary.days.length > 6 ? '' : undefined}>
                        {scheduleSummary.days.map(day => (
                          <li key={day.dayNumber}>
                            <span className="activity-review-day-no ui-num">第 {day.dayNumber} 天</span>
                            <span className="ui-num">{day.date}</span>
                            <span className="activity-review-day-time ui-num">{day.timeLabel}</span>
                          </li>
                        ))}
                      </ul>
                      <dl className="activity-review-defs">
                        <div><dt>开始 (JST)</dt><dd className="ui-num">{formatTokyoDateTime(scheduleSummary.bounds.startsAt)}</dd></div>
                        <div><dt>结束 (JST)</dt><dd className="ui-num">{formatTokyoDateTime(scheduleSummary.bounds.endsAt)}</dd></div>
                      </dl>
                    </ReviewCard>

                    <ReviewCard title="会场与展厅" icon={MapPin} editable={!pendingEvent}
                      hasIssue={evaluation.stepIssues.locations.length > 0} onEdit={() => goToStep('locations')}>
                      {locationsSummary.totalUniqueHalls === 0 ? (
                        <p className="activity-review-muted" data-tone="warn">尚未选择展厅（至少选择 1 个）</p>
                      ) : locationsSummary.allDaysSame ? (
                        <>
                          <p className="activity-review-caption ui-num">
                            {dates.length > 1 ? `全部 ${dates.length} 天共用` : `共 ${locationsSummary.totalUniqueHalls} 个展厅`}
                          </p>
                          <HallTags halls={locationsSummary.sharedHalls} />
                        </>
                      ) : (
                        <ul className="activity-review-byday">
                          {locationsSummary.byDay.map(day => (
                            <li key={day.dayNumber}>
                              <span className="activity-review-day-no ui-num">第 {day.dayNumber} 天</span>
                              {day.halls.length > 0
                                ? <HallTags halls={day.halls} />
                                : <span className="activity-review-muted" data-tone="warn">当日未选展厅</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                      {(locationsSummary.newVenueCount > 0 || locationsSummary.newHallCount > 0) && (
                        <p className="activity-review-muted ui-num">
                          含新建会场 {locationsSummary.newVenueCount} 个、展厅 {locationsSummary.newHallCount} 个，随活动一起保存。
                        </p>
                      )}
                    </ReviewCard>

                    <ReviewCard title="门户与优先级" icon={Settings2} editable={!pendingEvent}
                      hasIssue={evaluation.stepIssues.portal.length > 0} onEdit={() => goToStep('portal')}>
                      <dl className="activity-review-defs" data-layout="rows">
                        <div><dt>优先级分档</dt><dd>{portalSummary.priorityModeLabel}</dd></div>
                        <div><dt>默认访问权限</dt><dd>{portalSummary.accessModeLabel}</dd></div>
                        <div><dt>默认有效期</dt><dd className="ui-num">{portalExpiryInvalid ? '自定义天数无效' : portalSummary.expiryLabel}</dd></div>
                        <div><dt>活动期实时直通</dt><dd>{portalSummary.realtimeImportLabel}</dd></div>
                        <div><dt>整场截单锁定</dt><dd>{portalSummary.cutoffLockedLabel}</dd></div>
                        <div><dt>表单字段</dt><dd>{portalSummary.fieldPolicySummary}</dd></div>
                        <div><dt>优先级控权</dt><dd>{portalSummary.priorityPolicySummary}</dd></div>
                      </dl>
                    </ReviewCard>

                    <ReviewCard title="成员与合言葉" icon={Users} editable={!pendingEvent} wide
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
                            <p>上次暂存关闭已出于安全清空活动合言葉；如仍需启用请重新填写。</p>
                            <Button variant="secondary" size="sm" scene="crisp" onClick={() => goToStep('members')}>
                              前往补填
                            </Button>
                          </div>
                        )}
                        {!pendingEvent && roster?.error && (
                          <div className="activity-review-members-error" role="alert">
                            <span>{roster.error}</span>
                            <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating} onClick={onReloadRoster}>
                              重新读取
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
                <Lock size={12} aria-hidden="true" />已锁定原操作编号，重试不会重复建立
              </span>
            ) : (
              <span className="ui-num">步骤 {activeMeta.index} / 6 · {activeMeta.label}</span>
            )}
          </div>
          <div className="activity-create-footer-actions">
            <Button variant="ghost" size="sm" scene="crisp" disabled={creating} onClick={() => handleOpenChange(false)}>
              {pendingEvent ? '稍后核对' : '暂存关闭'}
            </Button>
            {activeStep !== 'review' ? (
              <>
                {prevStep && (
                  <Button variant="secondary" size="sm" scene="crisp" disabled={creating} onClick={() => goToStep(prevStep)}>
                    上一步
                  </Button>
                )}
                {pendingEvent && (
                  <Button variant="tonal" size="sm" scene="crisp" onClick={() => goToStep('review')}>返回总览核对</Button>
                )}
                <Button variant="primary" size="sm" scene="crisp" disabled={creating} onClick={handleNextStep}>
                  下一步<ArrowRight size={13} aria-hidden="true" />
                </Button>
              </>
            ) : (
              <>
                {!pendingEvent && (
                  <Button variant="secondary" size="sm" scene="crisp" disabled={creating} onClick={() => goToStep('members')}>
                    上一步
                  </Button>
                )}
                <Button className="activity-footer-primary" variant="primary" size="md" scene="crisp"
                  loading={creating}
                  disabled={busy || creating || !evaluation.canSubmit}
                  onClick={onSubmit}>
                  {creating ? '正在创建…' : pendingEvent ? '核对上次创建' : '建立活动'}
                </Button>
              </>
            )}
          </div>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}
