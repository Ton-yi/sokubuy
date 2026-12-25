import { useEffect, useRef, useState } from 'react';
import { ChevronRight, CircleCheck, Trash2, Undo2, X } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import {
  countAiDraftBooths, cycleAiBlockStartCorner, flipAiBlockDirection, toggleAiBlockCols, toggleAiBlockIncluded,
  toggleAiBlockSplit, toggleAiBlockSplitReversed, updateAiBlockPrefix, updateAiBlockRows,
  type MapAiBlockDraft, type MapAiStartCorner,
} from '../../lib/map-ai-compiler.ts';
import { aiBlockArrow, aiBlockFlowGlyph, aiBlockHueStyle, aiBlockStartCorner } from './MapAiStudioCanvas.tsx';

export type BlockChange = (blocks: readonly MapAiBlockDraft[], id: string) => MapAiBlockDraft[];

export type MapAiReviewPanelProps = {
  blocks: readonly MapAiBlockDraft[];
  selectedId: string | null;
  hyphenated: boolean;
  aiDegraded: boolean;
  onSelect: (id: string | null) => void;
  /** Applies a change to the selected block. */
  onChange: (change: BlockChange) => void;
};

type ReviewIssue = 'missing-prefix' | 'duplicate-prefix' | 'unusual-rows';
type FlaggedBlock = { block: MapAiBlockDraft; index: number; issues: readonly ReviewIssue[] };

const NO_ISSUES: readonly ReviewIssue[] = [];
const CORNER_GLYPH: Record<MapAiStartCorner, string> = { 'top-left': '↖', 'top-right': '↗', 'bottom-left': '↙', 'bottom-right': '↘' };

const prefixKey = (block: MapAiBlockDraft) => block.prefix.normalize('NFKC').trim().toLocaleLowerCase();
const cornerOf = (blocks: readonly MapAiBlockDraft[], id: string) => blocks.filter(item => item.id === id).map(aiBlockStartCorner)[0];

/** First and last booth code the block should produce, e.g. `A-01a … A-24b`. */
export function formatAiBlockBoothRange(block: MapAiBlockDraft, hyphenated: boolean): string {
  const cellsCount = block.kind === 'island' ? block.rows * block.cols : block.rows;
  const start = block.startNumber;
  const end = start + Math.max(0, cellsCount - 1);
  const lead = `${block.prefix.trim() || '?'}${hyphenated ? '-' : ''}`;
  const code = (value: number) => `${lead}${String(value).padStart(2, '0')}`;
  const double = block.split === 'double';
  if (end === start) return double ? `${code(start)}a/b` : code(start);
  return double ? `${code(start)}a … ${code(end)}b` : `${code(start)} … ${code(end)}`;
}

/** Included blocks worth a second look, in canvas order. */
function findFlaggedBlocks(blocks: readonly MapAiBlockDraft[]): FlaggedBlock[] {
  const uses = new Map<string, number>();
  for (const block of blocks) {
    const key = block.included ? prefixKey(block) : '';
    if (key) uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  return blocks.flatMap((block, index): FlaggedBlock[] => {
    if (!block.included) return [];
    const issues: ReviewIssue[] = [];
    if (block.confidence === 'fallback' || !block.prefix.trim()) issues.push('missing-prefix');
    if ((uses.get(prefixKey(block)) ?? 0) > 1) issues.push('duplicate-prefix');
    if (block.rows <= 1 || block.rows >= 45) issues.push('unusual-rows');
    return issues.length > 0 ? [{ block, index, issues }] : [];
  });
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

/** Discarded tag, or one badge per open issue; renders nothing for a settled block. */
function StatusTags({ block, issues }: { block: MapAiBlockDraft; issues: readonly ReviewIssue[] }) {
  const { t } = useMapsMessages();
  if (!block.included) return <em className="map-ai-tag is-off">{t('aiMapBlockDiscardedTag')}</em>;
  if (issues.length === 0) return null;
  return <span className="map-ai-issues">{issues.map(issue => <em key={issue} className="map-ai-tag">
    {issue === 'missing-prefix' ? t('aiMapIssueMissingPrefix')
      : issue === 'duplicate-prefix' ? t('aiMapIssueDuplicatePrefix')
        : t('aiMapIssueUnusualRows', { rows: block.rows })}
  </em>)}</span>;
}

type BlockInspectorProps = {
  block: MapAiBlockDraft;
  index: number;
  issues: readonly ReviewIssue[];
  hyphenated: boolean;
  advancedOpen: boolean;
  onAdvancedOpenChange: (open: boolean) => void;
  onChange: (change: BlockChange) => void;
  onClear: () => void;
};

function BlockInspector({ block, index, issues, hyphenated, advancedOpen, onAdvancedOpenChange, onChange, onClear }: BlockInspectorProps) {
  const { t } = useMapsMessages();
  const corner = aiBlockStartCorner(block);
  const cornerFixed = cornerOf(moveStartCorner([block], block.id), block.id) === corner;
  return <section className="map-ai-card" style={aiBlockHueStyle(index)}>
    <header>
      <i className="map-ai-swatch" aria-hidden="true" />
      <strong>{block.prefix.trim() || '?'}</strong>
      <StatusTags block={block} issues={issues} />
      <button type="button" className="map-ai-icon" aria-label={t('bgLibCancel')} onClick={onClear}><X size={16} aria-hidden="true" /></button>
    </header>
    <p className={`map-ai-range${block.included ? '' : ' is-off'}`}>
      <span>{t('aiMapLiveRangeLabel')}</span><code>{formatAiBlockBoothRange(block, hyphenated)}</code>
    </p>
    <label className="map-ai-field"><span>{t('aiMapBlockPrefixLabel')}</span>
      <input type="text" maxLength={24} autoComplete="off" value={block.prefix} onChange={event => onChange(renameBlock(event.currentTarget.value))} /></label>
    <div className="map-ai-pair">
      <NumberField label={t('aiMapBlockStartNumLabel')} value={block.startNumber} max={999} onCommit={value => onChange(renumberBlock(value))} />
      <NumberField label={t('aiMapBlockRowsLabel')} value={block.rows} max={60} onCommit={value => onChange((blocks, id) => updateAiBlockRows(blocks, id, value))} />
    </div>
    <details className="map-ai-advanced" open={advancedOpen} onToggle={event => onAdvancedOpenChange(event.currentTarget.open)}>
      <summary>{t('aiMapAdvancedToggle')}</summary>
      <div className="map-ai-tools">
        <Tool label={t('aiMapBlockFlipDir')} value={aiBlockFlowGlyph(block)} onClick={() => onChange(flipAiBlockDirection)} />
        <Tool label={t('aiMapBlockCycleCorner')} value={CORNER_GLYPH[corner]} disabled={cornerFixed} onClick={() => onChange(moveStartCorner)} />
        {block.kind === 'island' && <Tool label={t('aiMapBlockColsLabel')} value={t(block.cols === 2 ? 'aiMapBlockColsDouble' : 'aiMapBlockColsSingle')} onClick={() => onChange(toggleAiBlockCols)} />}
        <Tool label={t('aiMapBlockSplitLabel')} value={t(block.split === 'double' ? 'aiMapBlockSplitDouble' : 'aiMapBlockSplitSingle')} onClick={() => onChange(toggleAiBlockSplit)} />
        {block.split === 'double' && <Tool label={t('aiMapBlockSplitReverse')} value={block.splitReversed ? 'b/a' : 'a/b'} onClick={() => onChange(toggleAiBlockSplitReversed)} />}
      </div>
    </details>
    <button type="button" className={`map-ai-toggle${block.included ? ' is-danger' : ''}`} onClick={() => onChange(toggleAiBlockIncluded)}>
      {block.included ? <Trash2 size={15} aria-hidden="true" /> : <Undo2 size={15} aria-hidden="true" />}
      {t(block.included ? 'aiMapBlockDiscard' : 'aiMapBlockRestore')}
    </button>
  </section>;
}

export default function MapAiReviewPanel({ blocks, selectedId, hyphenated, aiDegraded, onSelect, onChange }: MapAiReviewPanelProps) {
  const { t } = useMapsMessages();
  const queueRef = useRef<HTMLUListElement>(null);
  // Kept here so working through the queue does not fold the tools away on every block.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // `null` follows the review state; a click on the summary makes the reviewer's choice stick.
  const [allBlocksChoice, setAllBlocksChoice] = useState<boolean | null>(null);
  const stats = countAiDraftBooths(blocks);
  const reviewQueue = findFlaggedBlocks(blocks);
  const issuesById = new Map(reviewQueue.map(item => [item.block.id, item.issues]));
  const selectedIndex = blocks.findIndex(block => block.id === selectedId);
  const selectedBlock = selectedIndex >= 0 ? blocks[selectedIndex] : null;
  const queuePosition = reviewQueue.findIndex(item => item.block.id === selectedId);
  const allBlocksOpen = allBlocksChoice ?? (reviewQueue.length === 0 && !selectedBlock);

  // Scrolls only the queue itself, so picking a block on a phone never moves the canvas away.
  useEffect(() => {
    const list = queueRef.current;
    const item = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !item) return;
    const frame = list.getBoundingClientRect(), box = item.getBoundingClientRect();
    if (box.top < frame.top) list.scrollTop -= frame.top - box.top;
    else if (box.bottom > frame.bottom) list.scrollTop += box.bottom - frame.bottom;
  }, [selectedId]);

  function selectNextFlagged() {
    const next = reviewQueue[(queuePosition + 1) % reviewQueue.length];
    if (next) onSelect(next.block.id);
  }

  return <>
    {blocks.length === 0 ? <p className="map-ai-notice">{t('aiMapNoBlocksWarning')}</p> : aiDegraded && <p className="map-ai-notice">{t('aiMapAiDegradedNotice')}</p>}
    <div className="map-ai-pills"><span>{t('aiMapSummaryBlocks', { blocks: stats.includedBlocks })}</span><span>{t('aiMapSummaryBooths', { booths: stats.totalBooths, cells: stats.totalCells })}</span></div>
    {blocks.length > 0 && <section className="map-ai-review-queue">
      {reviewQueue.length === 0 ? <p className="map-ai-all-clear"><CircleCheck size={16} aria-hidden="true" />{t('aiMapReviewQueueAllClear')}</p> : <>
        <header>
          <h3>{t('aiMapReviewQueueTitle', { count: reviewQueue.length })}</h3>
          <button type="button" className="map-ai-next" disabled={reviewQueue.length === 1 && queuePosition === 0} onClick={selectNextFlagged}>
            {t('aiMapReviewNextBtn')}<ChevronRight size={15} aria-hidden="true" />
          </button>
        </header>
        <ul ref={queueRef}>{reviewQueue.map(({ block, index, issues }) => <li key={block.id}><button
          type="button" className="map-ai-queue-item" aria-pressed={block.id === selectedId} style={aiBlockHueStyle(index)} onClick={() => onSelect(block.id)}
        ><i className="map-ai-swatch" aria-hidden="true" /><strong>{block.prefix.trim() || '?'}</strong><StatusTags block={block} issues={issues} /></button></li>)}</ul>
      </>}
    </section>}
    {selectedBlock ? <BlockInspector
      key={selectedBlock.id} block={selectedBlock} index={selectedIndex} issues={issuesById.get(selectedBlock.id) ?? NO_ISSUES} hyphenated={hyphenated}
      advancedOpen={advancedOpen} onAdvancedOpenChange={setAdvancedOpen} onChange={onChange} onClear={() => onSelect(null)}
    /> : blocks.length > 0 && <p className="map-ai-hint">{t('aiMapSelectBlockPrompt')}</p>}
    {blocks.length > 0 && <details className="map-ai-all-blocks" open={allBlocksOpen}>
      <summary onClick={event => { event.preventDefault(); setAllBlocksChoice(!allBlocksOpen); }}>{t('aiMapReviewAllBlocksToggle', { count: blocks.length })}</summary>
      <div className="map-ai-chips">{blocks.map((block, index) => <button
        key={block.id} type="button" className={`map-ai-chip${block.included ? '' : ' is-off'}`} aria-pressed={block.id === selectedId}
        style={aiBlockHueStyle(index)} onClick={() => onSelect(block.id)}
      ><i className="map-ai-swatch" aria-hidden="true" /><strong>{block.prefix.trim() || '?'}</strong><span aria-hidden="true">{aiBlockArrow(block)}</span>
        <StatusTags block={block} issues={issuesById.get(block.id) ?? NO_ISSUES} /></button>)}</div>
    </details>}
  </>;
}
