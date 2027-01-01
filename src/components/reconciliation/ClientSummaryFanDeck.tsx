import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import './reconciliation-v2.css';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Filter, FilterX, Image as ImageIcon, Link2 } from 'lucide-react';
import { ledgerMoney } from '../../lib/field-reconciliation.ts';
import type { ClientReconciliationDeckCard } from '../../lib/reconciliation-workbench-v2.ts';
import { useReconciliationV2Copy, type ReconciliationV2Translate } from './reconciliation-v2-i18n.ts';

export interface ClientSummaryFanDeckProps {
  cards: readonly ClientReconciliationDeckCard[];
  selectedKey: string | null;
  filteredCustomerKey?: string | null;
  /** Blocks selection and actions. Copying an existing link stays available. */
  disabled?: boolean;
  onSelectKey: (customerKey: string) => void;
  onOpenShareCustomizer: (customerKey: string) => void;
  onToggleFilterCustomer?: (customerKey: string) => void;
  onOpenPortalLinks?: () => void;
}

const COPIED_MS = 2000;

export function InkStamp() {
  const { r } = useReconciliationV2Copy();
  return <span className="rv2-stamp">{r('stampVerified')}</span>;
}

/** Every line is verified and nothing is missing, so the summary can go to the client as it is. */
export function isClientSummaryReady(card: ClientReconciliationDeckCard | null | undefined): boolean {
  return Boolean(card && card.verified && card.shortageQty === 0 && card.gaps.pending_allocation === 0 && card.gaps.floor_unhandled === 0);
}

/** What is missing, by reason. Empty when nothing is missing. */
export function formatGapSummary(r: ReconciliationV2Translate, gaps: ClientReconciliationDeckCard['gaps']): string {
  return [
    gaps.short > 0 ? r('gapShort', { n: gaps.short }) : '',
    gaps.pending_allocation > 0 ? r('gapPendingAlloc', { n: gaps.pending_allocation }) : '',
    gaps.floor_unhandled > 0 ? r('gapFloorUnhandled', { n: gaps.floor_unhandled }) : '',
  ].filter(Boolean).join(r('gapSep'));
}

/** Only a confirmed shortage is red. Copies still waiting for a decision are amber. */
function GapPill({ r, card }: { r: ReconciliationV2Translate; card: ClientReconciliationDeckCard }) {
  if (card.shortageQty <= 0) return null;
  return <span className="rv2-gap" data-kind={card.gaps.short > 0 ? 'short' : 'open'}>{formatGapSummary(r, card.gaps)}</span>;
}

interface FanCardProps {
  r: ReconciliationV2Translate;
  card: ClientReconciliationDeckCard;
  picked: boolean;
  disabled: boolean;
  onPick: () => void;
}

function FanCard({ r, card, picked, disabled, onPick }: FanCardProps) {
  const displayCode = useBoothCodeDisplay();
  const total = ledgerMoney(card.actualMinor);
  const ratio = r('deckBoughtRatio', { got: card.fulfilledQty, want: card.requestedQty });
  const ready = isClientSummaryReady(card);
  // aria-label replaces the card's text, so it also has to carry the gaps, the stamp and the ready cue.
  const label = [
    r('deckCardAria', { name: card.displayName, total }),
    ratio,
    formatGapSummary(r, card.gaps),
    card.verified ? r('stampVerified') : '',
    ready ? r('readyCue') : '',
  ].filter(Boolean).join(r('gapSep'));
  return (
    <button type="button" className="rv2-card" data-tone={card.tone} data-ready={ready || undefined} aria-pressed={picked} aria-label={label} disabled={disabled}
      onClick={event => {
        event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        onPick();
      }}>
      <span className="rv2-card-who">
        <i className="rv2-avatar" aria-hidden="true">{card.initial}</i>
        <span>{card.displayName}</span>
      </span>
      <b className="rv2-card-total">{total}</b>
      <small className="rv2-card-ratio">{ratio}</small>
      {card.topBoughtItems.length > 0 ? (
        <span className="rv2-card-items">
          {card.topBoughtItems.map(item => <small key={item.requestId} title={displayCode(item.boothCode)}>
            {item.fulfilledQty} × {item.itemName === item.boothCode ? displayCode(item.boothCode) : item.itemName}
          </small>)}
          {card.moreBoughtCount > 0 ? <small>{r('deckMoreItems', { n: card.moreBoughtCount })}</small> : null}
        </span>
      ) : null}
      {card.shortageQty > 0 || card.verified ? (
        <span className="rv2-card-foot">
          <GapPill r={r} card={card} />
          {ready ? <span className="rv2-ready">✨ {r('readyCue')}</span> : null}
          {card.verified ? <InkStamp /> : null}
        </span>
      ) : null}
    </button>
  );
}

/** Copies the client's portal link. If the clipboard is blocked, the link is selected for a manual copy. */
export function PortalLink({ r, url }: { r: ReconciliationV2Translate; url: string }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'selected'>('idle');
  const codeRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (copyState === 'idle') return;
    const timer = window.setTimeout(() => setCopyState('idle'), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard-unavailable');
      await navigator.clipboard.writeText(url);
      setCopyState('copied');
    } catch {
      if (codeRef.current) window.getSelection()?.selectAllChildren(codeRef.current);
      setCopyState('selected');
    }
  };

  const buttonLabel = copyState === 'copied'
    ? r('deckPortalCopied')
    : copyState === 'selected'
      ? r('deckPortalSelected')
      : r('deckPortalCopy');

  return (
    <div className="rv2-portal" role="group" aria-label={r('deckPortalLabel')}>
      <code ref={codeRef} title={url}>{url}</code>
      <button type="button" className="rv2-btn" data-copied={copyState === 'copied' || undefined} onClick={copy}>
        {copyState === 'copied' ? <Check size={16} strokeWidth={2.6} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
        {buttonLabel}
      </button>
      <span className="rv2-sr" role="status">
        {copyState === 'copied' ? r('deckPortalCopied') : copyState === 'selected' ? r('deckPortalSelected') : ''}
      </span>
    </div>
  );
}

export function ClientSummaryFanDeck({
  cards, selectedKey, filteredCustomerKey = null, disabled = false,
  onSelectKey, onOpenShareCustomizer, onToggleFilterCustomer, onOpenPortalLinks,
}: ClientSummaryFanDeckProps) {
  const { r } = useReconciliationV2Copy();
  const focused = cards.find(card => card.customerKey === selectedKey) ?? cards[0];
  if (!focused) return null;
  const filtering = filteredCustomerKey === focused.customerKey;
  const ready = isClientSummaryReady(focused);

  return (
    <section className="rv2-deck" aria-label={r('deckTitle')}>
      <h3 className="rv2-deck-title">{r('deckTitle')}</h3>
      <div className="rv2-fan-deck" role="group" aria-label={r('deckAria')}>
        {cards.map(card => (
          <FanCard key={card.customerKey} r={r} card={card} picked={card.customerKey === focused.customerKey}
            disabled={disabled} onPick={() => onSelectKey(card.customerKey)} />
        ))}
      </div>

      <div className="rv2-handoff" data-tone={focused.tone}>
        <div className="rv2-handoff-main">
          <p className="rv2-handoff-who">
            <i className="rv2-avatar" aria-hidden="true">{focused.initial}</i>
            <b>{focused.displayName}</b>
            <span className="rv2-badge" data-verified={focused.verified}>{r(focused.verified ? 'stampVerified' : 'stampPending')}</span>
            <GapPill r={r} card={focused} />
          </p>
          <div className="rv2-handoff-actions">
            <button type="button" className="rv2-btn rv2-btn--primary" data-ready={ready || undefined} disabled={disabled}
              onClick={() => onOpenShareCustomizer(focused.customerKey)}>
              {ready ? r('readySummaryCta') : <><ImageIcon size={16} aria-hidden="true" />{r('deckOpenCustomizer')}</>}
            </button>
            {onToggleFilterCustomer ? (
              <button type="button" className="rv2-btn" disabled={disabled} onClick={() => onToggleFilterCustomer(focused.customerKey)}>
                {filtering ? <FilterX size={16} aria-hidden="true" /> : <Filter size={16} aria-hidden="true" />}
                {r(filtering ? 'deckClearFilter' : 'deckFilterClient')}
              </button>
            ) : null}
          </div>
        </div>
        {focused.portalUrl ? (
          /* Keyed by link, so "copied" never carries over to another client. */
          <PortalLink key={focused.portalUrl} r={r} url={focused.portalUrl} />
        ) : (
          <div className="rv2-portal" data-missing="true">
            <p>{r('deckPortalMissing')}</p>
            {onOpenPortalLinks ? (
              <button type="button" className="rv2-btn" disabled={disabled} onClick={onOpenPortalLinks}>
                <Link2 size={16} aria-hidden="true" />{r('deckPortalEnableBtn')}
              </button>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
