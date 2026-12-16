import { useId, useState } from 'react';
import { Folder, Trash2 } from 'lucide-react';
import { createFolder, deleteFolder, renameFolder } from '../../lib/ux-lab-domain.ts';
import type {
  FolderMutationResult,
  UxLabFolder,
  UxLabFolderScope,
  UxLabPalette,
} from '../../lib/ux-lab-types.ts';
import { UxSheet } from './UxSheet.tsx';
import { buildFolderTree, type D1FolderRequest } from './d1-model.ts';
import { useUxLabI18n, type UxLabMessageKey } from './i18n.ts';

export interface FolderCommitOutcome {
  kind: 'create' | 'rename' | 'delete';
  folder: UxLabFolder;
  request: D1FolderRequest;
}

export interface D1FolderDialogProps {
  request: D1FolderRequest | null;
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

const ERROR_KEYS: Record<FailureReason, UxLabMessageKey> = {
  empty_name: 'd1.folder.errEmpty',
  too_long: 'd1.folder.errTooLong',
  duplicate_name: 'd1.folder.errDuplicate',
  not_found: 'd1.folder.errEmpty',
};

const TONES: readonly UxLabPalette[] = ['pine', 'sky', 'terracotta', 'indigo'];

function requestKey(request: D1FolderRequest): string {
  return request.mode === 'create' ? `create:${request.parentId ?? 'root'}` : `${request.mode}:${request.folder.id}`;
}

export function D1FolderDialog(props: D1FolderDialogProps) {
  if (!props.request) return null;
  return <FolderDialogBody key={requestKey(props.request)} {...props} request={props.request} />;
}

function FolderDialogBody({
  request,
  scope,
  teamId,
  allFolders,
  scopeFolders,
  onClose,
  onCommit,
}: D1FolderDialogProps & { request: D1FolderRequest }) {
  const { t } = useUxLabI18n();
  const inputId = useId();
  const target = request.mode === 'create' ? null : request.folder;
  const [name, setName] = useState(target?.name ?? '');
  const [tone, setTone] = useState<UxLabPalette>(target?.colorTone ?? 'pine');
  const [parentId, setParentId] = useState<string | null>(
    request.mode === 'create' && scope === 'personal' ? request.parentId ?? null : null,
  );
  const [error, setError] = useState<UxLabMessageKey | null>(null);
  const pickParent = scope === 'personal' && request.mode === 'create';
  const parentOptions = pickParent ? buildFolderTree(scopeFolders, []) : [];

  const title = request.mode === 'create'
    ? t(parentId ? 'd1.folder.newSub' : 'd1.folder.new')
    : t(request.mode === 'rename' ? 'd1.folder.rename' : 'd1.folder.delete');

  const submit = () => {
    if (request.mode === 'delete') {
      onCommit(deleteFolder(allFolders, request.folder.id), { kind: 'delete', folder: request.folder, request });
      return;
    }
    const result: FolderMutationResult = request.mode === 'create'
      ? createFolder(allFolders, {
        scope,
        teamId: scope === 'team' && teamId ? teamId : undefined,
        name,
        colorTone: tone,
        parentId: scope === 'personal' ? parentId : null,
      })
      : renameFolder(allFolders, request.folder.id, name);
    if (!result.ok) {
      setError(ERROR_KEYS[result.reason]);
      return;
    }
    const folder = { ...result.folder, colorTone: tone };
    const nextFolders = result.folders.map(item => (item.id === folder.id ? folder : item));
    onCommit(nextFolders, { kind: request.mode, folder, request });
  };

  const primaryLabel = request.mode === 'create'
    ? t('d1.folder.create')
    : request.mode === 'rename' ? t('lab.save') : t('d1.folder.delete');

  const footer = (
    <>
      <button type="button" className="ux-btn ux-btn--ghost" onClick={onClose}>{t('lab.cancel')}</button>
      <button
        type="button"
        className={`ux-btn ${request.mode === 'delete' ? 'ux-btn--danger' : 'ux-btn--primary'}`}
        onClick={submit}
      >
        {request.mode === 'delete' ? <Trash2 size={15} aria-hidden="true" /> : null}
        <span>{primaryLabel}</span>
      </button>
    </>
  );

  return (
    <UxSheet open title={title} onClose={onClose} footer={footer}>
      {request.mode === 'delete' ? (
        <div className="ux-dialog-delete">
          <p className="ux-dialog-target" data-tone={request.folder.colorTone}>
            <Folder size={18} className="ux-tone-icon" data-tone={request.folder.colorTone} aria-hidden="true" />
            <strong>{request.folder.name}</strong>
            <span className="ux-num">{t('d1.folder.count', { count: request.folder.eventIds.length })}</span>
          </p>
          <p className="ux-dialog-hint">{t('d1.folder.deleteHint')}</p>
        </div>
      ) : (
        <form
          className="ux-dialog-form"
          noValidate
          onSubmit={event => {
            event.preventDefault();
            submit();
          }}
        >
          <label className="ux-field" htmlFor={inputId}>
            <span className="ux-label">{title}</span>
            <input
              id={inputId}
              data-autofocus=""
              className="ux-input"
              value={name}
              maxLength={60}
              autoComplete="off"
              placeholder={t('d1.folder.newPlaceholder')}
              aria-invalid={error ? true : undefined}
              onChange={event => {
                setName(event.target.value);
                setError(null);
              }}
            />
          </label>
          {pickParent ? (
            <label className="ux-field">
              <span className="ux-label">{t('d1.folder.parentLabel')}</span>
              <select
                className="ux-input"
                value={parentId ?? ''}
                onChange={event => setParentId(event.target.value || null)}
              >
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
            <div className="ux-tone-row">
              {TONES.map((item, index) => (
                <button
                  key={item}
                  type="button"
                  className="ux-tone-swatch"
                  data-tone={item}
                  aria-pressed={tone === item}
                  aria-label={`${t('d1.folder.colorLabel')} ${index + 1}`}
                  onClick={() => setTone(item)}
                />
              ))}
            </div>
          </fieldset>
          {error ? <p className="ux-error" role="alert">{t(error)}</p> : null}
        </form>
      )}
    </UxSheet>
  );
}

export default D1FolderDialog;
