import './event-readiness-strip.css';
import { useId, useState } from 'react';
import { Check, ChevronDown, Map as MapIcon, Plus, UserPlus } from 'lucide-react';
import { useWorkspaceMessages, type WorkspaceMessageKey, type WorkspaceTranslator } from '../../i18n/workspace.ts';

export type EventReadinessStepKey = 'created' | 'halls' | 'maps' | 'tasks';

export interface EventReadinessInput {
  hallsCount: number;
  mapsCount: number;
  tasksCount: number;
  /** The team has run an event before, so the steps are familiar and start folded. */
  hasCompletedHistory?: boolean;
}

export interface EventReadinessStep {
  key: EventReadinessStepKey;
  done: boolean;
}

export interface EventReadinessEvaluation {
  steps: readonly EventReadinessStep[];
  completedCount: number;
  totalCount: 4;
  allReady: boolean;
  defaultCompact: boolean;
}

/** Four fixed steps. Inviting members is optional, so it is not one of them and never holds back 4/4. */
export function evaluateEventReadiness({ hallsCount, mapsCount, tasksCount, hasCompletedHistory }: EventReadinessInput): EventReadinessEvaluation {
  const steps: EventReadinessStep[] = [
    { key: 'created', done: true },
    // A map always belongs to a hall, so having one settles the hall as well.
    { key: 'halls', done: hallsCount > 0 || mapsCount > 0 },
    { key: 'maps', done: mapsCount > 0 },
    { key: 'tasks', done: tasksCount > 0 },
  ];
  const completedCount = steps.filter(step => step.done).length;
  return { steps, completedCount, totalCount: 4, allReady: completedCount === 4, defaultCompact: Boolean(hasCompletedHistory) };
}

const STEP_LABELS = {
  created: 'readyStepCreate',
  halls: 'readyStepHalls',
  maps: 'readyStepMaps',
  tasks: 'readyStepTasks',
} as const satisfies Record<EventReadinessStepKey, WorkspaceMessageKey>;

/** Stands in for the step name, so "Next:" can be styled apart from it and dropped on narrow screens. */
const STEP_SLOT = '\n';

export interface EventReadinessStripProps extends EventReadinessInput {
  canManageEvent?: boolean;
  onOpenMaps?: () => void;
  onOpenTasks?: () => void;
  onOpenMembers?: () => void;
  className?: string;
}

function StepAction({ step, lead, open, t }: { step: EventReadinessStepKey; lead: boolean; open: () => void; t: WorkspaceTranslator }) {
  const adds = step === 'tasks';
  const Icon = adds ? Plus : MapIcon;
  const label = t(adds ? 'readyActionAddTask' : 'readyActionPickMap');
  return (
    <button type="button" className="ev-ready-chip" data-lead={lead ? '' : undefined} aria-label={`${label}, ${t(STEP_LABELS[step])}`} onClick={() => open()}>
      <Icon size={14} aria-hidden="true" />{label}
    </button>
  );
}

/** Setup progress for one event. Renders nothing once all four steps are done. */
export function EventReadinessStrip({
  hallsCount, mapsCount, tasksCount, hasCompletedHistory, canManageEvent = false, onOpenMaps, onOpenTasks, onOpenMembers, className,
}: EventReadinessStripProps) {
  const { t } = useWorkspaceMessages();
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const { steps, completedCount, totalCount, allReady, defaultCompact } = evaluateEventReadiness({ hallsCount, mapsCount, tasksCount, hasCompletedHistory });
  if (allReady) return null;

  const compact = defaultCompact && !expanded;
  const pickMap = canManageEvent ? onOpenMaps : undefined;
  const addTask = canManageEvent ? onOpenTasks : undefined;
  const actions: Record<EventReadinessStepKey, (() => void) | undefined> = { created: undefined, halls: pickMap, maps: pickMap, tasks: addTask };

  const next = steps.find(step => !step.done);
  const nextAction = next ? actions[next.key] : undefined;
  // Halls share the map picker, so that step is a plain link and only the map step carries the button.
  const leadKey = steps.find(step => !step.done && step.key !== 'halls' && actions[step.key])?.key;

  const [nextLead = '', nextTail = ''] = t('readyCompactNextLabel', { step: STEP_SLOT }).split(STEP_SLOT);
  const toggleLabel = t(compact ? 'readyExpandAria' : 'readyCollapseAria');

  return (
    <section className={['ev-ready-strip', compact ? 'is-compact' : '', className ?? ''].filter(Boolean).join(' ')} aria-label={t('readyRegionAria')}>
      <div className="ev-ready-head">
        <strong className="ev-ready-title">{t('readyTitle', { done: completedCount, total: totalCount })}</strong>
        {compact ? (
          <p className="ev-ready-next">
            {next ? <><span className="ev-ready-next-lead">{nextLead}</span><b>{t(STEP_LABELS[next.key])}</b>{nextTail}</> : null}
          </p>
        ) : (
          <span className="ev-ready-track" aria-hidden="true">
            {steps.map((step, index) => <i key={step.key} data-on={index < completedCount ? '' : undefined} />)}
          </span>
        )}
        {compact && next && nextAction ? <StepAction step={next.key} lead open={nextAction} t={t} /> : null}
        {defaultCompact ? (
          <button
            type="button"
            className="ev-ready-toggle"
            aria-expanded={!compact}
            aria-controls={compact ? undefined : bodyId}
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={() => setExpanded(value => !value)}
          >
            <ChevronDown size={18} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {compact ? null : (
        <div className="ev-ready-body" id={bodyId}>
          <ol className="ev-ready-steps">
            {steps.map(({ key, done }) => {
              const open = done ? undefined : actions[key];
              const label = t(STEP_LABELS[key]);
              return (
                <li key={key} className="ev-ready-step" data-done={done} aria-current={key === next?.key ? 'step' : undefined}>
                  {done
                    ? <span className="ev-ready-mark" role="img" aria-label={t('commonDone')}><Check size={13} strokeWidth={3} aria-hidden="true" /></span>
                    : <span className="ev-ready-mark" aria-hidden="true" />}
                  {key === 'halls' && open
                    ? <button type="button" className="ev-ready-link" onClick={() => open()}>{label}</button>
                    : <span className="ev-ready-label">{label}</span>}
                  {key !== 'halls' && open ? <StepAction step={key} lead={key === leadKey} open={open} t={t} /> : null}
                </li>
              );
            })}
          </ol>
          {onOpenMembers && canManageEvent ? (
            <button type="button" className="ev-ready-optional" onClick={() => onOpenMembers()}>
              <UserPlus size={14} aria-hidden="true" />{t('readyOptionalMembers')}
            </button>
          ) : null}
        </div>
      )}
    </section>
  );
}

export default EventReadinessStrip;
