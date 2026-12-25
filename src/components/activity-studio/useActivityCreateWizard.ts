import { useEffect, useMemo, useRef, useState } from 'react';
import {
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
} from '../../lib/activity-create-wizard.ts';
import { draftDayHours, maxEventDays, type DayHours } from '../../lib/event-calendar.ts';
import { isValidEventOfficialUrl } from '../../lib/event-official-url.ts';
import type { MapCatalog } from '../../lib/map-management.ts';
import {
  useWorkspaceMessages,
  workspaceActivityStatusLabel,
  workspaceCreateStepMeta,
  workspaceSummarizePortalDefaults,
} from '../../i18n/workspace.ts';
import type { ActivityCreatePanelProps } from '../ActivityCreatePanel.tsx';
import {
  EDITABLE_STEPS,
  REQUIRED_STEPS,
  hasAnyTime,
  isStepId,
  localizeSummaryHall,
  localizeWizardIssue,
  type BadgeStatus,
  type EditableStep,
  type StepFlags,
} from './ActivityCreateHelpers.tsx';

export function useActivityCreateWizard(props: ActivityCreatePanelProps) {
  const { t, locale } = useWorkspaceMessages();
  const {
    open, onOpenChange, teamId, busy, creating, pendingEvent,
    eventName, searchKeywords = '', officialUrl = '', bannerFile = null,
    initialStatus, priorityMode, portalDefaults, passphrase,
    dates, onDatesChange, hours, onHoursChange,
    locations, memberIds, roster, hasDraft = false, onResetDraft, onCancel,
  } = props;

  const settingsDisabled = busy || Boolean(pendingEvent);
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
  const [resetSignal, setResetSignal] = useState(0);
  const [bannerPreviewUrl, setBannerPreviewUrl] = useState<string | null>(null);
  const stashedHours = useRef<(DayHours | undefined)[] | null>(null);
  const panelsRef = useRef<HTMLDivElement>(null);

  const scrollToTop = () => {
    const body = panelsRef.current?.closest('.activity-create-scroll');
    if (body) body.scrollTop = 0;
  };

  useEffect(() => {
    if (!bannerFile) { setBannerPreviewUrl(null); return; }
    const url = URL.createObjectURL(bannerFile);
    setBannerPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [bannerFile]);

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

  const pendingId = pendingEvent?.id ?? null;
  const lastPendingId = useRef(pendingId);
  useEffect(() => {
    if (pendingId && pendingId !== lastPendingId.current && open) setActiveStep('review');
    lastPendingId.current = pendingId;
  }, [pendingId, open]);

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

  useEffect(() => {
    if (!open || !hasDraft) setConfirmReset(false);
  }, [open, hasDraft]);

  useEffect(() => {
    setVisitedSteps(prev => (prev[activeStep] ? prev : { ...prev, [activeStep]: true }));
    scrollToTop();
  }, [activeStep]); // eslint-disable-line react-hooks/exhaustive-deps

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
    eventName, searchKeywords, officialUrl, initialStatus, bannerFile, dates, hours, locations,
    priorityMode, portalDefaults, portalExpiryInvalid, passphrase, memberIds,
    rosterLoaded: Boolean(roster?.members), rosterError: roster?.error, pendingEvent,
  }), [eventName, searchKeywords, officialUrl, initialStatus, bannerFile, dates, hours, locations,
    priorityMode, portalDefaults, portalExpiryInvalid, passphrase, memberIds, roster, pendingEvent]);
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
        passphraseLabel = passphrase.trim() ? t('actSumPassphrasePendingRefilled') : t('actSumPassphrasePendingBlank');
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

  const goToStep = (step: ActivityCreateStepId) => setActiveStep(step);
  const markAttempted = (step: ActivityCreateStepId) => {
    setAttemptedSteps(prev => (prev[step] ? prev : { ...prev, [step]: true }));
  };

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

  const showIssues = (step: EditableStep): boolean => evaluation.stepIssues[step].length > 0
    && Boolean(attemptedSteps[step] || evaluation.stepStatuses[step] === 'error');

  function badgeStatus(step: ActivityCreateStepId): BadgeStatus {
    if (step === 'review') return 'idle';
    const status = evaluation.stepStatuses[step];
    const seen = Boolean(visitedSteps[step] || attemptedSteps[step]);
    if (status === 'error' && (seen || pendingEvent)) return 'error';
    if (status === 'incomplete' && attemptedSteps[step]) return 'warn';
    if (status === 'complete' && (REQUIRED_STEPS.has(step) || seen || pendingEvent)) return 'complete';
    return 'idle';
  }

  const alignedHours = (): (DayHours | undefined)[] => dates.map((_, index) => hours[index]);
  const updateDate = (index: number, value: string) => {
    if (dates[index] === value) return;
    onDatesChange(dates.map((day, dayIndex) => (dayIndex === index ? value : day)));
  };
  const updateDayHours = (index: number, patch: Partial<DayHours>) => {
    const next = alignedHours();
    next[index] = { ...draftDayHours(hours, index), ...patch };
    onHoursChange(next);
  };
  const addDay = () => {
    if (editLocked || dates.length >= maxEventDays) return;
    const next = appendWizardScheduleDay(dates, hours, stashedHours.current);
    stashedHours.current = next.stashedHours;
    onDatesChange(next.dates);
    onHoursChange(timesEnabled ? next.hours : []);
  };
  const removeDay = (index: number) => {
    if (editLocked || dates.length <= 1) return;
    const next = removeWizardScheduleDay(dates, hours, index, stashedHours.current);
    stashedHours.current = next.stashedHours;
    onDatesChange(next.dates);
    onHoursChange(timesEnabled ? next.hours : []);
  };
  const toggleTimes = (next: boolean) => {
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
  };

  const memberStepMessages = localizedStepIssues.members.filter(message => message !== roster?.error);
  const issueGroups = EDITABLE_STEPS
    .map(step => ({ step, messages: localizedStepIssues[step] }))
    .filter(group => group.messages.length > 0);
  const canResetDraft = Boolean(!pendingEvent && hasDraft && onResetDraft);

  return {
    t, locale, editLocked, members, configurePassphrase,
    activeStep, confirmReset, setConfirmReset, timesEnabled, setCatalog,
    portalExpiryInvalid, setPortalExpiryInvalid, passphraseClearedNotice,
    resetSignal, bannerPreviewUrl, panelsRef,
    evaluation, officialUrlInvalid, scheduleSummary, locationsSummary,
    portalSummary, lockedMemberIds, membersSummary, localizedStepIssues,
    activeMeta, prevStep, statusMatchesPlan, effectiveStatusText,
    goToStep, markAttempted, handleNextStep, handleOpenChange, confirmResetDraft,
    showIssues, badgeStatus, updateDate, updateDayHours, addDay, removeDay, toggleTimes,
    memberStepMessages, issueGroups, canResetDraft,
  };
}
