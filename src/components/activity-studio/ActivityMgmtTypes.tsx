import { useId, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { EventPriorityMode, ResolvedPriorityDisplayStyle } from '../../domain/priority.ts';
import type { ActivityRecordCounts, ActivityStatus } from '../../lib/activity-lifecycle.ts';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import type { EventPreferences } from '../../lib/event-preferences.ts';
import type { TeamActivityEntry } from '../../lib/workspace-directory.ts';
import { useWorkspaceMessages, workspaceFormatTokyoDateTime } from '../../i18n/workspace.ts';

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
    searchKeywords?: string | null;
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
  bannerUrl?: string | null | undefined;
  disabled?: boolean;
  onUpdated: () => void;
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

export interface ActivitySwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean | undefined;
  id?: string | undefined;
  'aria-label'?: string | undefined;
  'aria-describedby'?: string | undefined;
  'aria-controls'?: string | undefined;
}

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

export function LifecycleBar({ startLabel, endLabel, startsAt, endsAt, startCaption, endCaption, note, title }: {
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

export function nextIsoDate(value: string | undefined): string {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value) : null;
  if (!match) return '';
  const next = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1));
  return Number.isNaN(next.getTime()) ? '' : next.toISOString().slice(0, 10);
}
