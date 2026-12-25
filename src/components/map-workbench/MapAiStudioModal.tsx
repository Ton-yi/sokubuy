import { useEffect, useId, useRef, useState, type ClipboardEvent, type ComponentProps, type DragEvent, type SyntheticEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Check, ClipboardPaste, Sparkles, TriangleAlert, Upload, X } from 'lucide-react';
import { validMapImageSize, type MapTemplateFile } from '../../domain/map-template-file.ts';
import { useMapsMessages } from '../../i18n/maps.ts';
import { decodeImageBlobToRgba, renderVisionOverviewAndCrops, requestMapAiDraftLabels, rescaleDetectionToNatural } from '../../lib/map-ai-client.ts';
import {
  buildInitialAiBlocks, compileAiDraftToMapTemplate, countAiDraftBooths, type MapAiBlockDraft, type MapAiVisionBlockLabel,
} from '../../lib/map-ai-compiler.ts';
import { detectMapGeometry, type MapGeometryDetectionResult } from '../../lib/map-ai-geometry.ts';
import type { TemplateImage } from '../../lib/map-template-package.ts';
import { suggestPrefilledTemplateName } from '../../lib/map-template-series.ts';
import TemplateVenuePicker, { type TemplateLocation } from '../TemplateVenuePicker.tsx';
import MapAiReviewPanel, { type BlockChange } from './MapAiReviewPanel.tsx';
import MapAiStudioCanvas from './MapAiStudioCanvas.tsx';
import './map-ai-studio.css';
import './map-ai-studio-v081.css';

// Structural rows taken from the picker, so the host's richer venue and hall rows are assignable as they are.
type PickerProps = ComponentProps<typeof TemplateVenuePicker>;
type Venue = NonNullable<PickerProps['venues']>[number];
type HallRow = NonNullable<PickerProps['halls']>[number];

export type MapAiStudioModalProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId?: string;
  /** Supplies the series part of the suggested template name, e.g. "C109" in "C109 东456". */
  eventName?: string;
  venues: readonly Pick<Venue, 'id' | 'name'>[];
  halls: readonly HallRow[];
  scope: string;
  defaultLocation?: TemplateLocation | null;
  defaultHyphenated?: boolean;
  initialFile?: File | null;
  onCreateVenue?: (name: string) => Promise<Pick<Venue, 'id' | 'name'>>;
  onCreateHall?: (venue: Pick<Venue, 'id' | 'name'>, name: string) => Promise<HallRow>;
  onConfirmDraft: (imported: { template: MapTemplateFile; image: TemplateImage }, location: TemplateLocation | null) => void;
  onUseAsBlankBackground?: (imported: { template: MapTemplateFile; image: TemplateImage }, location: TemplateLocation | null) => void;
  onClose: () => void;
};

type Step = 'upload' | 'detecting' | 'review';
type Mode = 'ai' | 'offline';
type SelectedMode = Mode | 'blank';
type SourceImage = { blob: Blob; name: string; width: number; height: number; url: string };

const STEPS = [['upload', 'aiMapStepUpload'], ['detecting', 'aiMapStepDetect'], ['review', 'aiMapStepReview']] as const;
const MODES = [
  { key: 'ai', title: 'aiMapModeAiTitle', desc: 'aiMapModeAiDesc' },
  { key: 'offline', title: 'aiMapModeOfflineTitle', desc: 'aiMapModeOfflineDesc' },
  { key: 'blank', title: 'aiMapModeBlankTitle', desc: 'aiMapModeBlankDesc' },
] as const;
const BOOTH_FORMATS = [
  { hyphenated: true, sample: 'A-01a', label: 'applyPrefsHyphenated' },
  { hyphenated: false, sample: 'A01a', label: 'applyPrefsCompact' },
] as const;
const START_LABEL = { ai: 'addMapAiStartAiRecommended', offline: 'addMapAiStartOfflineShort', blank: 'addMapAiDrawOnlyBtn' } as const;
const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
const fileStem = (name: string) => name.replace(/\.[^.]+$/u, '').trim().slice(0, 200);
const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes('Files');
/** Below this, block letters on a full hall map are usually only a few pixels tall. */
const isLowResolution = ({ width, height }: SourceImage) => Math.min(width, height) < 600 || Math.max(width, height) < 900;
const claimEvent = (event: SyntheticEvent) => { event.preventDefault(); event.stopPropagation(); };
/** Lets the progress view paint before synchronous canvas work takes over the main thread. */
const nextPaint = () => new Promise<void>(resolve => { setTimeout(resolve, 40); });

async function readImageSize(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return { width: image.naturalWidth, height: image.naturalHeight };
}

/** Good and bad source photos side by side: a flat plan, and a skewed one with a crease across it. */
function PhotoGuide({ compact }: { compact: boolean }) {
  const { t } = useMapsMessages();
  return <ul className={`map-ai-photo-guide${compact ? ' is-compact' : ''}`}>
    <li className="is-good"><svg viewBox="0 0 72 48" aria-hidden="true">
      <rect className="map-ai-guide-paper" x="7" y="6" width="58" height="36" rx="2" />
      <path className="map-ai-guide-cells" d="M14 12h8v24h-8zM18 12v24M14 20h8M14 28h8M32 12h8v24h-8zM36 12v24M32 20h8M32 28h8M50 12h8v24h-8zM54 12v24M50 20h8M50 28h8" />
      <circle className="map-ai-guide-badge" cx="62" cy="39" r="7.5" /><path className="map-ai-guide-mark" d="M58.5 39l2.5 2.5 4.5-5" />
    </svg><span>{t('aiMapPhotoGuideGood')}</span></li>
    <li className="is-bad"><svg viewBox="0 0 72 48" aria-hidden="true">
      <path className="map-ai-guide-paper" d="M18 7L58 12 67 43 5 36z" />
      <path className="map-ai-guide-cells" d="M21.1 12.5L27.2 13.2 22.3 32.9 14.2 31.9zM24.1 12.9L18.3 32.5M34.6 14.2L40.7 14.8 40.4 34.9 32.3 34.1zM37.7 14.5L36.3 34.5M48.2 15.8L54.3 16.5 58.4 37.1 50.3 36.1zM51.2 16.2L54.4 36.6" />
      <path className="map-ai-guide-crease" d="M10 26L31 20 43 29 63 24" />
      <circle className="map-ai-guide-badge" cx="62" cy="39" r="7.5" /><path className="map-ai-guide-mark" d="M59.2 36.2l5.6 5.6M64.8 36.2l-5.6 5.6" />
    </svg><span>{t('aiMapPhotoGuideBad')}</span></li>
  </ul>;
}

export default function MapAiStudioModal({
  client, userId, teamId, eventId, eventName, venues, halls, scope, defaultLocation, defaultHyphenated, initialFile,
  onCreateVenue, onCreateHall, onConfirmDraft, onUseAsBlankBackground, onClose,
}: MapAiStudioModalProps) {
  const { t } = useMapsMessages();
  const titleId = useId();
  const [step, setStep] = useState<Step>('upload');
  const [selectedMode, setSelectedMode] = useState<SelectedMode>('ai');
  const [mode, setMode] = useState<Mode>('ai');
  const [source, setSource] = useState<SourceImage | null>(null);
  const [typedName, setTypedName] = useState<string | null>(null);
  const [hyphenated, setHyphenated] = useState(defaultHyphenated ?? true);
  const [location, setLocation] = useState<TemplateLocation | null>(defaultLocation ?? null);
  const [detection, setDetection] = useState<MapGeometryDetectionResult | null>(null);
  const [blocks, setBlocks] = useState<MapAiBlockDraft[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [aiDegraded, setAiDegraded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<string | null>(null);
  const runRef = useRef<AbortController | null>(null);
  const detectionRef = useRef<MapGeometryDetectionResult | null>(null);
  const confirmedRef = useRef(false);
  const pickRef = useRef(0);
  const skipAiRef = useRef(false);
  // The suggestion follows the chosen hall (or the file, before one is chosen) until the user types a name.
  const suggestedName = location?.hallName ? suggestPrefilledTemplateName(location.hallName, eventName).slice(0, 200) : fileStem(source?.name ?? '');
  const name = typedName ?? suggestedName;
  const busy = step === 'detecting';
  const stepIndex = STEPS.findIndex(([key]) => key === step);
  const { includedBlocks } = countAiDraftBooths(blocks);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    if (initialFile) void chooseImage(initialFile, initialFile.name);
    return () => {
      dialog?.close();
      runRef.current?.abort();
      pickRef.current++;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, []);

  // Keeps focus (and therefore paste) inside the studio when a step replaces the focused control.
  useEffect(() => { shellRef.current?.focus({ preventScroll: true }); }, [step]);

  async function chooseImage(blob: Blob, fileName: string) {
    if (step !== 'upload') return;
    const ticket = ++pickRef.current;
    const supportedImage = IMAGE_TYPES.includes(blob.type) || (!blob.type && /\.(png|jpe?g|webp)$/i.test(fileName));
    if (!supportedImage || blob.size < 1 || blob.size > 20 * 1024 * 1024) { setError(t('aiMapReadImageError')); return; }
    const url = URL.createObjectURL(blob);
    try {
      const size = await readImageSize(url);
      if (!validMapImageSize(size.width, size.height)) throw new Error('IMAGE_BOUNDS');
      if (ticket !== pickRef.current) { URL.revokeObjectURL(url); return; }
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      setSource({ blob, name: fileName || 'hall-map.png', url, ...size });
      setError('');
    } catch {
      URL.revokeObjectURL(url);
      if (ticket === pickRef.current) setError(t('aiMapReadImageError'));
    }
  }

  async function pasteFromClipboard() {
    if (step !== 'upload') return;
    const ticket = pickRef.current;
    try {
      const items = await navigator.clipboard.read();
      const type = IMAGE_TYPES.find(candidate => items.some(item => item.types.includes(candidate))) ?? '';
      const blob = await items.find(item => item.types.includes(type))?.getType(type);
      if (!blob) throw new Error('IMAGE_MISSING');
      if (ticket === pickRef.current) await chooseImage(blob, `hall-map.${type === 'image/jpeg' ? 'jpg' : type.slice(6)}`);
    } catch { if (ticket === pickRef.current) setError(t('aiMapReadImageError')); }
  }

  function enterReview(result: MapGeometryDetectionResult, labels: readonly MapAiVisionBlockLabel[], degraded: boolean) {
    detectionRef.current = result;
    confirmedRef.current = false;
    setDetection(result);
    setBlocks(buildInitialAiBlocks(result, labels));
    setAiDegraded(degraded);
    setSelectedId(null);
    setStep('review');
  }

  async function start(nextMode: Mode) {
    if (!source || busy) return;
    const run = new AbortController();
    runRef.current?.abort();
    runRef.current = run;
    detectionRef.current = null;
    pickRef.current++;
    skipAiRef.current = nextMode === 'offline';
    setMode(nextMode);
    setError('');
    setDetection(null);
    setStep('detecting');
    let decoded: Awaited<ReturnType<typeof decodeImageBlobToRgba>> | null = null;
    try {
      await nextPaint();
      decoded = await decodeImageBlobToRgba(source.blob);
      if (run.signal.aborted) return;
      const result = rescaleDetectionToNatural(detectMapGeometry(decoded.rgba), decoded.naturalWidth, decoded.naturalHeight);
      detectionRef.current = result;
      if (skipAiRef.current || result.islands.length + result.wallCandidates.length === 0) { enterReview(result, [], false); return; }
      setDetection(result);
      try {
        await nextPaint();
        if (run.signal.aborted) return;
        if (skipAiRef.current) { enterReview(result, [], false); return; }
        const visionPayload = renderVisionOverviewAndCrops(decoded.image, result);
        const { labels } = await requestMapAiDraftLabels(client, { teamId, eventId: eventId ?? null, userId, detection: result, visionPayload }, run.signal);
        if (!run.signal.aborted && !skipAiRef.current) enterReview(result, labels, labels.length === 0);
      } catch {
        // Quota, network, timeout and model failures all continue with the finished geometry.
        if (!run.signal.aborted && !skipAiRef.current) enterReview(result, [], true);
      }
    } catch {
      if (run.signal.aborted) return;
      setStep('upload');
      setError(t('aiMapReadImageError'));
    } finally {
      decoded?.revokeUrl();
      if (runRef.current === run) runRef.current = null;
    }
  }

  function skipAi() {
    skipAiRef.current = true;
    setMode('offline');
    const ready = detectionRef.current;
    if (!ready) return;
    runRef.current?.abort();
    enterReview(ready, [], false);
  }

  /** `blocks` compiles the reviewed detection; `blank` keeps only the picture, for drawing by hand in the editor. */
  function confirmDraft(kind: 'blocks' | 'blank') {
    if (confirmedRef.current || !source || (kind === 'blocks' && (!detection || includedBlocks === 0))) return;
    confirmedRef.current = true;
    const { width, height } = kind === 'blocks' && detection ? detection.imageSize : source;
    const title = name.trim() || suggestedName, background = { name: source.name, width, height, opacity: 1 };
    let template: MapTemplateFile;
    try {
      template = kind === 'blocks' ? compileAiDraftToMapTemplate({ name: title, hyphenated, blocks, background })
        : { format: 'stallrun.map-template.v1', name: title || 'Map', background, cells: [],
          numbering: { format: hyphenated ? 'hyphenated' : 'compact', numberWidth: 2, splitNumbering: 'suffix' } };
    } catch { confirmedRef.current = false; setError(t('aiMapCompileError')); return; }
    const finish = kind === 'blank' ? onUseAsBlankBackground ?? onConfirmDraft : onConfirmDraft;
    finish({ template, image: { blob: source.blob, name: template.background?.name ?? source.name, width, height } }, location);
    onClose();
  }

  function changeSelected(change: BlockChange) {
    setError('');
    if (selectedId) setBlocks(current => change(current, selectedId));
  }

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    // Dismissing the file picker also fires a bubbling "cancel"; only the dialog's own one counts here.
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    if (step === 'review' && selectedId) setSelectedId(null);
    else onClose();
  }

  function handlePaste(event: ClipboardEvent<HTMLDialogElement>) {
    if (step !== 'upload') return;
    const files = Array.from(event.clipboardData.files);
    const file = files.find(item => IMAGE_TYPES.includes(item.type)) ?? files.find(item => item.type.startsWith('image/'));
    if (!file) return;
    claimEvent(event);
    void chooseImage(file, file.name);
  }

  function handleDragOver(event: DragEvent<HTMLDialogElement>) {
    if (!carriesFiles(event)) return;
    claimEvent(event);
    if (step === 'upload') setDragging(true);
  }

  function handleDrop(event: DragEvent<HTMLDialogElement>) {
    if (!carriesFiles(event)) return;
    claimEvent(event);
    setDragging(false);
    const files = Array.from(event.dataTransfer.files);
    const file = files.find(item => IMAGE_TYPES.includes(item.type)) ?? files[0];
    if (file) void chooseImage(file, file.name);
  }

  return <dialog
    ref={dialogRef} className="map-ai-studio-dialog" aria-labelledby={titleId} onCancel={handleCancel}
    onClose={() => { if (dialogRef.current && !dialogRef.current.open) onClose(); }}
    onKeyDown={event => event.stopPropagation()} onPaste={handlePaste} onDragOver={handleDragOver} onDrop={handleDrop}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
  ><div ref={shellRef} className="map-ai-shell" tabIndex={-1}>
    <header className="map-ai-head">
      <div className="map-ai-title"><Sparkles size={20} aria-hidden="true" /><div><h2 id={titleId}>{t('aiMapModalTitle')}</h2><p>{t('aiMapModalSubtitle')}</p></div></div>
      <ol className="map-ai-steps">{STEPS.map(([key, label], index) => <li
        key={key} className={index < stepIndex ? 'is-done' : index === stepIndex ? 'is-current' : ''} aria-current={index === stepIndex ? 'step' : undefined}
      >{t(label)}</li>)}</ol>
      <button type="button" className="map-ai-icon" aria-label={t('bgLibCancel')} onClick={onClose}><X size={20} aria-hidden="true" /></button>
    </header>
    {step === 'upload' && <div className="map-ai-upload">
      <section className={`map-ai-source${dragging ? ' is-over' : ''}`}>
        <input ref={fileRef} type="file" hidden accept={IMAGE_TYPES.join(',')} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void chooseImage(file, file.name);
        }} />
        {source ? <figure className="map-ai-preview"><img src={source.url} alt="" /><figcaption>
          <span><strong>{source.name}</strong><small>{source.width} × {source.height} px</small></span>
          <button type="button" className="secondary" onClick={() => fileRef.current?.click()}>{t('aiMapReplaceImageButton')}</button>
        </figcaption></figure> : <button type="button" className="map-ai-drop" onClick={() => fileRef.current?.click()}>
          <Upload size={30} aria-hidden="true" /><strong>{t('aiMapDropPrompt')}</strong><small>{t('aiMapDropHint')}</small><span>{t('aiMapPickFileButton')}</span>
        </button>}
        {source && isLowResolution(source) && <p className="map-ai-res-warning" role="status">
          <TriangleAlert size={16} aria-hidden="true" /><span>{t('aiMapResLowWarn', { width: source.width, height: source.height })}</span>
        </p>}
        <button type="button" className="map-ai-paste" title={t('aiMapDropPrompt')} onClick={() => void pasteFromClipboard()}><ClipboardPaste size={15} aria-hidden="true" />Ctrl+V / ⌘V</button>
        <PhotoGuide compact={Boolean(source)} />
      </section>
      <section className="map-ai-settings">
        <div className="map-ai-modes" role="radiogroup" aria-label={t('aiMapModeGroupLabel')}>{MODES.map(item => <label key={item.key} className="map-ai-mode">
          <input type="radio" name={`${titleId}-mode`} value={item.key} checked={selectedMode === item.key} onChange={() => setSelectedMode(item.key)} />
          <span><strong>{t(item.title)}{item.key === 'ai' && <em>{t('aiMapModeAiBadge')}</em>}</strong><small>{t(item.desc)}</small></span>
        </label>)}</div>
        <label className="map-ai-field"><span>{t('aiMapNameLabel')}</span><input type="text" maxLength={200} value={name} placeholder={t('aiMapNamePlaceholder')}
          onChange={event => setTypedName(event.currentTarget.value)} /></label>
        <div className="map-ai-field"><span aria-hidden="true">{t('plainBoothFormatHeading')}</span>
          <div className="map-ai-pair" role="radiogroup" aria-label={t('plainBoothFormatHeading')} aria-describedby={`${titleId}-format-note`}>
            {BOOTH_FORMATS.map(item => <label key={item.sample} className="map-ai-mode">
              <input type="radio" name={`${titleId}-format`} checked={hyphenated === item.hyphenated} onChange={() => setHyphenated(item.hyphenated)} />
              <span><strong>{item.sample}</strong><small>{t(item.label)}</small></span>
            </label>)}
          </div>
          <p id={`${titleId}-format-note`} className="map-ai-hint">{t('plainBoothFormatAutoMatchNote')}</p></div>
        <div className="map-ai-location"><p>{t('aiMapLocationHint')}</p>
          <TemplateVenuePicker scope={scope} value={location} onChange={setLocation} disabled={busy} venues={venues} halls={halls}
            allowLocalVenue={false} cloudCatalogue onCreateVenue={onCreateVenue} onCreateHall={onCreateHall} /></div>
        {error && <p className="map-ai-error" role="alert">{error}</p>}
        <div className="map-ai-start-actions">
          <button type="button" className="primary" disabled={!source} onClick={() => {
            if (selectedMode === 'blank') confirmDraft('blank');
            else void start(selectedMode);
          }}>{t(START_LABEL[selectedMode])}</button>
        </div>
      </section>
    </div>}
    {step === 'detecting' && <div className="map-ai-detect">
      {source && <div className="map-ai-scan" aria-hidden="true"><img src={source.url} alt="" /></div>}
      <ul className="map-ai-stages" role="status">
        <li className={detection ? 'is-done' : 'is-live'}><i aria-hidden="true">{detection && <Check size={13} />}</i>{t('aiMapStageGeometry')}</li>
        {mode === 'ai' && <li className={detection ? 'is-live' : 'is-waiting'}><i aria-hidden="true" />{t('aiMapStageVision')}</li>}
      </ul>
      {mode === 'ai' && <button type="button" className="secondary" onClick={skipAi}>{t('aiMapFallbackOfflineButton')}</button>}
    </div>}
    {step === 'review' && source && detection && <div className="map-ai-review">
      <MapAiStudioCanvas imageUrl={source.url} imageSize={detection.imageSize} blocks={blocks} selectedId={selectedId} onSelect={setSelectedId} />
      <aside className="map-ai-inspector">
        <div className="map-ai-inspector-body">
          <MapAiReviewPanel blocks={blocks} selectedId={selectedId} hyphenated={hyphenated} aiDegraded={aiDegraded} onSelect={setSelectedId} onChange={changeSelected} />
        </div>
        <footer className="map-ai-foot">
          {error && <p className="map-ai-error" role="alert">{error}</p>}
          <button type="button" className="secondary" onClick={() => { setError(''); setStep('upload'); }}>{t('aiMapBackToUpload')}</button>
          <button type="button" className="primary" disabled={includedBlocks === 0} onClick={() => confirmDraft('blocks')}>
            {location?.hallName ? t('aiMapConfirmToHallBtn', { hall: location.hallName }) : t('aiMapConfirmToDefaultBtn')}</button>
        </footer>
      </aside>
    </div>}
  </div></dialog>;
}
