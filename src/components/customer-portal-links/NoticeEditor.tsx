import { useMemo, useEffect, type Dispatch, type SetStateAction, useRef, useState } from 'react';
import { ImagePlus, Bell } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { createCustomerPortalNoticeImageDraft, deleteCustomerPortalNoticeImages, type CustomerPortalNoticeInput, CUSTOMER_PORTAL_MAX_NOTICE_IMAGES, uploadCustomerPortalNoticeImage } from '../../lib/customer-portal.ts';
import { type MarkdownEditorMode, MarkdownModeToggle, SafeMarkdown } from '../SafeMarkdown.tsx';
import { PortalNoticeImages } from '../PortalNoticeImages.tsx';
import { imageInputEvents } from '../../lib/image-input-events.ts';
import type { TaskManagementScope } from '../../lib/task-management.ts';
import { errorMessage } from './model.ts';

// Applying an existing preset never transfers its images into the draft's cleanup set.
export function useDraftNoticeImages(scope: TaskManagementScope) {
  const uploads = useMemo(() => createCustomerPortalNoticeImageDraft(paths => {
    void deleteCustomerPortalNoticeImages(scope, paths);
  }), [scope]);
  useEffect(() => () => uploads.retain(), [uploads]);
  return uploads;
}

export function NoticeEditor({
  scope,
  uploads,
  onUploadingChange,
  value,
  onChange,
  version,
  idPrefix,
  compact = false,
  disabled = false,
}: {
  scope: TaskManagementScope;
  uploads: ReturnType<typeof useDraftNoticeImages>;
  onUploadingChange: (busy: boolean) => void;
  value: CustomerPortalNoticeInput;
  onChange: Dispatch<SetStateAction<CustomerPortalNoticeInput>>;
  version?: number;
  idPrefix: string;
  compact?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTasksMessages();
  const images = value.images ?? [];
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [bodyMode, setBodyMode] = useState<MarkdownEditorMode>('edit');
  useEffect(() => () => { request.current?.abort(); onUploadingChange(false); }, [onUploadingChange]);
  const hasPreview = Boolean(value.title.trim() || value.body.trim() || images.length);
  async function handleFiles(files: File[]) {
    if (!files.length || disabled || request.current) return;
    const remaining = CUSTOMER_PORTAL_MAX_NOTICE_IMAGES - images.length;
    if (files.length > remaining) {
      setUploadError(t('cpnMaxImagesError', { max: CUSTOMER_PORTAL_MAX_NOTICE_IMAGES, remaining }));
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    onUploadingChange(true);
    setUploadError('');
    const errors: string[] = [];
    try {
      for (const file of files) {
        setUploadName(file.name || t('cpnNoticeImageAlt'));
        try {
          const path = await uploadCustomerPortalNoticeImage(scope, file, controller.signal);
          if (controller.signal.aborted) {
            void deleteCustomerPortalNoticeImages(scope, [path]);
            return;
          }
          uploads.add(path);
          onChange(previous => ({ ...previous, images: [...(previous.images ?? []), path] }));
        } catch (cause) {
          if (controller.signal.aborted) return;
          errors.push(t('cpnUploadFailedPrefix', { file: file.name, error: errorMessage(cause, t('cpnUploadFailedDefault')) }));
        }
      }
      setUploadError(errors.join(' ｜ '));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) {
        setUploadName('');
        onUploadingChange(false);
      }
    }
  }
  const versionTag = typeof version === 'number' && version > 0 ? t('cpnVersionBadge', { version }) : null;

  return (
    <div className="portal-page__notice-editor" data-compact={compact || undefined}>
      <label className="portal-page__switch-inline" htmlFor={`${idPrefix}-notice-enabled`}
        data-checked={value.enabled || undefined}>
        <span className="portal-page__switch-text">
          <strong>{t('cpnToggleTitle')}</strong>
          <small>{t('cpnToggleDesc')}</small>
        </span>
        <span className="portal-page__switch-inline-end">
          {versionTag && (
            <span className="portal-page__badge ui-num" data-tone="info">
              {versionTag}
            </span>
          )}
          <span className="portal-page__toggle">
            <input
              id={`${idPrefix}-notice-enabled`}
              type="checkbox"
              disabled={disabled}
              checked={value.enabled}
              onChange={event => onChange({ ...value, enabled: event.currentTarget.checked })}
            />
            <span className="portal-page__toggle-track" aria-hidden="true" />
          </span>
        </span>
      </label>

      {value.enabled && (
        <div className="portal-page__notice-fields">
          <div className="portal-page__field">
            <div className="portal-page__field-label-row">
              <label htmlFor={`${idPrefix}-notice-title`}>{t('cpnTitleLabel')}</label>
              <span className="portal-page__char-count ui-num">{[...value.title].length} / 120</span>
            </div>
            <input
              id={`${idPrefix}-notice-title`}
              value={value.title}
              disabled={disabled}
              placeholder={t('cpnTitlePlaceholder')}
              onChange={event => onChange({ ...value, title: event.currentTarget.value })}
            />
          </div>

          <div className="portal-page__field">
            <div className="portal-page__field-label-row portal-page__notice-body-head">
              <label htmlFor={`${idPrefix}-notice-body`}>{t('cpnBodyLabel')}</label>
              <MarkdownModeToggle mode={bodyMode} onModeChange={setBodyMode} disabled={disabled} hint />
              <span className="portal-page__char-count ui-num">{[...value.body].length} / 4000</span>
            </div>
            {bodyMode === 'edit' ? (
              <div className="portal-page__notice-textarea-wrap" {...imageInputEvents(handleFiles, disabled || Boolean(uploadName))}>
                <textarea id={`${idPrefix}-notice-body`} value={value.body} disabled={disabled}
                  placeholder={t('cpnBodyPlaceholder')}
                  onChange={event => onChange({ ...value, body: event.currentTarget.value })} />
                <button type="button" className="portal-page__notice-upload" aria-label={t('cpnUploadBtnAria')}
                  title={t('cpnUploadBtnTitle')}
                  disabled={disabled || images.length >= CUSTOMER_PORTAL_MAX_NOTICE_IMAGES}
                  onClick={() => picker.current?.click()}><ImagePlus size={15} /></button>
                <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
                  multiple hidden onChange={e => {
                    const files = Array.from(e.currentTarget.files ?? []);
                    e.currentTarget.value = '';
                    void handleFiles(files);
                  }} />
              </div>
            ) : (
              <div className="portal-page__notice-md-preview" tabIndex={0}
                aria-label={t('cpnMarkdownPreviewAria')}>
                <SafeMarkdown content={value.body} compact headingOffset={2}
                  emptyFallback={<span className="safe-markdown__empty">{t('cpnNoBodyPreview')}</span>} />
              </div>
            )}
            <small className="portal-page__hint">{t('cpnAttachedImagesCount', { count: images.length, max: CUSTOMER_PORTAL_MAX_NOTICE_IMAGES })}</small>
            <PortalNoticeImages client={scope.client} images={images} disabled={disabled}
              onRemove={path => {
                const remaining = images.filter(image => image !== path);
                uploads.retain(remaining);
                onChange({ ...value, images: remaining });
              }} />
            {uploadName && <span className="portal-page__upload-chip" role="status">{t('cpnUploadingStatus', { count: `${uploadName}…` })}</span>}
            {uploadError && <small className="portal-page__error" role="alert">{uploadError}</small>}
          </div>

          <small className="portal-page__hint">
            {t('cpnVersionUpdateHint')}
          </small>

          {hasPreview && (
            <div className="portal-page__notice-preview" aria-label={t('cpnLivePreviewAria')}>
              <div className="portal-page__notice-preview-head">
                <span>
                  <Bell size={13} aria-hidden="true" />
                  {t('cpnLivePreviewTitle')}
                </span>
                {versionTag && <span className="ui-num">{versionTag}</span>}
              </div>
              <strong className="portal-page__notice-preview-title">
                {value.title.trim() || t('cpnUntitledNotice')}
              </strong>
              {value.body.trim() && (
                <SafeMarkdown content={value.body.trim()} compact headingOffset={2} className="portal-page__notice-preview-body" />
              )}
              <PortalNoticeImages client={scope.client} images={images} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
