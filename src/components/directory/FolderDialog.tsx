import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Trash2 } from 'lucide-react';
import {
  buildActivityFolderTree,
  canReparentPersonalFolder,
  hasDuplicateFolderName,
  type ActivityFolder,
  type PersonalActivityFolder,
} from '../../lib/activity-folder-domain.ts';
import {
  ACTIVITY_FOLDER_ICON_KINDS, ACTIVITY_FOLDER_MAX_DEPTH, ACTIVITY_FOLDER_NAME_MAX_CHARS, ACTIVITY_FOLDER_TONES,
  DEFAULT_FOLDER_TONE, FOLDER_KANA_BADGE_MAX_CHARS, FOLDER_LATIN_BADGE_MAX_CHARS, resolveFolderIcon,
  sanitizeFolderBadgeInput, validateFolderIcon, validateFolderName,
  type ActivityFolderIcon, type ActivityFolderIconKind, type ActivityFolderTone,
  type FolderIconValidationReason, type FolderNameValidationReason,
} from '../../lib/activity-folder-meta.ts';
import { attachFolderSheetSwipe, resolveFolderDrawerOverlayState } from '../../lib/directory-folder-drawer.ts';
import { useWorkspaceMessages, workspaceFolderIconLabel, workspaceFolderToneLabel, type WorkspaceTranslator } from '../../i18n/workspace.ts';
import {
  Button, Dialog, DialogCompactHeader, DialogContent, DialogDescription, DialogScrollBody, DialogStickyFooter, DialogTitle,
} from '../../ui/index.ts';
import type { DirectoryFolderRequest, DirectoryScope } from './directory-types.ts';
import { FolderIcon, FolderIconGlyph } from './FolderIcon.tsx';

export interface FolderDialogSaveInput {
  mode: 'create' | 'edit';
  folderId?: string;
  expectedRevision?: number;
  name: string;
  colorTone: ActivityFolderTone;
  icon: ActivityFolderIcon;
  parentId?: string | null;
  updateParent?: boolean;
  assignEventIds?: string[];
}

export interface FolderDialogProps {
  request: DirectoryFolderRequest | null;
  scope: DirectoryScope;
  folders: readonly ActivityFolder[];
  busy?: boolean;
  onClose: () => void;
  onSave: (input: FolderDialogSaveInput) => Promise<void> | void;
  onDelete: (folder: ActivityFolder) => Promise<void> | void;
}

type BadgeKind = Extract<ActivityFolderIconKind, 'latin' | 'kana'>;
type ErrorField = 'name' | 'icon' | 'parent' | 'server';
interface FieldError { field: ErrorField; message: string }

function nameError(reason: FolderNameValidationReason, t: WorkspaceTranslator): string {
  if (reason === 'empty_name') return t('folderErrEmptyName');
  return reason === 'too_long' ? t('folderErrTooLong', { max: ACTIVITY_FOLDER_NAME_MAX_CHARS }) : t('folderErrInvalidChar');
}

function iconError(reason: FolderIconValidationReason, t: WorkspaceTranslator): string {
  if (reason === 'invalid_icon') return t('folderErrInvalidIcon');
  if (reason === 'badge_empty') return t('folderErrBadgeEmpty');
  if (reason === 'latin_invalid_char') return t('folderErrLatinInvalid');
  if (reason === 'latin_too_long') return t('folderErrLatinTooLong', { max: FOLDER_LATIN_BADGE_MAX_CHARS });
  return reason === 'kana_invalid_char' ? t('folderErrKanaInvalid') : t('folderErrKanaTooLong', { max: FOLDER_KANA_BADGE_MAX_CHARS });
}

function isBadgeKind(kind: ActivityFolderIconKind): kind is BadgeKind {
  return kind === 'latin' || kind === 'kana';
}

function describeFailure(cause: unknown, action: 'save' | 'delete', t: WorkspaceTranslator): string {
  const message = cause instanceof Error ? cause.message.trim() : '';
  if (action === 'save') return message ? t('folderActionSaveFailedMsg', { message }) : t('folderActionSaveFailed');
  return message ? t('folderActionDeleteFailedMsg', { message }) : t('folderActionDeleteFailed');
}

export function FolderDialog({ request, busy = false, onClose, ...rest }: FolderDialogProps) {
  // Hold the last request so the closing animation keeps its content; a new request remounts the body.
  const [held, setHeld] = useState<DirectoryFolderRequest | null>(request);
  const [session, setSession] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  if (request !== null && request !== held) {
    setHeld(request);
    setSession(value => value + 1);
  }
  const locked = submitting || busy;
  // Top layer above the phone folder drawer: owns swipe-down + Escape, both blocked while submitting.
  const overlay = resolveFolderDrawerOverlayState({ drawerOpen: false, folderRequestOpen: request !== null, folderDialogLocked: locked });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const swipeEnabled = overlay.dialogSwipeEnabled;
  const handleRef = useCallback((node: HTMLDivElement | null) => (node && swipeEnabled
    ? attachFolderSheetSwipe(node, {
      backdropClass: 'dir-sheet-backdrop',
      onDismiss: () => { if (!lockedRef.current) closeRef.current(); },
    })
    : undefined), [swipeEnabled]);

  return (
    <Dialog open={request !== null} onOpenChange={next => { if (!next && overlay.dialogEscapeEnabled) onClose(); }} disablePointerDismissal={locked}>
      <DialogContent size="sm" scene="crisp" scrollable showClose={!locked} className="dir-folder-dialog dir-sheet"
        backdropClassName="dir-sheet-backdrop dir-folder-dialog-backdrop">
        <div ref={handleRef} className="dir-sheet-handle" data-nav-dialog-grabber="" aria-hidden="true"><span /></div>
        {held ? (
          <FolderDialogBody key={session} {...rest} request={held} locked={locked} onClose={onClose} onSubmittingChange={setSubmitting} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type BodyProps = Omit<FolderDialogProps, 'request' | 'busy'> & {
  request: DirectoryFolderRequest;
  locked: boolean;
  onSubmittingChange: (next: boolean) => void;
};

function FolderDialogBody({ request, scope, folders, locked, onClose, onSave, onDelete, onSubmittingChange }: BodyProps) {
  const { t, locale } = useWorkspaceMessages();
  const uid = useId();
  const target = request.mode === 'create' ? null : request.folder;
  const initialIcon = resolveFolderIcon(target);
  const personalFolders = folders.filter((folder): folder is PersonalActivityFolder => folder.scope === 'personal');
  const pickParent = scope === 'personal' && request.mode !== 'delete';
  const parentOptions = pickParent
    ? buildActivityFolderTree(personalFolders, []).filter(node => (target
      ? canReparentPersonalFolder(personalFolders, target.id, node.folder.id).ok
      // A new folder has no subtree, so any parent above the deepest level (0-based depth 6) is allowed.
      : node.depth < ACTIVITY_FOLDER_MAX_DEPTH))
    : [];

  const [name, setName] = useState(target?.name ?? '');
  const [tone, setTone] = useState<ActivityFolderTone>(target?.colorTone ?? DEFAULT_FOLDER_TONE);
  const [iconKind, setIconKind] = useState<ActivityFolderIconKind>(initialIcon.kind);
  // One draft per badge kind, so switching latin ⇄ kana never loses what was typed.
  const [badges, setBadges] = useState<Record<BadgeKind, string>>(() => ({
    latin: initialIcon.kind === 'latin' ? initialIcon.badgeText ?? '' : '',
    kana: initialIcon.kind === 'kana' ? initialIcon.badgeText ?? '' : '',
  }));
  const [parentId, setParentId] = useState<string | null>(() => {
    const initial = request.mode === 'create' ? request.parentId ?? null : request.folder.parentId;
    return initial !== null && parentOptions.some(node => node.folder.id === initial) ? initial : null;
  });
  const [error, setError] = useState<FieldError | null>(null);
  const composingRef = useRef(false);
  const inFlightRef = useRef(false);

  const badgeKind = isBadgeKind(iconKind) ? iconKind : null;
  useEffect(() => { if (!badgeKind) composingRef.current = false; }, [badgeKind]);
  const badge = badgeKind === 'latin'
    ? { max: FOLDER_LATIN_BADGE_MAX_CHARS, label: t('folderBadgeLatinLabel', { max: FOLDER_LATIN_BADGE_MAX_CHARS }), placeholder: t('folderBadgeLatinPlaceholder') }
    : badgeKind === 'kana'
      ? { max: FOLDER_KANA_BADGE_MAX_CHARS, label: t('folderBadgeKanaLabel', { max: FOLDER_KANA_BADGE_MAX_CHARS }), placeholder: t('folderBadgeKanaPlaceholder') }
      : null;
  const draftIcon: ActivityFolderIcon = badgeKind ? { kind: badgeKind, badgeText: badges[badgeKind] } : { kind: iconKind };
  const badgeValid = validateFolderIcon(draftIcon).ok;
  const trimmedName = name.trim();
  const errorId = `${uid}-error`;
  const isDelete = request.mode === 'delete';
  const title = request.mode === 'create'
    ? (parentId ? t('folderTitleCreateChild') : t('dirCreateFolder'))
    : isDelete ? t('dirDeleteFolderTitle') : t('dirEditFolderTitle');
  const primaryLabel = request.mode === 'create' ? t('commonCreate') : isDelete ? t('dirDeleteFolderTitle') : t('commonSave');
  const scopeHint = scope === 'team' ? t('folderScopeHintTeam') : t('folderScopeHintPersonal');

  const run = async (action: () => Promise<void> | void, verb: 'save' | 'delete') => {
    inFlightRef.current = true;
    setError(null);
    onSubmittingChange(true);
    try {
      await action();
    } catch (cause) {
      setError({ field: 'server', message: describeFailure(cause, verb, t) });
      return;
    } finally {
      inFlightRef.current = false;
      onSubmittingChange(false);
    }
    onClose();
  };

  const submit = async () => {
    if (locked || inFlightRef.current || composingRef.current) return;
    if (request.mode === 'delete') {
      const { folder } = request;
      await run(() => onDelete(folder), 'delete');
      return;
    }
    const checkedName = validateFolderName(name);
    if (!checkedName.ok) {
      setError({ field: 'name', message: nameError(checkedName.reason, t) });
      return;
    }
    if (hasDuplicateFolderName(folders, checkedName.name, target?.id)) {
      setError({ field: 'name', message: t('folderErrDuplicateName') });
      return;
    }
    // Raw badge text is validated strictly here (e.g. an uncommitted IME preedit is rejected).
    const checkedIcon = validateFolderIcon(draftIcon);
    if (!checkedIcon.ok) {
      setError({ field: 'icon', message: iconError(checkedIcon.reason, t) });
      return;
    }
    const nextParent = scope === 'personal' ? parentId : null;
    if (nextParent !== null && !parentOptions.some(node => node.folder.id === nextParent)) {
      setError({ field: 'parent', message: t('folderErrInvalidParent') });
      return;
    }
    const base = { name: checkedName.name, colorTone: tone, icon: checkedIcon.icon };
    const input: FolderDialogSaveInput = request.mode === 'create'
      ? { mode: 'create', ...base, parentId: nextParent, assignEventIds: request.assignEventIds }
      : {
        mode: 'edit',
        folderId: request.folder.id,
        expectedRevision: request.folder.revision,
        ...base,
        parentId: nextParent,
        updateParent: scope === 'personal' && nextParent !== request.folder.parentId,
      };
    await run(() => onSave(input), 'save');
  };

  /** Enter submits explicitly — except the Enter confirming an IME candidate (Safari reports keyCode 229). */
  const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void submit();
  };

  /** Keeps raw IME preedit text while composing; strips / truncates once the text is committed. */
  const writeBadge = (kind: BadgeKind, raw: string, composing: boolean) => {
    setBadges(prev => ({ ...prev, [kind]: composing ? raw : sanitizeFolderBadgeInput(kind, raw) }));
    setError(null);
  };

  const errorFor = (field: ErrorField) => (error?.field === field ? (
    <p id={errorId} className="dir-error" role="alert">{error.message}</p>
  ) : null);
  const describedBy = (field: ErrorField) => (error?.field === field ? errorId : undefined);

  const footer = (
    <DialogStickyFooter>
      <Button variant="ghost" disabled={locked} onClick={onClose}>{t('commonCancel')}</Button>
      <Button variant={isDelete ? 'danger' : 'primary'} loading={locked} onClick={() => { void submit(); }}>
        {isDelete && !locked ? <Trash2 size={15} aria-hidden="true" /> : null}
        <span>{primaryLabel}</span>
      </Button>
    </DialogStickyFooter>
  );

  if (request.mode === 'delete') {
    const { folder } = request;
    return (
      <>
        <DialogCompactHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{scopeHint}</DialogDescription>
        </DialogCompactHeader>
        <DialogScrollBody className="dir-sheet-body">
          <div className="dir-dialog-delete">
            <p className="dir-dialog-target" data-tone={folder.colorTone}>
              <FolderIcon icon={folder.icon} tone={folder.colorTone} size={18} />
              <strong>{folder.name}</strong>
              <span className="dir-num">{t('folderDeleteEventCount', { count: folder.eventIds.length })}</span>
            </p>
            <p className="dir-dialog-hint">{t('folderDeleteHint')}</p>
            {errorFor('server')}
          </div>
        </DialogScrollBody>
        {footer}
      </>
    );
  }

  return (
    <>
      <DialogCompactHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{scopeHint}</DialogDescription>
      </DialogCompactHeader>
      <DialogScrollBody className="dir-sheet-body">
        <form className="dir-dialog-form" noValidate onSubmit={event => { event.preventDefault(); void submit(); }}>
          <div className="dir-field dir-folder-preview" aria-hidden="true">
            <span className="dir-label">{t('folderPreviewLabel')}</span>
            <span className="dir-dialog-target dir-folder-preview-pill" data-tone={tone} data-empty={trimmedName ? undefined : 'true'}>
              <FolderIcon icon={draftIcon} tone={tone} size={18} />
              <strong>{trimmedName || t('dirCreateFolder')}</strong>
            </span>
          </div>

          <label className="dir-field" htmlFor={`${uid}-name`}>
            <span className="dir-label">{t('folderNameLabel')}</span>
            <input
              id={`${uid}-name`} className="dir-input" value={name} maxLength={ACTIVITY_FOLDER_NAME_MAX_CHARS} autoComplete="off"
              placeholder={t('folderNamePlaceholder')} disabled={locked}
              aria-invalid={error?.field === 'name' || undefined} aria-describedby={describedBy('name')}
              onKeyDown={submitOnEnter}
              onChange={event => { setName(event.target.value); setError(null); }}
            />
          </label>
          {errorFor('name')}

          {pickParent ? (
            <label className="dir-field" htmlFor={`${uid}-parent`}>
              <span className="dir-label">{t('folderParentLabel')}</span>
              <select
                id={`${uid}-parent`} className="dir-input" value={parentId ?? ''} disabled={locked}
                aria-invalid={error?.field === 'parent' || undefined} aria-describedby={describedBy('parent')}
                onChange={event => { setParentId(event.target.value || null); setError(null); }}
              >
                <option value="">{t('folderParentRoot')}</option>
                {parentOptions.map(node => (
                  <option key={node.folder.id} value={node.folder.id}>
                    {`${'　'.repeat(node.depth)}${node.depth > 0 ? '└ ' : ''}${node.folder.name}`}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {errorFor('parent')}

          <fieldset className="dir-field dir-tones" disabled={locked}>
            <legend className="dir-label">{t('folderColorLegend')}</legend>
            <div className="dir-tone-grid">
              {ACTIVITY_FOLDER_TONES.map(item => (
                <button key={item} type="button" className="dir-tone-swatch" data-tone={item} aria-pressed={tone === item}
                  aria-label={workspaceFolderToneLabel(item, locale)} title={workspaceFolderToneLabel(item, locale)} onClick={() => setTone(item)} />
              ))}
            </div>
          </fieldset>

          <fieldset className="dir-field dir-icons" disabled={locked}>
            <legend className="dir-label">{t('folderIconLegend')}</legend>
            <div className="dir-icon-grid" data-tone={tone}>
              {ACTIVITY_FOLDER_ICON_KINDS.map(kind => (
                <button key={kind} type="button" className="dir-icon-pick" data-tone={tone} aria-pressed={iconKind === kind}
                  aria-label={workspaceFolderIconLabel(kind, locale)} title={workspaceFolderIconLabel(kind, locale)}
                  onClick={() => { composingRef.current = false; setIconKind(kind); setError(null); }}>
                  <FolderIconGlyph kind={kind} size={14} tone={tone}
                    badgeText={isBadgeKind(kind) ? sanitizeFolderBadgeInput(kind, badges[kind]) : undefined} />
                </button>
              ))}
            </div>
            {badgeKind && badge ? (
              <label className="dir-field dir-badge-field" htmlFor={`${uid}-badge`}>
                <span className="dir-label">{badge.label}</span>
                <span className="dir-badge-input">
                  <input
                    id={`${uid}-badge`} className="dir-input" value={badges[badgeKind]} autoComplete="off" spellCheck={false}
                    lang={badgeKind === 'kana' ? 'ja' : 'en'} autoCapitalize={badgeKind === 'latin' ? 'characters' : 'off'}
                    placeholder={badge.placeholder}
                    aria-invalid={error?.field === 'icon' || undefined} aria-describedby={describedBy('icon')}
                    onKeyDown={submitOnEnter}
                    onChange={event => {
                      const native = event.nativeEvent as Partial<InputEvent>;
                      writeBadge(badgeKind, event.target.value, composingRef.current || native.isComposing === true);
                    }}
                    onCompositionStart={() => { composingRef.current = true; }}
                    onCompositionEnd={event => {
                      composingRef.current = false;
                      writeBadge(badgeKind, event.currentTarget.value, false);
                    }}
                    onBlur={event => {
                      if (!composingRef.current) return;
                      composingRef.current = false;
                      writeBadge(badgeKind, event.currentTarget.value, false);
                    }}
                  />
                  <span className="dir-badge-count dir-num" data-valid={badgeValid ? 'true' : 'false'}>
                    {`${[...sanitizeFolderBadgeInput(badgeKind, badges[badgeKind])].length}/${badge.max}`}
                  </span>
                </span>
              </label>
            ) : null}
          </fieldset>
          {errorFor('icon')}
          {errorFor('server')}
        </form>
      </DialogScrollBody>
      {footer}
    </>
  );
}

export default FolderDialog;
