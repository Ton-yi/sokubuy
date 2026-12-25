import { useId, type ReactNode } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  ClipboardCheck,
  MapPin,
  Pencil,
  Settings2,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react';
import {
  ACTIVITY_CREATE_STEPS,
  type ActivityCreateStepId,
  type ResolvedSummaryHall,
} from '../../lib/activity-create-wizard.ts';
import type { ActivityLocationsInput } from '../../lib/activity-locations.ts';
import type { CustomerPortalFieldMode } from '../../lib/customer-portal.ts';
import type { DayHours } from '../../lib/event-calendar.ts';
import type { InitialEventStatus } from '../../lib/event-attempt.ts';
import type { MapCatalog } from '../../lib/map-management.ts';
import {
  useWorkspaceMessages,
  workspaceCreateStepMeta,
  type WorkspaceMessageKey,
  type WorkspaceTranslator,
} from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';

export type EditableStep = Exclude<ActivityCreateStepId, 'review'>;
export type StepFlags = Partial<Record<ActivityCreateStepId, true>>;
export type BadgeStatus = 'complete' | 'error' | 'warn' | 'idle';

export const EDITABLE_STEPS: readonly EditableStep[] = ['basics', 'schedule', 'locations', 'portal', 'members'];
/** Steps that start out incomplete; they show a check as soon as they are satisfied. */
export const REQUIRED_STEPS: ReadonlySet<ActivityCreateStepId> = new Set<ActivityCreateStepId>(['basics', 'schedule', 'locations']);

export const STEP_ICONS: Record<ActivityCreateStepId, LucideIcon> = {
  basics: Sparkles,
  schedule: CalendarClock,
  locations: MapPin,
  portal: Settings2,
  members: Users,
  review: ClipboardCheck,
};

/** Step-specific helper line under each step title (the header already shows the step description). */
export const STEP_HINT_KEYS: Record<ActivityCreateStepId, WorkspaceMessageKey> = {
  basics: 'actStepBasicsHint',
  schedule: 'actStepScheduleHint',
  locations: 'actStepLocationsHint',
  portal: 'actStepPortalHint',
  members: 'actStepMembersHint',
  review: 'actStepReviewHint',
};

export const STATUS_OPTION_SPECS: readonly {
  value: InitialEventStatus;
  titleKey: WorkspaceMessageKey;
  badgeKey: WorkspaceMessageKey;
  tone: 'info' | 'ok';
}[] = [
  { value: 'draft', titleKey: 'statusDraft', badgeKey: 'actInitBadgeDraft', tone: 'info' },
  { value: 'prepared', titleKey: 'statusPrepared', badgeKey: 'actInitBadgePrepared', tone: 'ok' },
];

export const FIELD_MODES: readonly CustomerPortalFieldMode[] = ['hidden', 'optional', 'required'];
export const FIELD_MODE_KEYS: Record<CustomerPortalFieldMode, WorkspaceMessageKey> = {
  hidden: 'actFieldModeHidden',
  optional: 'actFieldModeOptional',
  required: 'actFieldModeRequired',
};
export const CONFIG_FIELD_KEYS: Record<'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'note' | 'priority', WorkspaceMessageKey> = {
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
  '搜索关键词最多 300 字符，且不可包含控制字符。': 'actSearchKeywordsTooLong',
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

export function localizeWizardIssue(message: string, t: WorkspaceTranslator): string {
  const mappedKey = WIZARD_ISSUE_KEY_MAP[message];
  if (mappedKey) return t(mappedKey);
  const match = TOO_MANY_MEMBERS_RE.exec(message);
  if (match) {
    return t('actValTooManyMembers', { max: match[1], count: match[2], excess: match[3] });
  }
  return message;
}

export function localizeSummaryHall(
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

export function isStepId(value: unknown): value is ActivityCreateStepId {
  return typeof value === 'string' && (ACTIVITY_CREATE_STEPS as readonly string[]).includes(value);
}

export function hasAnyTime(hours: readonly (DayHours | undefined)[]): boolean {
  return hours.some(item => Boolean(item?.openTime || item?.closeTime));
}

export function formatFileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function StepIntro({ step, aside }: { step: ActivityCreateStepId; aside?: ReactNode }) {
  const { t, locale } = useWorkspaceMessages();
  const meta = workspaceCreateStepMeta(step, locale);
  const Icon = STEP_ICONS[step];
  return (
    <div className="activity-create-step-intro">
      <span className="activity-create-step-intro-icon" aria-hidden="true"><Icon size={15} /></span>
      <div className="activity-create-step-intro-text">
        <div className="activity-create-step-intro-head">
          <h3>{meta.label}</h3>
          {aside && <div className="activity-create-step-intro-aside">{aside}</div>}
        </div>
        <p>{t(STEP_HINT_KEYS[step])}</p>
      </div>
    </div>
  );
}

export function StepIssues({ messages }: { messages: readonly string[] }) {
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

export function ReviewCard({ title, icon: Icon, hasIssue, editable, wide, onEdit, children }: {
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

export function HallTags({ halls }: { halls: readonly ResolvedSummaryHall[] }) {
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
