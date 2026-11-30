import { PRIORITY_SHORT_LABELS, type DemandPriority } from '../domain/priority.ts';
import './live-field-task-card.css';

export function FieldPriorityPill({ priority }: { priority?: DemandPriority }) {
  if (!priority || priority === 'normal') return null;
  return <span className="field-priority-pill" data-priority={priority}>{PRIORITY_SHORT_LABELS[priority]}</span>;
}
