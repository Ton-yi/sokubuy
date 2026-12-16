import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { createFolder, deleteFolder, updateFolder } from '../../lib/ux-lab-domain.ts';
import {
  FOLDER_KANA_BADGE_MAX_CHARS, FOLDER_LATIN_BADGE_MAX_CHARS, resolveFolderIcon, sanitizeFolderBadgeInput,
  UX_LAB_FOLDER_ICON_KINDS, UX_LAB_FOLDER_TONES, validateFolderIcon,
} from '../../lib/ux-lab-folder-meta.ts';
import type {
  FolderMutationResult, UxLabFolder, UxLabFolderIcon, UxLabFolderIconKind, UxLabFolderScope, UxLabFolderTone,
} from '../../lib/ux-lab-types.ts';
import { D1FolderIcon, FolderIconGlyph } from './D1FolderIcon.tsx';
import { UxSheet } from './UxSheet.tsx';
import { buildFolderTree, type D1FolderRequest } from './d1-model.ts';
import { useUxLabI18n, type UxLabMessageKey } from './i18n.ts';

/**
 * `edit` changes name, tone and icon together. The legacy `rename` request still emitted by
 * `d1-model.ts` callers is accepted and handled exactly like `edit`.
 */
export type D1FolderDialogRequest =
  | Extract<D1FolderRequest, { mode: 'create' }>
  | { mode: 'edit' | 'rename' | 'delete'; folder: UxLabFolder };

export interface FolderCommitOutcome {
  kind: 'create' | 'edit' | 'delete';
  folder: UxLabFolder;
  request: D1FolderDialogRequest;
}

export interface D1FolderDialogProps {
  request: D1FolderDialogRequest | null;
  scope: UxLabFolderScope;
  teamId: string | null;
  /** Complete folder list (every namespace); domain helpers enforce per-namespace rules. */
  allFolders: UxLabFolder[];
  /** Folders of the active namespace, used for the personal parent picker. */
  scopeFolders: UxLabFolder[];
  onClose: () => void;
  onCommit: (nextFolders: UxLabFolder[], outcome: FolderCommitOutcome) => void;
}

type FailureReason = Extract<FolderMutationResult, { ok: false }>['reason'];
type BadgeKind = Extract<UxLabFolderIconKind, 'latin' | 'kana'>;

const ERROR_KEYS: Record<FailureReason, UxLabMessageKey> = {
  empty_name: 'd1.folder.errEmpty', too_long: 'd1.folder.errTooLong', duplicate_name: 'd1.folder.errDuplicate',
  not_found: 'd1.folder.errEmpty',
  // `invalid_icon` is unreachable from the picker (it only offers valid kinds); listed to keep the map total.
  invalid_icon: 'd1.folder.errBadgeEmpty', badge_empty: 'd1.folder.errBadgeEmpty',
  latin_invalid_char: 'd1.folder.errLatinInvalid', latin_too_long: 'd1.folder.errLatinTooLong',
  kana_invalid_char: 'd1.folder.errKanaInvalid', kana_too_long: 'd1.folder.errKanaTooLong',
};

const NAME_REASONS: ReadonlySet<FailureReason> = new Set<FailureReason>(['empty_name', 'too_long', 'duplicate_name', 'not_found']);

const BADGE_FIELD: Record<BadgeKind, { max: number; label: UxLabMessageKey; placeholder: UxLabMessageKey }> = {
  latin: { max: FOLDER_LATIN_BADGE_MAX_CHARS, label: 'd1.folder.badgeLatinLabel', placeholder: 'd1.folder.badgeLatinPlaceholder' },
  kana: { max: FOLDER_KANA_BADGE_MAX_CHARS, label: 'd1.folder.badgeKanaLabel', placeholder: 'd1.folder.badgeKanaPlaceholder' },
};

function isBadgeKind(kind: UxLabFolderIconKind): kind is BadgeKind {
  return kind === 'latin' || kind === 'kana';
}

function requestKey(request: D1FolderDialogRequest): string {
  if (request.mode === 'create') return `create:${request.parentId ?? 'root'}`;
  return `${request.mode === 'delete' ? 'delete' : 'edit'}:${request.folder.id}`;
}

export function D1FolderDialog(props: D1FolderDialogProps) {
  if (!props.request) return null;
  return <FolderDialogBody key={requestKey(props.request)} {...props} request={props.request} />;
}

function FolderDialogBody({
  request, scope, teamId, allFolders, scopeFolders, onClose, onCommit,
}: D1FolderDialogProps & { request: D1FolderDialogRequest }) {
  const { t } = useUxLabI18n();
  const uid = useId();
  const target = request.mode === 'create' ? null : request.folder;
  const initialIcon = resolveFolderIcon(target);
  const [name, setName] = useState(target?.name ?? '');
  const [tone, setTone] = useState<UxLabFolderTone>(target?.colorTone ?? 'pine');
  const [iconKind, setIconKind] = useState<UxLabFolderIconKind>(initialIcon.kind);
  // One draft per badge kind, so switching latin ⇄ kana never loses what was typed.
  const [badges, setBadges] = useState<Record<BadgeKind, string>>(() => ({
    latin: initialIcon.kind === 'latin' ? initialIcon.badgeText ?? '' : '',
    kana: initialIcon.kind === 'kana' ? initialIcon.badgeText ?? '' : '',
  }));
  const composingRef = useRef(false);
  const [parentId, setParentId] = useState<string | null>(
    request.mode === 'create' && scope === 'personal' ? request.parentId ?? null : null,
  );
  const [error, setError] = useState<FailureReason | null>(null);
  const pickParent = scope === 'personal' && request.mode === 'create';
  const parentOptions = pickParent ? buildFolderTree(scopeFolders, []) : [];

  const badgeKind = isBadgeKind(iconKind) ? iconKind : null;
  const badge = badgeKind ? BADGE_FIELD[badgeKind] : null;
  const draftIcon: UxLabFolderIcon = badgeKind ? { kind: badgeKind, badgeText: badges[badgeKind] } : { kind: iconKind };
  const badgeValid = validateFolderIcon(draftIcon).ok;
  const nameError = error !== null && NAME_REASONS.has(error);
  const iconError = error !== null && !nameError;
  const errorId = `${uid}-error`;

  const title = request.mode === 'create'
    ? t(parentId ? 'd1.folder.newSub' : 'd1.folder.new')
    : t(request.mode === 'delete' ? 'd1.folder.delete' : 'd1.folder.edit');
  const primaryLabel = request.mode === 'create'
    ? t('d1.folder.create')
    : request.mode === 'delete' ? t('d1.folder.delete') : t('lab.save');

  /** Keeps raw IME preedit text while composing; strips / truncates once the text is committed. */
  const writeBadge = (kind: BadgeKind, raw: string, composing: boolean) => {
    setBadges(prev => ({ ...prev, [kind]: composing ? raw : sanitizeFolderBadgeInput(kind, raw) }));
    setError(null);
  };

  const submit = () => {
    if (composingRef.current) return;
    if (request.mode === 'delete') {
      onCommit(deleteFolder(allFolders, request.folder.id), { kind: 'delete', folder: request.folder, request });
      return;
    }
    // Raw badge text goes to the domain so validation stays strict (e.g. an uncommitted preedit).
    const result: FolderMutationResult = request.mode === 'create'
      ? createFolder(allFolders, {
        scope, name, colorTone: tone, icon: draftIcon,
        teamId: scope === 'team' && teamId ? teamId : undefined,
        parentId: scope === 'personal' ? parentId : null,
      })
      : updateFolder(allFolders, request.folder.id, { name, colorTone: tone, icon: draftIcon });
    if (!result.ok) {
      setError(result.reason);
      return;
    }
    onCommit(result.folders, { kind: request.mode === 'create' ? 'create' : 'edit', folder: result.folder, request });
  };

  /**
   * Two text fields block implicit form submission, so Enter submits explicitly — except the Enter
   * that confirms an IME candidate (Safari reports isComposing=false there, hence keyCode 229).
   */
  const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    submit();
  };

  const errorNode = error ? (
    <p id={errorId} className="ux-error" role="alert">
      {t(ERROR_KEYS[error], { max: (badge ?? BADGE_FIELD.latin).max })}
    </p>
  ) : null;

  const footer = (
    <>
      <button type="button" className="ux-btn ux-btn--ghost" onClick={onClose}>{t('lab.cancel')}</button>
      <button type="button" className={`ux-btn ${request.mode === 'delete' ? 'ux-btn--danger' : 'ux-btn--primary'}`} onClick={submit}>
        {request.mode === 'delete' ? <Trash2 size={15} aria-hidden="true" /> : null}
        <span>{primaryLabel}</span>
      </button>
    </>
  );

  if (request.mode === 'delete') {
    const { folder } = request;
    return (
      <UxSheet open title={title} onClose={onClose} footer={footer}>
        <div className="ux-dialog-delete">
          <p className="ux-dialog-target" data-tone={folder.colorTone}>
            <D1FolderIcon icon={folder.icon} tone={folder.colorTone} size={18} />
            <strong>{folder.name}</strong>
            <span className="ux-num">{t('d1.folder.count', { count: folder.eventIds.length })}</span>
          </p>
          <p className="ux-dialog-hint">{t('d1.folder.deleteHint')}</p>
        </div>
      </UxSheet>
    );
  }

  return (
    <UxSheet open title={title} onClose={onClose} footer={footer}>
      <form className="ux-dialog-form" noValidate onSubmit={event => { event.preventDefault(); submit(); }}>
        <div className="ux-field ux-folder-preview" aria-hidden="true">
          <span className="ux-label">{t('d1.folder.previewLabel')}</span>
          <span className="ux-dialog-target ux-folder-preview-pill" data-tone={tone} data-empty={name.trim() ? undefined : 'true'}>
            <D1FolderIcon icon={draftIcon} tone={tone} size={18} />
            <strong>{name.trim() || t('d1.folder.new')}</strong>
          </span>
        </div>

        <label className="ux-field" htmlFor={`${uid}-name`}>
          <span className="ux-label">{title}</span>
          <input
            id={`${uid}-name`} data-autofocus="" className="ux-input" value={name} maxLength={60} autoComplete="off"
            placeholder={t('d1.folder.newPlaceholder')}
            aria-invalid={nameError || undefined} aria-describedby={nameError ? errorId : undefined}
            onKeyDown={submitOnEnter}
            onChange={event => { setName(event.target.value); setError(null); }}
          />
        </label>
        {nameError ? errorNode : null}

        {pickParent ? (
          <label className="ux-field">
            <span className="ux-label">{t('d1.folder.parentLabel')}</span>
            <select className="ux-input" value={parentId ?? ''} onChange={event => setParentId(event.target.value || null)}>
              <option value="">{t('d1.folder.parentNone')}</option>
              {parentOptions.map(node => (
                <option key={node.folder.id} value={node.folder.id}>
                  {`${'　'.repeat(node.depth)}${node.depth > 0 ? '└ ' : ''}${node.folder.name}`}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <fieldset className="ux-field ux-tones">
          <legend className="ux-label">{t('d1.folder.colorLabel')}</legend>
          <div className="ux-tone-grid">
            {UX_LAB_FOLDER_TONES.map(item => {
              const label = t(`d1.tone.${item}` as const);
              return (
                <button key={item} type="button" className="ux-tone-swatch" data-tone={item}
                  aria-pressed={tone === item} aria-label={label} title={label} onClick={() => setTone(item)} />
              );
            })}
          </div>
        </fieldset>

        <fieldset className="ux-field ux-icons">
          <legend className="ux-label">{t('d1.folder.iconLabel')}</legend>
          <div className="ux-icon-grid" data-tone={tone}>
            {UX_LAB_FOLDER_ICON_KINDS.map(kind => {
              // Icon-only: the localized name stays the accessible name and the hover tooltip.
              const label = t(`d1.icon.${kind}` as const);
              return (
                <button key={kind} type="button" className="ux-icon-pick" data-tone={tone} aria-pressed={iconKind === kind}
                  aria-label={label} title={label} onClick={() => { setIconKind(kind); setError(null); }}>
                  <FolderIconGlyph kind={kind} size={14} tone={tone}
                    badgeText={isBadgeKind(kind) ? sanitizeFolderBadgeInput(kind, badges[kind]) : undefined} />
                </button>
              );
            })}
          </div>
          {badgeKind && badge ? (
            <label className="ux-field ux-badge-field" htmlFor={`${uid}-badge`}>
              <span className="ux-label">{t(badge.label, { max: badge.max })}</span>
              <span className="ux-badge-input">
                <input
                  id={`${uid}-badge`} className="ux-input" value={badges[badgeKind]} autoComplete="off" spellCheck={false}
                  lang={badgeKind === 'kana' ? 'ja' : 'en'} autoCapitalize={badgeKind === 'latin' ? 'characters' : 'off'}
                  placeholder={t(badge.placeholder)}
                  aria-invalid={iconError || undefined} aria-describedby={iconError ? errorId : undefined}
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
                />
                <span className="ux-badge-count ux-num" data-valid={badgeValid ? 'true' : 'false'}>
                  {`${[...sanitizeFolderBadgeInput(badgeKind, badges[badgeKind])].length}/${badge.max}`}
                </span>
              </span>
            </label>
          ) : null}
        </fieldset>
        {iconError ? errorNode : null}
      </form>
    </UxSheet>
  );
}

export default D1FolderDialog;
