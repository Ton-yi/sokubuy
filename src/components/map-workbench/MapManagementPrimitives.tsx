import { useEffect, useId, useRef, type DragEvent, type ReactNode } from 'react';
import { Archive, ArrowRight, LayoutGrid, Pencil, Pin, RefreshCw, Trash2, X } from 'lucide-react';
import { draftBoothCount, type CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import { useMapsMessages } from '../../i18n/maps.ts';
import { MoreMenu, type MoreMenuItem } from '../../ui/index.ts';
import { LazyMapGeometryPreview } from '../MapGeometryPreview.tsx';

export type DeleteAction = { label: string; shortLabel?: string; onClick: () => void };

export type RevisionUpdate = {
  heading: string;
  detail: string;
  activitySync?: boolean;
  primary?: { label: string; icon?: ReactNode; onClick: () => void };
};

/**
 * Card toolbar action. Non-primary extras render as icon-only tools (full `label` in aria-label / title);
 * `variant: 'primary'` and `lead` extras render as the right-anchored CTA showing `shortLabel`.
 */
export type TemplateCardExtra = {
  label: string; shortLabel?: string; icon?: ReactNode; onClick: () => void; variant?: 'link' | 'button' | 'primary'; lead?: boolean;
};

export function Dialog({ title, subtitle, blocked, onClose, children }: {
  title: string; subtitle?: string; blocked: boolean; onClose: () => void; children: ReactNode;
}) {
  const { t } = useMapsMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);
  return <dialog ref={dialog} className="map-management-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!blocked) onClose(); }}>
    <div className="map-management-dialog-heading">
      <div>{subtitle && <p>{subtitle}</p>}<h3 id={titleId}>{title}</h3></div>
      <button type="button" className="map-management-icon" aria-label={t('mgmtCloseDialogAria')} disabled={blocked} onClick={onClose}><X size={19} /></button>
    </div>
    {children}
  </dialog>;
}

export function DeleteButton({ action, disabled, describedBy }: {
  action: DeleteAction; disabled: boolean; describedBy?: string;
}) {
  return <button type="button" className="map-management-icon map-management-danger" disabled={disabled}
    aria-label={action.label} title={action.label} aria-describedby={describedBy}
    onClick={action.onClick}><Trash2 size={14} /></button>;
}

/** On-demand, dismissible notice shown only after a blocked venue/hall removal click. */
export function RemovalFeedback({ id, reason, onDismiss }: { id: string; reason: string; onDismiss: () => void }) {
  const { t } = useMapsMessages();
  return <div id={id} className="map-management-removal-feedback" role="status">
    <span>{reason}</span>
    <button type="button" className="map-management-icon" aria-label={t('mgmtCloseHint')} title={t('mgmtCloseHint')} onClick={onDismiss}><X size={13} aria-hidden="true" /></button>
  </div>;
}

export function CatalogueOption({ name, detail, icon, action, disabled, onSelect, deleteAction, deleteDisabled }: {
  name: string; detail?: string; icon?: ReactNode; action?: ReactNode; disabled: boolean; onSelect: () => void;
  deleteAction?: DeleteAction; deleteDisabled: boolean;
}) {
  return <div className="map-management-picker-option">
    <button className="map-management-row" type="button" disabled={disabled} onClick={onSelect}>
      {icon}<span><strong>{name}</strong>{detail && <small>{detail}</small>}</span>{action}
    </button>
    {deleteAction && <DeleteButton action={deleteAction} disabled={deleteDisabled} />}
  </div>;
}

export function TemplateCard({ template, blocked, canEdit, onPreview, onEdit, editLabel, deleteAction, inlineAction, apply, summary, uses, usesStale, update, extras, singleRowActions, onLoadDraftFile,
  moreItems, moreAriaLabel, archived, pinned, draggable, onDragStart, onDragEnd }: {
  template: CloudMapDraft; blocked: boolean; canEdit: boolean; onPreview: () => void; onEdit?: () => void; editLabel?: string;
  deleteAction?: DeleteAction;
  inlineAction?: ReactNode;
  apply?: { label: string; shortLabel?: string; onClick: () => void };
  summary?: string;
  uses?: string;
  usesStale?: boolean;
  update?: RevisionUpdate;
  extras?: readonly TemplateCardExtra[];
  singleRowActions?: boolean;
  onLoadDraftFile?: (draft: CloudMapDraft, signal: AbortSignal) => Promise<CloudMapDraft>;
  /**
   * Switches the toolbar to one primary button plus the ⋯ menu. The button is the first available of
   * `update.primary`, `apply`, a primary extra, the lead extra, then edit. No other action prop renders
   * in this mode, so list the remaining actions here.
   */
  moreItems?: readonly MoreMenuItem[];
  moreAriaLabel?: string;
  archived?: boolean;
  pinned?: boolean;
  draggable?: boolean;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
  onDragEnd?: () => void;
}) {
  const { t } = useMapsMessages();
  const compact = Boolean(singleRowActions && apply);
  const primaryExtras = extras?.filter(extra => extra.variant === 'primary') ?? [];
  const leadExtra = !apply && !primaryExtras.length ? extras?.find(extra => extra.lead) : undefined;
  const toolExtras = extras?.filter(extra => extra.variant !== 'primary' && extra !== leadExtra) ?? [];
  const editable = Boolean(onEdit && canEdit);
  const editIsCta = editable && !apply && !primaryExtras.length && !leadExtra;
  const editText = editLabel ?? t('mgmtEditTemplate');
  const primaryExtra = primaryExtras[0] ?? leadExtra;
  const menuCta: (TemplateCardExtra & { soft?: string }) | undefined = !moreItems ? undefined
    : update?.primary ?? (apply ? { ...apply, icon: <ArrowRight size={14} aria-hidden="true" /> }
      : primaryExtra ? { ...primaryExtra, soft: primaryExtra === leadExtra ? 'is-lead' : undefined }
        : editable && onEdit ? { label: editText, shortLabel: t('mgmtEditShort'), icon: <Pencil size={13} aria-hidden="true" />, onClick: onEdit, soft: 'is-edit' }
          : undefined);
  const hasToolbar = moreItems ? Boolean(menuCta) || moreItems.some(item => !item.hidden)
    : Boolean(editable || extras?.length || deleteAction || inlineAction || apply);
  return <article className={`map-management-template${update ? ' has-update' : ''}${update?.activitySync ? ' has-activity-sync' : ''}`}
    data-archived={archived || undefined} data-pinned={pinned || undefined}
    draggable={draggable && !blocked ? true : undefined} onDragStart={onDragStart} onDragEnd={onDragEnd}>
    {update && <div className={`map-management-template-update${update.activitySync ? ' is-activity-sync' : ''}`} role="status">
      <RefreshCw size={14} aria-hidden="true" />
      <span><strong>{update.heading}</strong><small>{update.detail}</small></span>
      {update.primary && !moreItems && <button type="button" className="map-management-button is-primary" disabled={blocked} onClick={update.primary.onClick}>
        {update.primary.icon}{update.primary.label}</button>}
    </div>}
    <button type="button" className="map-management-template-preview" disabled={blocked} onClick={onPreview} aria-label={t('mgmtPreviewAria', { name: template.file.name })}>
      <LazyMapGeometryPreview draft={template} onLoadDraftFile={onLoadDraftFile} />
      <span className="map-management-template-copy"><strong>{template.file.name}</strong>
        <span className="map-management-template-meta">
          {pinned && <span className="map-management-meta-chip is-pinned" aria-hidden="true"><Pin size={11} /></span>}
          <span className="map-management-meta-chip"><LayoutGrid size={11} aria-hidden="true" />{t('mgmtBoothCount', { count: draftBoothCount(template) })}</span>
          <span className="map-management-meta-chip is-revision">{summary ?? t('mgmtRevision', { revision: template.revision })}</span>
          {archived && <span className="map-management-meta-chip is-archived"><Archive size={11} aria-hidden="true" />{t('cardArchivedBadge')}</span>}
        </span>
        {uses && <small className={`map-management-template-live${usesStale ? ' is-stale' : ''}`}>{uses}</small>}
      </span>
    </button>
    {hasToolbar && <div className={`map-management-template-actions${compact ? ' is-single-row' : ''} map-ux-actions map-card-toolbar`}>
      {moreItems ? <>
        {menuCta && <button type="button" data-tool="cta" disabled={blocked} aria-label={menuCta.label} title={menuCta.label} onClick={menuCta.onClick}
          className={menuCta.soft ? `map-management-link ${menuCta.soft}` : 'map-management-button is-primary map-management-card-primary'}>
          {menuCta.icon}<span className="map-card-cta-text">{menuCta.shortLabel ?? menuCta.label}</span>
        </button>}
        <MoreMenu ariaLabel={moreAriaLabel ?? t('cardMoreMenuAria', { name: template.file.name })} items={moreItems} disabled={blocked}
          scene="crisp" size="sm" variant="ghost" align="end" stopPropagation triggerClassName="size-[var(--mmx-tool,32px)] p-0" />
      </> : <>
      {editable && !editIsCta && <button type="button" className="map-management-link is-edit" data-tool="icon" disabled={blocked}
        aria-label={editText} title={editText} onClick={onEdit}>
        <Pencil size={14} aria-hidden="true" />
      </button>}
      {toolExtras.map(extra => <button key={extra.label} type="button" className="map-management-link" data-tool={extra.icon ? 'icon' : undefined} disabled={blocked}
        aria-label={extra.label} title={extra.label} onClick={extra.onClick}>
        {extra.icon ?? extra.shortLabel ?? extra.label}</button>)}
      {deleteAction && <button type="button" className="map-management-link map-management-danger is-delete" data-tool="icon" disabled={blocked}
        aria-label={deleteAction.label} title={deleteAction.label} onClick={deleteAction.onClick}>
        <Trash2 size={14} aria-hidden="true" />{deleteAction.shortLabel ?? t('mgmtDeleteShort')}
      </button>}
      {inlineAction}
      {editIsCta && <button type="button" className="map-management-link is-edit" data-tool="cta" disabled={blocked}
        aria-label={editText} title={editText} onClick={onEdit}>
        <Pencil size={13} aria-hidden="true" /><span className="map-card-cta-text">{t('mgmtEditShort')}</span>
      </button>}
      {leadExtra && <button type="button" className="map-management-link is-lead" data-tool="cta" disabled={blocked}
        aria-label={leadExtra.label} title={leadExtra.label} onClick={leadExtra.onClick}>
        {leadExtra.icon}<span className="map-card-cta-text">{leadExtra.shortLabel ?? leadExtra.label}</span>
      </button>}
      {primaryExtras.map(extra => <button key={extra.label} type="button"
        className="map-management-button is-primary map-management-card-primary" data-tool="cta" disabled={blocked}
        aria-label={extra.label} title={extra.label} onClick={extra.onClick}>
        {extra.icon}<span className="map-card-cta-text">{extra.shortLabel ?? extra.label}</span></button>)}
      {apply && <button type="button" className="map-management-button" data-tool="cta" disabled={blocked}
        aria-label={apply.label} title={apply.label} onClick={apply.onClick}>
        <ArrowRight size={14} aria-hidden="true" /><span className="map-card-cta-text">{apply.shortLabel ?? apply.label}</span>
      </button>}
      </>}
    </div>}
  </article>;
}
