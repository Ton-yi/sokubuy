import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useMemo, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import type { ReconciliationLine } from '../../lib/field-reconciliation.ts';
import { buildTaskDemandGalleryEntries, type TaskDemandGalleryEntry } from '../../lib/field-task-images.ts';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import FieldCachedImage from '../FieldCachedImage.tsx';
import { useReconciliationV2Copy } from './reconciliation-v2-i18n.ts';

export type OpenedImages = { entries: TaskDemandGalleryEntry[]; opener: HTMLElement };

/** Cover of the row's task: catalog page, then product picture, then booth photo. The viewer pages through all of them. */
export function LedgerThumbnail({ task, line, scope, onOpen }: {
  task: ManagedTask; line: ReconciliationLine; scope?: TaskManagementScope; onOpen: (images: OpenedImages) => void;
}) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { r } = useReconciliationV2Copy();
  const [failedId, setFailedId] = useState<string>();
  // Stored files need the scope to be signed. Without it only direct links can be shown.
  const entries = useMemo(() => buildTaskDemandGalleryEntries(task.row)
    .filter(({ kind, image }) => kind !== 'note' && Boolean(scope || image.url)), [task.row, scope]);
  const cover = entries[0];
  if (!cover) return null;
  const item = line.itemName.trim() || t('commonPureBoothTask');
  const path = scope ? cover.image.path : undefined;
  return <button type="button" className="rv2-thumb" aria-label={r('ledgerThumbAria', { item })} onClick={event => {
    event.stopPropagation();
    setFailedId(undefined);
    const title = `${displayCode(line.boothCode) || t('commonUnlocatedBooth')} · ${item}`;
    onOpen({ entries: entries.map(entry => ({ ...entry, label: title })), opener: event.currentTarget });
  }}>
    {failedId === cover.id ? <ImageIcon size={15} aria-hidden="true" />
      : <FieldCachedImage key={cover.id} resource={scope && { scope, bucket: 'stallrun-demand-images', path }} src={path ? undefined : cover.image.url}
        alt="" draggable={false} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailedId(cover.id)} />}
  </button>;
}
