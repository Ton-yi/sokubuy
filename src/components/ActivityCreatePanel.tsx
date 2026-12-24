import { useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, ArrowRight, CalendarPlus, Check, Lock, RotateCcw, Trash2 } from 'lucide-react';
import type { EventPriorityMode } from '../domain/priority.ts';
import { inspectPassphraseInput } from '../lib/access-passphrase-ux.ts';
import type { ActivityInitialPortalDefaults } from '../lib/activity-lifecycle.ts';
import type { ActivityLocationsInput } from '../lib/activity-locations.ts';
import { inspectSlugInput } from '../lib/clean-routes.ts';
import type { DayHours } from '../lib/event-calendar.ts';
import type { EventAttempt, InitialEventStatus } from '../lib/event-attempt.ts';
import type { DualAspectBannerCrop } from '../lib/dual-aspect-crop.ts';
import type { TeamMember } from '../lib/team-members.ts';
import type { TeamRole } from '../lib/workspace-selection.ts';
import { EventBannerArt } from './EventBannerCropDialog.tsx';
import {
  Button,
  Dialog,
  DialogCompactHeader,
  DialogContent,
  DialogDescription,
  DialogScrollBody,
  DialogStickyFooter,
  DialogTitle,
} from '../ui/index.ts';
import { studioSay, studioWording, type StudioCopy } from './activity-studio/ActivityCreateAdvancedSections.tsx';
import {
  ActivityCreatePanoramicBody, revealStudioTarget, studioTargetOf, type StudioTarget,
} from './activity-studio/ActivityCreatePanoramicBody.tsx';
import type { EditableStep } from './activity-studio/ActivityCreateHelpers.tsx';
import { useActivityCreateWizard } from './activity-studio/useActivityCreateWizard.ts';
import './activity-management.css';
import './activity-create-venue-step.css';
import './activity-studio/event-studio-upgrade.css';

export interface ActivityCreatePanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teamName?: string;
  teamSlug?: string | null;
  client: SupabaseClient;
  userId: string;
  teamId: string;
  teamRole: TeamRole;
  busy: boolean;
  creating: boolean;
  pendingEvent: EventAttempt | null;
  eventName: string;
  onEventNameChange: (value: string) => void;
  eventSlug?: string;
  onEventSlugChange?: (value: string) => void;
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
  dayPassphrases?: Record<string, string>;
  onDayPassphrasesChange?: (next: Record<string, string>) => void;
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

const COPY = {
  intro: [
    '填好名称、日期和展厅就能创建，其余设置都有默认值。',
    '名前・日付・ホールを入力すれば作成できます。ほかの設定には初期値があります。',
    'Add a name, dates and a hall to create the event. Everything else has a default.',
  ],
  verifyIntro: [
    '先看一遍锁定的内容，再核对上次是否已经创建成功。',
    '固定済みの内容を確認してから、前回作成できたかどうかを調べます。',
    'Review the locked details, then check whether the last attempt succeeded.',
  ],
  create: ['创建活动', 'イベントを作成', 'Create event'],
  ready: ['可以创建了', '作成できます', 'Ready to create'],
  remaining: ['还差 {n} 项', '残り {n} 件', '{n} left'],
  slugSkipped: [
    '短路径格式不对，创建时不会保存',
    '短縮パスの形式が正しくないため、作成時に保存されません',
    'The short path is invalid and will not be saved',
  ],
  daysSkipped: [
    '{days} 的暗号格式不对，创建时不会保存',
    '{days} の合言葉は形式が正しくないため、作成時に保存されません',
    'The passphrase for {days} is invalid and will not be saved',
  ],
} as const satisfies Record<string, StudioCopy>;

/** Optional values that creation leaves out without an error, so the footer has to say so beforehand. */
function skippedValue(props: ActivityCreatePanelProps): { copy: StudioCopy; days: string; target: StudioTarget } | null {
  const slugStatus = inspectSlugInput(props.eventSlug).status;
  if (props.onEventSlugChange && slugStatus !== 'empty' && slugStatus !== 'valid') {
    return { copy: COPY.slugSkipped, days: '', target: 'slug' };
  }
  const days = props.dates.flatMap((date, index) => {
    const { status } = inspectPassphraseInput((date && props.dayPassphrases?.[date]) || '');
    return status === 'empty' || status === 'valid' ? [] : [`D${index + 1}`];
  });
  return days.length > 0 ? { copy: COPY.daysSkipped, days: days.join(' / '), target: 'daypass' } : null;
}

/** New-activity workbench: the whole form on one screen, with the create button always in the footer. */
export default function ActivityCreatePanel(props: ActivityCreatePanelProps) {
  const {
    open, teamName, teamId, busy, creating, pendingEvent, eventName, bannerCrop = null, hasDraft = false, error, onSubmit,
  } = props;
  const w = useActivityCreateWizard(props);
  const { t, locale } = w;

  // The attempt is stored before the request is sent. Switching views only between requests keeps the
  // form on screen during a first creation and the locked summary on screen during a retry.
  const [verifying, setVerifying] = useState(Boolean(pendingEvent));
  if (!creating && verifying !== Boolean(pendingEvent)) setVerifying(Boolean(pendingEvent));

  const nextIssue = w.issueGroups[0];
  const skipped = nextIssue || pendingEvent ? null : skippedValue(props);
  const reveal = (target: StudioTarget, step?: EditableStep) => {
    if (step) w.markAttempted(step);
    revealStudioTarget(w.panelsRef.current, target);
  };

  return (
    <Dialog open={open} onOpenChange={w.handleOpenChange} disablePointerDismissal>
      <DialogContent size="xl" scene="crisp" scrollable fixedHeight showClose={!creating} className="esu-studio-dialog"
        closeLabel={verifying ? t('actCloseVerifyLater') : t('actCloseSaveDraft')}>
        <DialogCompactHeader className="activity-modal-compact-header activity-create-header"
          data-has-reset={w.canResetDraft ? '' : undefined}>
          <div className="activity-modal-header">
            {w.bannerPreviewUrl
              ? <EventBannerArt eventId={teamId || 'draft'} name={eventName || t('bannerFallbackEventName')} url={w.bannerPreviewUrl} crop={bannerCrop} size="mini" className="activity-modal-banner-thumb" />
              : <div className="activity-modal-icon" aria-hidden="true"><CalendarPlus size={18} /></div>}
            <div className="activity-modal-head-text">
              <div className="activity-modal-head-top">
                {teamName && <span className="activity-create-team">{teamName}</span>}
                {verifying
                  ? <span className="activity-pill" data-tone="warn">{t('actPillPendingVerify')}</span>
                  : hasDraft && <span className="activity-pill" data-tone="info">{t('actPillDraftSaved')}</span>}
              </div>
              <DialogTitle className="activity-modal-head-title">
                {verifying ? t('actTitleVerifyLast') : t('dirNewEvent')}
              </DialogTitle>
              <DialogDescription className="activity-modal-head-desc">
                {studioSay(locale, verifying ? COPY.verifyIntro : COPY.intro)}
              </DialogDescription>
            </div>
          </div>
          {w.canResetDraft && (
            <div className="activity-create-head-actions" data-confirming={w.confirmReset ? '' : undefined}
              role="group" aria-label={t('actDraftActionsAria')}>
              {w.confirmReset ? (
                <>
                  <Button variant="ghost" size="sm" scene="crisp" className="activity-create-reset-confirm"
                    disabled={creating} onClick={w.confirmResetDraft}>
                    <Trash2 size={12} aria-hidden="true" />{t('actConfirmClearDraft')}
                  </Button>
                  <Button variant="ghost" size="sm" scene="crisp" className="activity-create-reset-cancel"
                    onClick={() => w.setConfirmReset(false)}>
                    {t('actKeepDraft')}
                  </Button>
                </>
              ) : (
                <button type="button" className="activity-create-icon-action" disabled={busy || creating}
                  aria-label={t('actClearDraftLabel')} title={t('actClearDraftLabel')}
                  onClick={() => w.setConfirmReset(true)}>
                  <RotateCcw size={15} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </DialogCompactHeader>

        <DialogScrollBody hideScrollbar className="activity-modal-scroll activity-create-scroll">
          <div ref={w.panelsRef} className="activity-create-panels">
            <ActivityCreatePanoramicBody panel={props} w={w} verifying={verifying} />
          </div>
        </DialogScrollBody>

        {error && (
          <div className="activity-create-error-bar" role="alert">
            <AlertTriangle size={14} aria-hidden="true" />
            <p>{studioWording(locale, error)}</p>
          </div>
        )}

        <DialogStickyFooter className="activity-create-footer">
          <div className="esu-studio-status" aria-live="polite">
            {nextIssue ? (
              <button type="button" className="esu-ready" data-state="todo" disabled={creating}
                onClick={() => reveal(studioTargetOf(nextIssue.step, props), nextIssue.step)}>
                <b className="ui-num">{studioSay(locale, COPY.remaining).replace('{n}', String(w.evaluation.issues.length))}</b>
                <span>{studioWording(locale, nextIssue.messages[0] ?? '')}</span>
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            ) : verifying ? (
              <span className="activity-create-footer-lock">
                <Lock size={12} aria-hidden="true" />{t('actFooterLockedOpId')}
              </span>
            ) : skipped ? (
              <button type="button" className="esu-ready" data-state="todo" onClick={() => reveal(skipped.target)}>
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{studioSay(locale, skipped.copy).replace('{days}', skipped.days)}</span>
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            ) : !creating && (
              <span className="esu-ready" data-state="ok">
                <Check size={14} strokeWidth={3} aria-hidden="true" />{studioSay(locale, COPY.ready)}
              </span>
            )}
          </div>
          <div className="activity-create-footer-actions">
            <Button variant="ghost" size="sm" scene="crisp" disabled={creating} onClick={() => w.handleOpenChange(false)}>
              {verifying ? t('actCloseVerifyLater') : t('actCloseSaveDraftShort')}
            </Button>
            <Button className="activity-footer-primary" variant="primary" size="md" scene="crisp"
              loading={creating} disabled={busy || creating || !w.evaluation.canSubmit} onClick={onSubmit}>
              {creating ? t('commonCreating') : verifying ? t('homeVerifyLastCreate') : studioSay(locale, COPY.create)}
            </Button>
          </div>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}
