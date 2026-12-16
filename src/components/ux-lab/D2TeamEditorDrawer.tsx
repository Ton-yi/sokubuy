import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { createDefaultDualBannerCrop, type ImageAspectSize } from '../../lib/ux-lab-crop.ts';
import { TEAM_GALLERY_MAX_ITEMS, validateTeamGallery } from '../../lib/ux-lab-domain.ts';
import { FIXTURE_SOURCE_IMAGE_SIZE } from '../../lib/ux-lab-fixtures.ts';
import type { UxLabTeam } from '../../lib/ux-lab-types.ts';
import { DialogTabsBar, Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/index.ts';
import { MarkdownModeToggle, SafeMarkdown, type MarkdownEditorMode } from '../SafeMarkdown.tsx';
import { D2BasicStep } from './D2BasicStep.tsx';
import { D2DualCropPreview } from './D2DualCropPreview.tsx';
import { D2GalleryGrid } from './D2GalleryGrid.tsx';
import { collectTeamMediaUrls, createLocalId, iconInitialOf, useMediaSession } from './d2-media.ts';
import { roleMessageKey, useUxLabI18n, type UxLabMessageKey } from './i18n.ts';
import { UxSheet } from './UxSheet.tsx';

export type D2EditorMode = 'create' | 'edit';
type StepId = 'basic' | 'bio' | 'gallery' | 'crop';

const STEPS: readonly { id: StepId; label: UxLabMessageKey }[] = [
  { id: 'basic', label: 'd2.editor.step.basic' },
  { id: 'bio', label: 'd2.editor.step.bio' },
  { id: 'gallery', label: 'd2.editor.step.galleryCount' },
  { id: 'crop', label: 'd2.editor.step.crop' },
];

const isStepId = (value: unknown): value is StepId => STEPS.some(item => item.id === value);

const FIXTURE_SIZE: ImageAspectSize = { width: FIXTURE_SOURCE_IMAGE_SIZE.width, height: FIXTURE_SOURCE_IMAGE_SIZE.height };

export interface D2TeamEditorDrawerProps {
  mode: D2EditorMode;
  /** Team being edited; ignored in `create` mode. */
  team: UxLabTeam | null;
  onClose: () => void;
  onSubmit: (team: UxLabTeam) => void;
}

/** Blank owner team used by the "new team" wizard. */
export function createBlankTeam(): UxLabTeam {
  return {
    id: createLocalId('team'),
    name: '',
    shortCode: '',
    role: 'owner',
    memberCount: 1,
    activeEventCount: 0,
    totalEventCount: 0,
    palette: 'pine',
    motif: 'comiket',
    iconInitial: '',
    bioMarkdownZh: '',
    bioMarkdownJa: '',
    summaryZh: '',
    summaryJa: '',
    gallery: [],
    bannerCrop: createDefaultDualBannerCrop(FIXTURE_SIZE),
  };
}

/**
 * Create / edit wizard in a wide sheet (full-height bottom drawer on phones). The draft is local
 * until save; uploads are tracked per session so cancel or replace revokes every unused blob URL.
 */
export function D2TeamEditorDrawer({ mode, team, onClose, onSubmit }: D2TeamEditorDrawerProps) {
  const { t, locale } = useUxLabI18n();
  const uid = useId();
  const media = useMediaSession();
  const [draft, setDraft] = useState<UxLabTeam>(() =>
    mode === 'edit' && team ? { ...team, gallery: [...team.gallery] } : createBlankTeam());
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [step, setStep] = useState<StepId>('basic');
  const [submitted, setSubmitted] = useState(false);
  const [bioMode, setBioMode] = useState<MarkdownEditorMode>('edit');
  const [sourceSize, setSourceSize] = useState<ImageAspectSize>(FIXTURE_SIZE);
  const tabListRef = useRef<HTMLDivElement>(null);
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const shownStepRef = useRef(step);

  // Keep the active underline tab in view and scroll the panel back to the top on step switches.
  useEffect(() => {
    if (shownStepRef.current === step) return;
    shownStepRef.current = step;
    if (scrollBodyRef.current) scrollBodyRef.current.scrollTop = 0;
    const active = tabListRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    active?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', inline: 'nearest', block: 'nearest' });
  }, [step]);

  const patch = useCallback((partial: Partial<UxLabTeam>) => setDraft(prev => ({ ...prev, ...partial })), []);

  const setBannerUrl = (url?: string) => {
    const previous = draftRef.current.bannerCustomUrl;
    if (previous && previous !== url) media.release(previous);
    patch({ bannerCustomUrl: url });
  };

  const applyBannerFile = async (file: File) => {
    try {
      const { url, size } = await media.load(file);
      setBannerUrl(url);
      setSourceSize(size);
      patch({ bannerCrop: createDefaultDualBannerCrop(size) });
    } catch {
      // Unreadable image: keep the current banner untouched.
    }
  };

  const resetBanner = () => {
    setBannerUrl(undefined);
    setSourceSize(FIXTURE_SIZE);
    patch({ bannerCrop: createDefaultDualBannerCrop(FIXTURE_SIZE) });
  };

  const nameMissing = !draft.name.trim();
  const index = STEPS.findIndex(item => item.id === step);

  const submit = () => {
    setSubmitted(true);
    if (nameMissing) {
      setStep('basic');
      if (scrollBodyRef.current) scrollBodyRef.current.scrollTop = 0;
      if (typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          scrollBodyRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
        });
      }
      return;
    }
    if (!validateTeamGallery(draft.gallery).valid) {
      setStep('gallery');
      return;
    }
    const name = draft.name.trim();
    const saved: UxLabTeam = {
      ...draft,
      name,
      shortCode: draft.shortCode.trim().toUpperCase(),
      iconInitial: iconInitialOf({ iconInitial: draft.iconInitial, name }),
      summaryZh: draft.summaryZh.trim(),
      summaryJa: draft.summaryJa.trim(),
    };
    media.commit(collectTeamMediaUrls(saved));
    onSubmit(saved);
  };

  const bioValue = locale === 'ja' ? draft.bioMarkdownJa : draft.bioMarkdownZh;
  const roleMeta = `${t(roleMessageKey(draft.role))} · ${t('d2.membersCount', { count: draft.memberCount })}`;

  const footer = (
    <>
      <button type="button" className="ux-btn ux-btn--ghost ux-d2-foot-cancel" onClick={onClose}>
        {t('d2.editor.cancel')}
      </button>
      {index > 0 ? (
        <button type="button" className="ux-btn" onClick={() => setStep(STEPS[index - 1].id)}>
          <ArrowLeft size={15} aria-hidden="true" />
          <span>{t('d2.editor.prev')}</span>
        </button>
      ) : null}
      {index < STEPS.length - 1 ? (
        <button type="button" className="ux-btn ux-btn--tonal" onClick={() => setStep(STEPS[index + 1].id)}>
          <span>{t('d2.editor.next')}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      ) : null}
      <button type="button" className="ux-btn ux-btn--primary" onClick={submit}>
        <Check size={15} aria-hidden="true" />
        <span>{mode === 'create' ? t('d2.editor.create') : t('d2.editor.save')}</span>
      </button>
    </>
  );

  return (
    <UxSheet
      open
      title={mode === 'create' ? t('d2.editor.createTitle') : t('d2.editor.editTitle')}
      onClose={onClose}
      footer={footer}
      variant="dialog"
      size="wide"
      customBody
    >
      {/* Fixed underline tab bar + the one scrolling body (the swipe-down gate reads its scrollTop). */}
      <Tabs value={step} onValueChange={value => { if (isStepId(value)) setStep(value); }}
        className="ux-d2-tabs-shell min-h-0 flex-1">
        <DialogTabsBar hideScrollbar className="ux-d2-tabs-bar" data-sheet-no-swipe="">
          <TabsList ref={tabListRef} variant="underline" className="border-b-0 ux-d2-tabs-list" aria-label={t('d2.editor.stepNav')}>
            {STEPS.map((item, position) => (
              <TabsTrigger
                key={item.id}
                value={item.id}
                className="ux-d2-step-tab"
                data-error={item.id === 'basic' && submitted && nameMissing ? 'true' : 'false'}
              >
                <span className="ux-d2-step-badge ux-num" aria-hidden="true">{position + 1}</span>
                <span className="ux-d2-step-label">
                  {t(item.label, { count: draft.gallery.length, max: TEAM_GALLERY_MAX_ITEMS })}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </DialogTabsBar>

        <div ref={scrollBodyRef} className="ux-sheet-body ux-d2-tabs-body" data-ux-sheet-scroll="">
          <TabsContent value="basic" className="mt-0 ux-d2-panel">
            <D2BasicStep
              draft={draft}
              patch={patch}
              nameError={submitted && nameMissing}
              autoFocusName={mode === 'create'}
              media={media}
              onBannerFile={file => { void applyBannerFile(file); }}
              onBannerReset={resetBanner}
            />
          </TabsContent>
          <TabsContent value="bio" className="mt-0 ux-d2-panel">
            <div className="ux-d2-bio">
              <div className="ux-d2-bio-head">
                <label className="ux-label" htmlFor={`${uid}-bio`}>{t('d2.editor.bioLabel')}</label>
                <MarkdownModeToggle mode={bioMode} onModeChange={setBioMode} />
              </div>
              <p className="ux-d2-hint">{t('d2.editor.bioLocale')} · {t('d2.editor.bioHint')}</p>
              {bioMode === 'edit' ? (
                <textarea
                  id={`${uid}-bio`}
                  className="ux-input ux-d2-textarea"
                  value={bioValue}
                  rows={12}
                  spellCheck={false}
                  onChange={event => patch(locale === 'ja'
                    ? { bioMarkdownJa: event.target.value }
                    : { bioMarkdownZh: event.target.value })}
                />
              ) : (
                <div className="ux-d2-bio-preview">
                  <SafeMarkdown content={bioValue} compact headingOffset={1}
                    emptyFallback={<p className="ux-d2-muted">{t('d2.teamDetail.bioEmpty')}</p>} />
                </div>
              )}
            </div>
          </TabsContent>
          <TabsContent value="gallery" className="mt-0 ux-d2-panel">
            <D2GalleryGrid
              items={draft.gallery}
              onChange={gallery => patch({ gallery })}
              createUrl={media.create}
              releaseUrl={media.release}
              code={draft.shortCode}
            />
          </TabsContent>
          <TabsContent value="crop" className="mt-0 ux-d2-panel">
            <D2DualCropPreview
              value={draft.bannerCrop}
              onChange={bannerCrop => patch({ bannerCrop })}
              palette={draft.palette}
              motif={draft.motif}
              bannerCode={draft.shortCode}
              customUrl={draft.bannerCustomUrl}
              onCustomUrlChange={setBannerUrl}
              sourceSize={sourceSize}
              onSourceSizeChange={setSourceSize}
              onMotifChange={motif => patch({ motif })}
              createUrl={media.create}
              previewTitle={draft.name}
              previewMeta={roleMeta}
            />
          </TabsContent>
        </div>
      </Tabs>
    </UxSheet>
  );
}

export default D2TeamEditorDrawer;
