import { ClipboardCheck, FileSpreadsheet, FileUp, Layers, Link2, Sparkles } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { MoreMenu, type MoreMenuItem } from '../../ui/index.ts';

export interface TaskToolbarMoreMenuProps {
  scene: 'crisp' | 'expressive';
  /** Phones show the icon only; the accessible name stays the same. */
  isMobile: boolean;
  writable: boolean;
  hasCatalog: boolean;
  onExportExcel: () => void;
  onImportExcel: () => void;
  onOpenPortalLinks?: () => void;
  missingCatalogCount?: number;
  onOpenBatchCatalogFinder?: () => void;
  /** Falls back to `writable && hasCatalog` when omitted. */
  canAdd?: boolean;
  onOpenBulkAi?: () => void;
  reviewActive?: boolean;
  reviewDisabled?: boolean;
  /** Pass only when the toolbar has no review button of its own. */
  onToggleReview?: () => void;
}

/** Low-frequency task toolbar actions: Excel import/export, customer sharing and, optionally, review mode. */
export default function TaskToolbarMoreMenu({
  scene, isMobile, writable, hasCatalog, onExportExcel, onImportExcel, onOpenPortalLinks,
  missingCatalogCount = 0, onOpenBatchCatalogFinder,
  canAdd, onOpenBulkAi,
  reviewActive = false, reviewDisabled = false, onToggleReview,
}: TaskToolbarMoreMenuProps) {
  const { t } = useTasksMessages();

  const items: MoreMenuItem[] = [
    {
      id: 'portal-links',
      group: 'common',
      label: t('tmCustomerShare'),
      icon: <Link2 size={14} aria-hidden="true" />,
      hidden: !onOpenPortalLinks,
      onSelect: () => onOpenPortalLinks?.(),
    },
    {
      id: 'review',
      group: 'common',
      label: t(reviewActive ? 'tmReviewExitTitle' : 'tmReviewEnterBtn'),
      icon: <ClipboardCheck size={14} aria-hidden="true" />,
      hidden: !onToggleReview,
      disabled: reviewDisabled,
      onSelect: () => onToggleReview?.(),
    },
    {
      id: 'batch-catalog-finder',
      group: 'common',
      label: t('cfBatchMenuBtn', { count: missingCatalogCount }),
      title: t('cfBatchMenuTitle'),
      icon: <Sparkles size={14} aria-hidden="true" />,
      hidden: !onOpenBatchCatalogFinder,
      disabled: !writable || missingCatalogCount === 0,
      disabledReason: !writable ? t('tmCannotWriteTasks') : missingCatalogCount === 0 ? t('cfBatchEmpty') : undefined,
      onSelect: () => onOpenBatchCatalogFinder?.(),
    },
    {
      id: 'bulk-ai-entry',
      group: 'common',
      label: t('tbaMenuBtn'),
      title: t('tbaMenuTitle'),
      icon: <Layers size={14} aria-hidden="true" />,
      hidden: !onOpenBulkAi,
      disabled: !(canAdd ?? (writable && hasCatalog)),
      disabledReason: !writable ? t('tmCannotWriteTasks') : !hasCatalog ? t('tbaMenuNoCatalog') : undefined,
      onSelect: () => onOpenBulkAi?.(),
    },
    {
      id: 'export-excel',
      group: 'share',
      label: t('tmExcelExportBtn'),
      title: t('tmExcelExportTitle'),
      icon: <FileSpreadsheet size={14} aria-hidden="true" />,
      onSelect: onExportExcel,
    },
    {
      id: 'import-excel',
      group: 'share',
      label: t('tmExcelImportBtn'),
      title: t('tmExcelImportTitle'),
      icon: <FileUp size={14} aria-hidden="true" />,
      disabled: !writable || !hasCatalog,
      disabledReason: !writable ? t('tmCannotWriteTasks') : undefined,
      onSelect: onImportExcel,
    },
  ];

  return (
    <MoreMenu
      items={items}
      sectionLabels={{ common: t('tmToolbarGroupShare'), share: t('tmToolbarGroupData') }}
      ariaLabel={t('tmToolbarMoreAria')}
      title={t('tmToolbarMoreBtn')}
      triggerLabel={!isMobile ? t('tmToolbarMoreBtn') : undefined}
      triggerClassName="task-management-more-btn"
      variant="secondary"
      size="sm"
      scene={scene}
      align={isMobile ? 'end' : 'start'}
    />
  );
}
