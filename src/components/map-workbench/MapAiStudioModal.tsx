import { useEffect, useId, useRef, useState, type ClipboardEvent, type ComponentProps, type DragEvent, type SyntheticEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Check, ClipboardPaste, Sparkles, Trash2, Undo2, Upload, X } from 'lucide-react';
import { validMapImageSize, type MapTemplateFile } from '../../domain/map-template-file.ts';
import { useMapsMessages } from '../../i18n/maps.ts';
import { decodeImageBlobToRgba, renderVisionOverviewAndCrops, requestMapAiDraftLabels, rescaleDetectionToNatural } from '../../lib/map-ai-client.ts';
import {
  buildInitialAiBlocks, compileAiDraftToMapTemplate, countAiDraftBooths, cycleAiBlockStartCorner, flipAiBlockDirection,
  toggleAiBlockCols, toggleAiBlockIncluded, toggleAiBlockSplit, toggleAiBlockSplitReversed, updateAiBlockPrefix, updateAiBlockRows,
  type MapAiBlockDraft, type MapAiStartCorner, type MapAiVisionBlockLabel,
} from '../../lib/map-ai-compiler.ts';
import { detectMapGeometry, type MapGeometryDetectionResult } from '../../lib/map-ai-geometry.ts';
import type { TemplateImage } from '../../lib/map-template-package.ts';
import TemplateVenuePicker, { type TemplateLocation } from '../TemplateVenuePicker.tsx';
import MapAiStudioCanvas, { aiBlockArrow, aiBlockFlowGlyph, aiBlockHueStyle, aiBlockStartCorner } from './MapAiStudioCanvas.tsx';
import './map-ai-studio.css';

// Structural rows taken from the picker, so the host's richer venue and hall rows are assignable as they are.
type PickerProps = ComponentProps<typeof TemplateVenuePicker>;
type Venue = NonNullable<PickerProps['venues']>[number];
type HallRow = NonNullable<PickerProps['halls']>[number];

export type MapAiStudioModalProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId?: string;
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
type SourceImage = { blob: Blob; name: string; width: number; height: number; url: string };
type BlockChange = (blocks: readonly MapAiBlockDraft[], id: string) => MapAiBlockDraft[];

const STEPS = [['upload', 'aiMapStepUpload'], ['detecting', 'aiMapStepDetect'], ['review', 'aiMapStepReview']] as const;
const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
const CORNER_GLYPH: Record<MapAiStartCorner, string> = { 'top-left': '↖', 'top-right': '↗', 'bottom-left': '↙', 'bottom-right': '↘' };
const fileStem = (name: string) => name.replace(/\.[^.]+$/u, '').trim().slice(0, 200);
const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes('Files');
const needsPrefix = (block: MapAiBlockDraft) => block.confidence === 'fallback' || !block.prefix.trim();
const cornerOf = (blocks: readonly MapAiBlockDraft[], id: string) => blocks.filter(item => item.id === id).map(aiBlockStartCorner)[0];
const claimEvent = (event: SyntheticEvent) => { event.preventDefault(); event.stopPropagation(); };
/** Lets the progress view paint before synchronous canvas work takes over the main thread. */
const nextPaint = () => new Promise<void>(resolve => { setTimeout(resolve, 40); });

async function readImageSize(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return { width: image.naturalWidth, height: image.naturalHeight };
}

const renameBlock = (prefix: string): BlockChange => (blocks, id) => updateAiBlockPrefix(blocks, id, prefix)
  .map((item): MapAiBlockDraft => item.id === id && item.confidence === 'fallback' && item.prefix.trim() ? { ...item, confidence: 'medium' } : item);
const renumberBlock = (startNumber: number): BlockChange => (blocks, id) => blocks.map(item => item.id === id ? { ...item, startNumber } : item);

/** Steps past corners the current flow ignores, so every click visibly moves the first number. */
const moveStartCorner: BlockChange = (blocks, id) => {
  let next = cycleAiBlockStartCorner(blocks, id);
  for (let turn = 0; turn < 2 && cornerOf(next, id) === cornerOf(blocks, id); turn++) next = cycleAiBlockStartCorner(next, id);
  return next;
};

function NumberField({ label, value, max, onCommit }: { label: string; value: number; max: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <label className="map-ai-field"><span>{label}</span><input
    type="number" inputMode="numeric" min={1} max={max} value={draft ?? value} onBlur={() => setDraft(null)}
    onChange={event => {
      const raw = event.currentTarget.value;
      const next = Math.round(Number(raw));
      setDraft(raw);
      if (raw && Number.isFinite(next) && next >= 1) onCommit(Math.min(max, next));
    }}
  /></label>;
}

function Tool({ label, value, disabled = false, onClick }: { label: string; value: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" className="map-ai-tool" disabled={disabled} onClick={onClick}><span>{label}</span><strong>{value}</strong></button>;
}

type BlockInspectorProps = { block: MapAiBlockDraft; index: number; onChange: (change: BlockChange) => void; onClear: () => void };
function BlockInspector({ block, index, onChange, onClear }: BlockInspectorProps) {
  const { t } = useMapsMessages();
  const corner = aiBlockStartCorner(block);
  const cornerFixed = cornerOf(moveStartCorner([block], block.id), block.id) === corner;
  return <section className="map-ai-card" style={aiBlockHueStyle(index)}>
    <header>
      <i className="map-ai-swatch" aria-hidden="true" />
      <strong>{block.prefix.trim() || '?'}</strong>
      {!block.included ? <em className="map-ai-tag is-off">{t('aiMapBlockDiscardedTag')}</em> : needsPrefix(block) && <em className="map-ai-tag">{t('aiMapBlockFallbackTag')}</em>}
      <button type="button" className="map-ai-icon" aria-label={t('bgLibCancel')} onClick={onClear}><X size={16} aria-hidden="true" /></button>
    </header>
    <label className="map-ai-field"><span>{t('aiMapBlockPrefixLabel')}</span>
      <input type="text" maxLength={24} autoComplete="off" value={block.prefix} onChange={event => onChange(renameBlock(event.currentTarget.value))} /></label>
    <div className="map-ai-pair">
      <NumberField label={t('aiMapBlockStartNumLabel')} value={block.startNumber} max={999} onCommit={value => onChange(renumberBlock(value))} />
      <NumberField label={t('aiMapBlockRowsLabel')} value={block.rows} max={60} onCommit={value => onChange((blocks, id) => updateAiBlockRows(blocks, id, value))} />
    </div>
    <div className="map-ai-tools">
      <Tool label={t('aiMapBlockFlipDir')} value={aiBlockFlowGlyph(block)} onClick={() => onChange(flipAiBlockDirection)} />
      <Tool label={t('aiMapBlockCycleCorner')} value={CORNER_GLYPH[corner]} disabled={cornerFixed} onClick={() => onChange(moveStartCorner)} />
      {block.kind === 'island' && <Tool label={t('aiMapBlockColsLabel')} value={t(block.cols === 2 ? 'aiMapBlockColsDouble' : 'aiMapBlockColsSingle')} onClick={() => onChange(toggleAiBlockCols)} />}
      <Tool label={t('aiMapBlockSplitLabel')} value={t(block.split === 'double' ? 'aiMapBlockSplitDouble' : 'aiMapBlockSplitSingle')} onClick={() => onChange(toggleAiBlockSplit)} />
      {block.split === 'double' && <Tool label={t('aiMapBlockSplitReverse')} value={block.splitReversed ? 'b/a' : 'a/b'} onClick={() => onChange(toggleAiBlockSplitReversed)} />}
    </div>
    <button type="button" className={`map-ai-toggle${block.included ? ' is-danger' : ''}`} onClick={() => onChange(toggleAiBlockIncluded)}>
      {block.included ? <Trash2 size={15} aria-hidden="true" /> : <Undo2 size={15} aria-hidden="true" />}
      {t(block.included ? 'aiMapBlockDiscard' : 'aiMapBlockRestore')}
    </button>
  </section>;
}

export default function MapAiStudioModal({
  client, userId, teamId, eventId, venues, halls, scope, defaultLocation, defaultHyphenated, initialFile,
  onCreateVenue, onCreateHall, onConfirmDraft, onUseAsBlankBackground, onClose,
}: MapAiStudioModalProps) {
  const { t } = useMapsMessages();
  const titleId = useId();
  const [step, setStep] = useState<Step>('upload');
  const [mode, setMode] = useState<Mode>('ai');
  const [source, setSource] = useState<SourceImage | null>(null);
  const [name, setName] = useState('');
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
  const nameEditedRef = useRef(false);
  const busy = step === 'detecting';
  const stepIndex = STEPS.findIndex(([key]) => key === step);
  const stats = countAiDraftBooths(blocks);
  const selectedIndex = blocks.findIndex(block => block.id === selectedId);
  const selectedBlock = selectedIndex >= 0 ? blocks[selectedIndex] : null;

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
      if (!nameEditedRef.current) setName(fileStem(fileName));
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
    if (confirmedRef.current || !source || (kind === 'blocks' && (!detection || stats.includedBlocks === 0))) return;
    confirmedRef.current = true;
    const { width, height } = kind === 'blocks' && detection ? detection.imageSize : source;
    const title = name.trim() || fileStem(source.name), background = { name: source.name, width, height, opacity: 1 };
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
    if (selectedBlock) setBlocks(current => change(current, selectedBlock.id));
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
        <button type="button" className="map-ai-paste" title={t('aiMapDropPrompt')} onClick={() => void pasteFromClipboard()}><ClipboardPaste size={15} aria-hidden="true" />Ctrl+V / ⌘V</button>
      </section>
      <section className="map-ai-settings">
        <label className="map-ai-field"><span>{t('aiMapNameLabel')}</span><input type="text" maxLength={200} value={name} placeholder={t('aiMapNamePlaceholder')}
          onChange={event => { nameEditedRef.current = true; setName(event.currentTarget.value); }} /></label>
        <label className="map-ai-check"><input type="checkbox" checked={hyphenated} onChange={event => setHyphenated(event.currentTarget.checked)} /><span>{t('aiMapHyphenatedLabel')}</span></label>
        <div className="map-ai-location"><p>{t('aiMapLocationHint')}</p>
          <TemplateVenuePicker scope={scope} value={location} onChange={setLocation} disabled={busy} venues={venues} halls={halls}
            allowLocalVenue={false} cloudCatalogue onCreateVenue={onCreateVenue} onCreateHall={onCreateHall} /></div>
        {error && <p className="map-ai-error" role="alert">{error}</p>}
        <div className="map-ai-start-actions">
          <button type="button" className="primary" disabled={!source} onClick={() => void start('ai')}>{t('addMapAiStartAiRecommended')}</button>
          <button type="button" className="secondary" disabled={!source} onClick={() => void start('offline')}>{t('addMapAiStartOfflineShort')}</button>
          <button type="button" className="map-ai-quiet" disabled={!source} onClick={() => confirmDraft('blank')}>{t('addMapAiDrawOnlyBtn')}</button>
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
          {blocks.length === 0 ? <p className="map-ai-notice">{t('aiMapNoBlocksWarning')}</p> : aiDegraded && <p className="map-ai-notice">{t('aiMapAiDegradedNotice')}</p>}
          <div className="map-ai-pills"><span>{t('aiMapSummaryBlocks', { blocks: stats.includedBlocks })}</span><span>{t('aiMapSummaryBooths', { booths: stats.totalBooths, cells: stats.totalCells })}</span></div>
          {selectedBlock ? <BlockInspector key={selectedBlock.id} block={selectedBlock} index={selectedIndex} onChange={changeSelected} onClear={() => setSelectedId(null)} />
            : blocks.length > 0 && <>
              <p className="map-ai-hint">{t('aiMapStageDone', { islands: detection.islands.length, walls: detection.wallCandidates.length })}</p>
              <p className="map-ai-hint">{t('aiMapSelectBlockPrompt')}</p>
              <div className="map-ai-chips">{blocks.map((block, index) => <button
                key={block.id} type="button" className={`map-ai-chip${block.included ? '' : ' is-off'}`} style={aiBlockHueStyle(index)} onClick={() => setSelectedId(block.id)}
              ><i className="map-ai-swatch" aria-hidden="true" /><strong>{block.prefix.trim() || '?'}</strong><span aria-hidden="true">{aiBlockArrow(block)}</span>
                {!block.included ? <em className="map-ai-tag is-off">{t('aiMapBlockDiscardedTag')}</em> : needsPrefix(block) && <em className="map-ai-tag">{t('aiMapBlockFallbackTag')}</em>}
              </button>)}</div>
            </>}
        </div>
        <footer className="map-ai-foot">
          {error && <p className="map-ai-error" role="alert">{error}</p>}
          <button type="button" className="secondary" onClick={() => { setError(''); setStep('upload'); }}>{t('aiMapBackToUpload')}</button>
          <button type="button" className="primary" disabled={stats.includedBlocks === 0} onClick={() => confirmDraft('blocks')}>{t('aiMapConfirmToEditor')}</button>
        </footer>
      </aside>
    </div>}
  </div></dialog>;
}
