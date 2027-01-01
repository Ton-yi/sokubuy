import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useId, useMemo, useState, type ReactNode } from 'react';
import {
  AlertCircle, ArrowRight, ArrowUpRight, Check, ChevronDown, ClipboardPen, Layers, Plus, SearchX, ShoppingBag, Trash2, type LucideIcon,
} from 'lucide-react';
import { formatJstTimeParts } from '../lib/field-task-activity-log-view.ts';
import {
  buildCheckpointExportFilename, collectCheckpointDays, diffCheckpointAgainstCurrent, filterCheckpointDiffByDay,
  formatCheckpointLocation, formatCheckpointPrice, formatCheckpointTaskTitle, serializeTaskCheckpoint,
  type CheckpointDiffResult, type CheckpointFieldDelta, type CheckpointTaskDelta, type CheckpointTaskSnapshot,
  type TaskManualCheckpoint,
} from '../lib/task-manual-checkpoints.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import { getTasksTranslator, tasksCheckpointResultLabel, useTasksMessages } from '../i18n/tasks.ts';

type ChangeCategory = 'added' | 'removed' | 'changed' | 'purchaseProgress';
type DiffFilter = 'all' | ChangeCategory;
type DiffItem = { task: CheckpointTaskSnapshot; delta?: CheckpointTaskDelta };

const categoryOrder: readonly ChangeCategory[] = ['added', 'removed', 'changed', 'purchaseProgress'];

const categoryMeta: Record<ChangeCategory, { labelKey: 'cpDiffCatAdded' | 'cpDiffCatRemoved' | 'cpDiffCatChanged' | 'cpDiffCatPurchase'; tone: string; icon: LucideIcon }> = {
  added: { labelKey: 'cpDiffCatAdded', tone: 'ok', icon: Plus },
  removed: { labelKey: 'cpDiffCatRemoved', tone: 'danger', icon: Trash2 },
  changed: { labelKey: 'cpDiffCatChanged', tone: 'warn', icon: ClipboardPen },
  purchaseProgress: { labelKey: 'cpDiffCatPurchase', tone: 'info', icon: ShoppingBag },
};

/** Cards rendered per category before the reader asks for more. */
const SECTION_PAGE = 60;

function diffItems(diff: CheckpointDiffResult, category: ChangeCategory): DiffItem[] {
  if (category === 'added' || category === 'removed') return diff[category].map(task => ({ task }));
  const deltas: readonly CheckpointTaskDelta[] = diff[category];
  return deltas.map(delta => ({ task: delta.current, delta }));
}

/** The library keeps the event-wide unchanged total when filtering, so a single day is counted here. */
function countUnchangedOnDay(diff: CheckpointDiffResult, currentTasks: readonly CheckpointTaskSnapshot[], day: string): number {
  const touched = new Set<string>();
  for (const task of diff.added) touched.add(task.taskId);
  for (const item of diff.changed) touched.add(item.taskId);
  for (const item of diff.purchaseProgress) touched.add(item.taskId);
  return currentTasks.filter(task => task.eventDay === day && !touched.has(task.taskId)).length;
}

function taskFacts(task: CheckpointTaskSnapshot, locale: SupportedLocale): { label: string; value: string }[] {
  const t = getTasksTranslator(locale);
  const facts: { label: string; value: string }[] = [];
  if (task.itemName.trim()) {
    facts.push(
      { label: t('commonQuantityRequested'), value: `${task.quantityRequested} ${task.unitLabel}` },
      { label: t('commonReferenceUnitPrice'), value: formatCheckpointPrice(task.referenceUnitPriceMinor) },
    );
  }
  if (task.maxUnitPriceMinor !== null) facts.push({ label: t('cpDiffMaxPriceLabel'), value: formatCheckpointPrice(task.maxUnitPriceMinor) });
  if (task.resultStatus !== 'not_recorded') {
    const quantity = task.purchasedQuantity === null ? '' : ` · ${task.purchasedQuantity} ${task.unitLabel}`;
    facts.push({ label: t('cpDiffPurchaseResultLabel'), value: `${tasksCheckpointResultLabel(task.resultStatus, locale)}${quantity}` });
  }
  return facts;
}

function FieldDeltaRow({ delta }: { delta: CheckpointFieldDelta }) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  return <li className="fcp-delta">
    <span className="fcp-delta-label">{delta.label}</span>
    <span className="fcp-delta-values">
      <span className="fal-sr-only">{t('cpDiffFrom')}</span>
      <del className="fcp-old" data-empty={delta.beforeRaw === null || undefined}>{delta.field === 'boothCode' ? displayCode(delta.beforeText) : delta.beforeText}</del>
      <ArrowRight size={13} aria-hidden="true" className="fcp-delta-arrow" />
      <span className="fal-sr-only">{t('cpDiffTo')}</span>
      <ins className="fcp-new" data-empty={delta.afterRaw === null || undefined}>{delta.field === 'boothCode' ? displayCode(delta.afterText) : delta.afterText}</ins>
    </span>
  </li>;
}

function DiffCard({ category, item, onTask }: { category: ChangeCategory; item: DiffItem; onTask?: (taskId: string) => void }) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const titleId = useId();
  const { task, delta } = item;
  const { tone } = categoryMeta[category];
  const where = formatCheckpointLocation({ eventDay: task.eventDay, hallName: task.hallName, boothCode: '' });
  const facts = delta ? [] : taskFacts(task, locale);
  return <li className="fcp-diff" data-tone={tone}>
    <div className="fcp-diff-head">
      <span className="fcp-booth" data-empty={!task.boothCode || undefined}>{displayCode(task.boothCode) || t('cpDiffUnspecifiedBooth')}</span>
      {where && <span className="fcp-where">{where}</span>}
      {delta?.hasBothSpecAndPurchaseChanges && <span className="fcp-tag fcp-cross" data-tone={category === 'changed' ? 'info' : 'warn'}>
        {t(category === 'changed' ? 'cpDiffAlsoHasPurchase' : 'cpDiffAlsoHasSpec')}
      </span>}
    </div>
    <div className="fcp-diff-body">
      <p id={titleId} className="fcp-diff-title">{formatCheckpointTaskTitle(task)}</p>
      {(task.boothName || task.customerName) && <p className="fcp-diff-sub">
        {task.boothName && <span>{task.boothName}</span>}
        {task.customerName && <span><span className="fcp-diff-sub-label">{t('cpDiffCustomerPrefix')}</span>{task.customerName}</span>}
      </p>}
    </div>
    {facts.length > 0 && <dl className="fcp-facts">
      {facts.map(fact => <div key={fact.label} className="fcp-fact"><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
    </dl>}
    {delta && <ul className="fcp-deltas">
      {delta.deltas.map(field => <FieldDeltaRow key={field.field} delta={field} />)}
    </ul>}
    {onTask && category !== 'removed' && <button type="button" className="fcp-open" aria-describedby={titleId}
      onClick={() => onTask(task.taskId)}>
      {t('cpDiffViewTaskBtn')}<ArrowUpRight size={13} aria-hidden="true" />
    </button>}
  </li>;
}

function DiffSection({ category, items, onTask }: { category: ChangeCategory; items: readonly DiffItem[]; onTask?: (taskId: string) => void }) {
  const { t } = useTasksMessages();
  const [limit, setLimit] = useState(SECTION_PAGE);
  const headingId = useId();
  const { labelKey, tone, icon: Icon } = categoryMeta[category];
  const hidden = items.length - limit;
  return <div className="fcp-section" role="group" aria-labelledby={headingId}>
    <p className="fcp-section-head" data-tone={tone}>
      <Icon size={14} aria-hidden="true" className="fcp-section-icon" />
      <span id={headingId} className="fcp-section-label">{t(labelKey)}</span>
      <span className="fcp-section-count">{t('recCountItems', { items: items.length })}</span>
    </p>
    <ul className="fcp-diffs">
      {items.slice(0, limit).map(item => <DiffCard key={item.task.taskId} category={category} item={item} onTask={onTask} />)}
    </ul>
    {hidden > 0 && <button type="button" className="fal-more" onClick={() => setLimit(value => value + SECTION_PAGE)}>
      {t('cpDiffShowMore', { count: hidden })}<ChevronDown size={15} aria-hidden="true" />
    </button>}
  </div>;
}

export type TaskManualCheckpointsDiffProps = {
  baseline: TaskManualCheckpoint;
  currentTasks: readonly CheckpointTaskSnapshot[];
  currentReadAt?: string | null;
  eventDay?: string | null;
  onTask?: (taskId: string) => void;
};

export default function TaskManualCheckpointsDiff({ baseline, currentTasks, currentReadAt, eventDay, onTask }: TaskManualCheckpointsDiffProps) {
  const { t } = useTasksMessages();
  const [filter, setFilter] = useState<DiffFilter>('all');
  const [requestedDay, setRequestedDay] = useState<string | null>(eventDay ?? null);
  const fullDiff = useMemo(() => diffCheckpointAgainstCurrent(baseline.tasks, currentTasks), [baseline, currentTasks]);
  const days = useMemo(() => collectCheckpointDays(baseline.tasks, currentTasks), [baseline, currentTasks]);
  const day = requestedDay && days.includes(requestedDay) ? requestedDay : null;
  const diff = useMemo(() => filterCheckpointDiffByDay(fullDiff, day), [fullDiff, day]);
  const unchangedCount = useMemo(
    () => (day ? countUnchangedOnDay(fullDiff, currentTasks, day) : fullDiff.unchangedCount), [fullDiff, currentTasks, day],
  );
  const baselineTime = formatJstTimeParts(baseline.createdAt);
  const readTime = currentReadAt ? formatJstTimeParts(currentReadAt) : null;
  const total = diff.summary.totalDiffItems;
  const eventTotal = fullDiff.summary.totalDiffItems;
  const sections = categoryOrder
    .filter(category => filter === 'all' || filter === category)
    .map(category => ({ category, items: diffItems(diff, category) }))
    .filter(section => section.items.length > 0);

  return <div className="fcp-compare">
    <div className="fcp-versus">
      <div className="fcp-point">
        <span className="fcp-point-label">{t('cpDiffBaselineHeading')}</span>
        <time className="fcp-point-value" dateTime={baseline.createdAt} title={baselineTime.fullText}>
          {`${baselineTime.dateKey} ${baselineTime.timeText.slice(0, 5)}`}
        </time>
        <span className="fcp-point-count">{t('cpDiffTaskCount', { count: fullDiff.summary.baselineCount })}</span>
      </div>
      <ArrowRight size={16} aria-hidden="true" className="fcp-versus-arrow" />
      <div className="fcp-point" data-live="">
        <span className="fcp-point-label">{t('cpDiffCurrentHeading')}</span>
        <span className="fcp-point-value">{readTime ? t('cpDiffReadAt', { time: readTime.timeText }) : t('cpDiffLastRead')}</span>
        <span className="fcp-point-count">{t('cpDiffTaskCount', { count: fullDiff.summary.currentCount })}</span>
      </div>
    </div>

    {days.length > 0 && <div className="fcp-days" role="group" aria-label={t('cpDiffFilterByDayAria')}>
      <button type="button" className="fal-pill" aria-pressed={day === null} onClick={() => setRequestedDay(null)}>{t('tmFiltAllDays')}</button>
      {days.map(value => <button key={value} type="button" className="fal-pill" aria-pressed={day === value}
        onClick={() => setRequestedDay(value)}>{value}</button>)}
    </div>}

    <div className="fcp-summary">
      <div className="fcp-stats" role="group" aria-label={t('cpDiffFilterByCatAria')}>
        <button type="button" className="fcp-stat" data-tone="accent" data-all="" data-zero={total === 0 || undefined}
          aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
          <Layers size={14} aria-hidden="true" className="fcp-stat-icon" />
          <span className="fcp-stat-label">{t('cpDiffAllChanges')}</span>
          <span className="fcp-stat-count">{total}</span>
        </button>
        {categoryOrder.map(category => {
          const { labelKey, tone, icon: Icon } = categoryMeta[category];
          const count = diff[category].length;
          return <button key={category} type="button" className="fcp-stat" data-tone={tone} data-zero={count === 0 || undefined}
            aria-pressed={filter === category} onClick={() => setFilter(category)}>
            <Icon size={14} aria-hidden="true" className="fcp-stat-icon" />
            <span className="fcp-stat-label">{t(labelKey)}</span>
            <span className="fcp-stat-count">{count}</span>
          </button>;
        })}
      </div>
      <span className="fcp-tag fcp-unchanged" data-tone="muted">
        <Check size={12} aria-hidden="true" />{t('cpDiffUnchangedCount', { count: unchangedCount })}
      </span>
    </div>

    {sections.map(({ category, items }) => <DiffSection key={category} category={category} items={items} onTask={onTask} />)}

    {eventTotal === 0 && <div className="fcp-same" data-tone="ok">
      <span className="fcp-same-icon" aria-hidden="true"><Check size={20} /></span>
      <p className="fcp-same-title">{t('cpDiffIdenticalTitle')}</p>
      <p className="fcp-same-text">{t('cpDiffIdenticalScope')}</p>
    </div>}
    {eventTotal > 0 && total === 0 && <div className="fcp-same" data-tone="ok">
      <span className="fcp-same-icon" aria-hidden="true"><Check size={20} /></span>
      <p className="fcp-same-title">{t('cpDiffDayIdenticalTitle', { day: day ?? '' })}</p>
      <p className="fcp-same-text">{t('cpDiffOtherDaysChanges', { count: eventTotal })}</p>
      <button type="button" className="fal-ghost" onClick={() => setRequestedDay(null)}>{t('cpDiffViewAllDays')}</button>
    </div>}
    {total > 0 && sections.length === 0 && <div className="fal-empty">
      <span className="fal-empty-icon" aria-hidden="true"><SearchX size={20} /></span>
      <p className="fal-empty-text">{t('cpDiffCatEmpty')}</p>
      <button type="button" className="fal-ghost" onClick={() => setFilter('all')}>{t('cpDiffViewAllChanges')}</button>
    </div>}
  </div>;
}

const accountIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

export function creatorLabel(createdBy: string, userId: string, locale: SupportedLocale = 'zh-CN'): string {
  const t = getTasksTranslator(locale);
  if (createdBy === userId) return t('cpDiffCreatorSelf');
  return !createdBy.trim() || accountIdPattern.test(createdBy) ? t('cpDiffCreatorOther') : t('cpDiffCreatorNamed', { name: createdBy });
}

export function downloadCheckpoint(checkpoint: TaskManualCheckpoint) {
  const url = URL.createObjectURL(new Blob([serializeTaskCheckpoint(checkpoint)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = buildCheckpointExportFilename(checkpoint);
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ErrorNote({ text, children }: { text: string; children?: ReactNode }) {
  return <div className="fal-error" role="alert">
    <AlertCircle size={16} aria-hidden="true" className="fal-error-icon" />
    <p className="fal-error-text">{text}</p>
    {children}
  </div>;
}

export function CheckpointCard({ checkpoint, active, meta, badge, warning, onSelect, children }: {
  checkpoint: TaskManualCheckpoint; active: boolean; meta: string; badge?: string; warning?: string | null;
  onSelect: () => void; children: ReactNode;
}) {
  const { t } = useTasksMessages();
  const noteId = useId();
  const time = formatJstTimeParts(checkpoint.createdAt);
  return <li className="fcp-card" data-active={active || undefined}>
    <div className="fcp-card-top">
      <button type="button" className="fcp-card-select" aria-pressed={active} aria-describedby={noteId} onClick={onSelect}>
        <time className="fcp-card-time" dateTime={checkpoint.createdAt} title={time.fullText}>
          <span className="fcp-card-clock">{time.timeText.slice(0, 5)}</span>
          <span className="fcp-card-date">{time.dateKey}</span>
        </time>
        <span className="fal-sr-only">{t('cpDiffViewDiffBtn')}</span>
      </button>
      {active && <span className="fcp-tag" data-tone="accent"><Check size={12} aria-hidden="true" />{t('cpDiffComparingBadge')}</span>}
    </div>
    {badge && <span className="fcp-tag" data-tone="warn">{badge}</span>}
    <p id={noteId} className="fcp-card-note" data-empty={!checkpoint.note || undefined}>{checkpoint.note || t('cpDiffNoNote')}</p>
    <p className="fcp-card-meta">{meta}</p>
    {warning && <p className="fcp-callout" data-tone="warn">
      <AlertCircle size={14} aria-hidden="true" className="fcp-callout-icon" /><span>{warning}</span>
    </p>}
    <div className="fcp-card-actions">{children}</div>
  </li>;
}
