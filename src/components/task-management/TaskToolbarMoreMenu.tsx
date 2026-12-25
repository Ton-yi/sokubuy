import { ClipboardCheck, FileSpreadsheet, FileUp, Link2, MoreHorizontal } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import {
  Button, Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator, MenuTrigger,
} from '../../ui/index.ts';

export interface TaskToolbarMoreMenuProps {
  scene: 'crisp' | 'expressive';
  /** Phones show the icon only; the accessible name stays the same. */
  isMobile: boolean;
  writable: boolean;
  hasCatalog: boolean;
  onExportExcel: () => void;
  onImportExcel: () => void;
  onOpenPortalLinks?: () => void;
  reviewActive?: boolean;
  reviewDisabled?: boolean;
  /** Pass only when the toolbar has no review button of its own. */
  onToggleReview?: () => void;
}

/** Low-frequency task toolbar actions: Excel import/export, customer sharing and, optionally, review mode. */
export default function TaskToolbarMoreMenu({
  scene, isMobile, writable, hasCatalog, onExportExcel, onImportExcel, onOpenPortalLinks,
  reviewActive = false, reviewDisabled = false, onToggleReview,
}: TaskToolbarMoreMenuProps) {
  const { t } = useTasksMessages();

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button variant="secondary" size="sm" scene={scene} className="task-management-more-btn"
            aria-label={t('tmToolbarMoreAria')} title={t('tmToolbarMoreBtn')} />
        }
      >
        <MoreHorizontal size={15} aria-hidden="true" />
        {!isMobile && <span>{t('tmToolbarMoreBtn')}</span>}
      </MenuTrigger>
      <MenuContent scene={scene} align={isMobile ? 'end' : 'start'}>
        <MenuGroup>
          <MenuGroupLabel>{t('tmToolbarGroupData')}</MenuGroupLabel>
          <MenuItem title={t('tmExcelExportTitle')} onClick={onExportExcel}>
            <FileSpreadsheet size={14} aria-hidden="true" />{t('tmExcelExportBtn')}
          </MenuItem>
          <MenuItem title={t(writable ? 'tmExcelImportTitle' : 'tmCannotWriteTasks')}
            disabled={!writable || !hasCatalog} onClick={onImportExcel}>
            <FileUp size={14} aria-hidden="true" />{t('tmExcelImportBtn')}
          </MenuItem>
        </MenuGroup>
        {(onOpenPortalLinks || onToggleReview) && <>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>{t('tmToolbarGroupShare')}</MenuGroupLabel>
            {onOpenPortalLinks && <MenuItem onClick={onOpenPortalLinks}>
              <Link2 size={14} aria-hidden="true" />{t('tmCustomerShare')}
            </MenuItem>}
            {onToggleReview && <MenuItem disabled={reviewDisabled} onClick={onToggleReview}>
              <ClipboardCheck size={14} aria-hidden="true" />{t(reviewActive ? 'tmReviewExitTitle' : 'tmReviewEnterBtn')}
            </MenuItem>}
          </MenuGroup>
        </>}
      </MenuContent>
    </Menu>
  );
}
