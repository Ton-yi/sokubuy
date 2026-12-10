import { useMemo, useEffect, type Dispatch, type SetStateAction, useRef, useState } from 'react';
import { ImagePlus, Bell } from 'lucide-react';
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
      setUploadError(`最多可附 ${CUSTOMER_PORTAL_MAX_NOTICE_IMAGES} 张图片，本次还可添加 ${remaining} 张。`);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    onUploadingChange(true);
    setUploadError('');
    const errors: string[] = [];
    try {
      for (const file of files) {
        setUploadName(file.name || '告知附图');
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
          errors.push(`${file.name}：${errorMessage(cause, '上传失败。')}`);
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
  const versionTag = typeof version === 'number' && version > 0 ? `第 v${version} 版` : null;

  return (
    <div className="portal-page__notice-editor" data-compact={compact || undefined}>
      <label className="portal-page__switch-inline" htmlFor={`${idPrefix}-notice-enabled`}
        data-checked={value.enabled || undefined}>
        <span className="portal-page__switch-text">
          <strong>客户打开链接时弹出告知说明</strong>
          <small>适合说明截单时间、结算规则、限购或联络方式，客户确认阅读后可随时在顶栏重看。</small>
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
              <label htmlFor={`${idPrefix}-notice-title`}>告知标题</label>
              <span className="portal-page__char-count ui-num">{[...value.title].length} / 120</span>
            </div>
            <input
              id={`${idPrefix}-notice-title`}
              value={value.title}
              disabled={disabled}
              placeholder="例如：填写前请先确认以下事项"
              onChange={event => onChange({ ...value, title: event.currentTarget.value })}
            />
          </div>

          <div className="portal-page__field">
            <div className="portal-page__field-label-row portal-page__notice-body-head">
              <label htmlFor={`${idPrefix}-notice-body`}>告知正文</label>
              <MarkdownModeToggle mode={bodyMode} onModeChange={setBodyMode} disabled={disabled} hint />
              <span className="portal-page__char-count ui-num">{[...value.body].length} / 4000</span>
            </div>
            {bodyMode === 'edit' ? (
              <div className="portal-page__notice-textarea-wrap" {...imageInputEvents(handleFiles, disabled || Boolean(uploadName))}>
                <textarea id={`${idPrefix}-notice-body`} value={value.body} disabled={disabled}
                  placeholder="可填写截单时间、结算规则、限购或联络方式；粘贴或拖入的图片会加入告知附图"
                  onChange={event => onChange({ ...value, body: event.currentTarget.value })} />
                <button type="button" className="portal-page__notice-upload" aria-label="上传告知附图"
                  title="上传告知附图（支持点击选择、粘贴或拖入）"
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
                aria-label="告知正文 Markdown 预览">
                <SafeMarkdown content={value.body} compact headingOffset={2}
                  emptyFallback={<span className="safe-markdown__empty">暂无告知正文内容</span>} />
              </div>
            )}
            <small className="portal-page__hint">已附 {images.length} / {CUSTOMER_PORTAL_MAX_NOTICE_IMAGES} 张</small>
            <PortalNoticeImages client={scope.client} images={images} disabled={disabled}
              onRemove={path => {
                const remaining = images.filter(image => image !== path);
                uploads.retain(remaining);
                onChange({ ...value, images: remaining });
              }} />
            {uploadName && <span className="portal-page__upload-chip" role="status">正在上传 {uploadName}…</span>}
            {uploadError && <small className="portal-page__error" role="alert">{uploadError}</small>}
          </div>

          <small className="portal-page__hint">
            修改告知内容并保存后，已阅读过的客户再次打开链接时会重新看到新版说明。
          </small>

          {hasPreview && (
            <div className="portal-page__notice-preview" aria-label="客户弹窗实时预览">
              <div className="portal-page__notice-preview-head">
                <span>
                  <Bell size={13} aria-hidden="true" />
                  客户弹窗预览
                </span>
                {versionTag && <span className="ui-num">{versionTag}</span>}
              </div>
              <strong className="portal-page__notice-preview-title">
                {value.title.trim() || '（未填写标题）'}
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
