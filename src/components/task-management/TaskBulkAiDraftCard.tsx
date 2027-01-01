import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useId, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ChevronDown, CircleCheck, Link2, Plus, TriangleAlert, Undo2, X } from 'lucide-react';
import {
  FIVE_TIER_PRIORITIES, STANDARD_PRIORITY_DISPLAY_LABELS, THREE_TIER_PRIORITIES,
  isDemandPriority, type DemandPriority, type EventPriorityMode,
} from '../../domain/priority.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import type { CopilotProposal, CopilotProposalItem } from '../../lib/ai-copilot.ts';
import { priorityForMode } from '../../lib/copilot-replies.ts';
import type { TaskBulkAiDraft, TaskBulkAiDraftStatus } from '../../lib/task-ai-bulk.ts';
import { Button } from '../../ui/index.ts';
import {
  CopilotBoothCode, CopilotBoothVerifyBar, applyBoothCandidate, applyBoothMatch, dropBoothMatch, useCopilotBoothVerify,
} from '../copilot/CopilotBoothVerifyBar.tsx';
import './task-bulk-ai.css';

export type TaskBulkAiDraftCardProps = {
  draft: TaskBulkAiDraft;
  index: number;
  /** The live booth check needs both. Without them the card shows what the proposal already says. */
  client?: SupabaseClient;
  userId?: string;
  days?: readonly string[];
  priorityMode?: EventPriorityMode;
  hasSourceImages: boolean;
  busy?: boolean;
  /** Initial state only. When omitted, editable cards start open and resolved cards start compact. */
  defaultExpanded?: boolean;
  onChange: (draftId: string, updater: (current: TaskBulkAiDraft) => TaskBulkAiDraft) => void;
  onCommitSingle: (draftId: string) => void | Promise<void>;
  onDismiss: (draftId: string) => void;
};

const MAX_ITEMS = 30;
const MAX_QUANTITY = 999;
const MAX_PRICE = 10_000_000;
const formatYen = (minor: number) => `¥${minor.toLocaleString('en-US')}`;
const isEditable = (status: TaskBulkAiDraftStatus) => status === 'pending' || status === 'error';

function parseWhole(raw: string, max: number): number | null {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(0, parsed)) : null;
}

/** The Edge Function answers `urgent` / `optional`; stored tasks only accept `must` / `casual`. */
const toDemandPriority = (value: string): DemandPriority =>
  value === 'urgent' ? 'must' : value === 'optional' ? 'casual' : isDemandPriority(value) ? value : 'normal';

/** Reference total of the priced items. A trailing `+` means that some items have no price yet. */
function formatSubtotal(items: readonly CopilotProposalItem[]): string | null {
  const priced = items.filter(item => item.unitPriceMinor != null);
  if (priced.length === 0) return null;
  const total = priced.reduce((sum, item) => sum + (item.unitPriceMinor ?? 0) * item.quantity, 0);
  return `${formatYen(total)}${priced.length < items.length ? '+' : ''}`;
}

/** What the card's fields mean once they are written: trimmed text, no blank item rows, at least one of everything. */
export function tidyTaskBulkAiProposal(proposal: CopilotProposal): CopilotProposal {
  const boothName = (proposal.boothName === '' ? '' : (proposal.boothName ?? proposal.circleName))?.trim() || null;
  return {
    ...proposal,
    boothCode: proposal.boothCode?.trim() || null, boothName, circleName: boothName,
    customerName: proposal.customerName?.trim() || null, orderNote: proposal.orderNote?.trim() || null,
    items: proposal.items.filter(item => item.itemName.trim())
      .map(item => ({ ...item, itemName: item.itemName.trim(), quantity: Math.max(1, item.quantity) })),
  };
}

/** Two drafts with the same key order the same things for the same person at the same booth. */
export const taskBulkAiOrderKey = ({ eventDay, hallName, boothCode, boothName, customerName, priority, orderNote, items }: CopilotProposal) =>
  JSON.stringify([eventDay, hallName, boothCode, boothName, customerName, priority, orderNote,
    items.map(item => [item.itemName, item.quantity, item.unitPriceMinor ?? null, item.maxUnitPriceMinor ?? null])]);

/** `wide` takes the whole row at every width, or only in narrow containers. */
function Field({ label, wide, children }: { label: string; wide?: 'always' | 'narrow'; children: ReactNode }) {
  return (
    <label className="tba-field" data-wide={wide}>
      <span className="tba-field__label">{label}</span>
      {children}
    </label>
  );
}

/** One booth order waiting for review. The draft lives in the host, so folding or remounting a card loses nothing. */
export function TaskBulkAiDraftCard({
  draft, index, client, userId, days, priorityMode = 'three_tier', hasSourceImages, busy = false, defaultExpanded,
  onChange, onCommitSingle, onDismiss,
}: TaskBulkAiDraftCardProps) {
  const { t, locale } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const cardId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const { proposal, status } = draft;
  const editable = isEditable(status);
  const locked = busy || !editable;
  const [expanded, setExpanded] = useState(defaultExpanded ?? editable);
  const [lastStatus, setLastStatus] = useState(status);
  // Adjusted while rendering, so a card that was just saved folds up without flashing its form first.
  if (lastStatus !== status) {
    setLastStatus(status);
    if (status === 'saved' || status === 'dismissed') setExpanded(false);
    else if (status === 'error' || lastStatus === 'dismissed') setExpanded(true);
  }

  const verification = useCopilotBoothVerify({
    client, userId, draft: proposal, enabled: editable && (expanded || index < 8),
    onMatch: match => onChange(draft.id, current => ({ ...current, proposal: applyBoothMatch(current.proposal, match) })),
  });

  const statusLabels: Readonly<Record<TaskBulkAiDraftStatus, string>> = {
    pending: t('tbaStatusPending'),
    saving: t('tbaStatusSaving'),
    saved: t('tbaStatusSaved'),
    error: t('tbaStatusError'),
    dismissed: t('tbaStatusDismissed'),
  };
  const errorLabels: Readonly<Record<string, string>> = {
    MISSING_EVENT: t('tbaErrMissingEvent'),
    MISSING_BOOTH: t('tbaErrMissingBooth'),
    MISSING_CUSTOMER: t('tbaErrMissingCustomer'),
    MISSING_ITEMS: t('tbaErrMissingItems'),
    BOOTH_NOT_FOUND: t('tbaErrBoothNotFound'),
    NO_PERMISSION: t('tbaErrNoPermission'),
    IMAGE_UNAVAILABLE: t('tbaErrImageUnavailable'),
  };
  // An unlisted internal code tells the reader nothing, while a plain sentence from the server does.
  const errorText = draft.error
    ? errorLabels[draft.error] ?? (/^[A-Z][A-Z0-9_]*$/.test(draft.error) ? t('tbaErrGeneric') : draft.error)
    : null;

  const shownCode = status === 'saved' && draft.savedBoothCode ? draft.savedBoothCode : proposal.boothCode;
  // Once saved, the check mark only stays when it was earned by the code that is on display.
  const codeState = status !== 'saved'
    ? verification.state
    : verification.state === 'matched' && shownCode === proposal.boothCode ? 'matched' : 'unknown';
  const circleName = (proposal.boothName === '' ? '' : (proposal.boothName ?? proposal.circleName))?.trim();
  const listed = proposal.items.filter(item => item.itemName.trim());
  const facts = [t('tbaCardItemCount', { count: listed.length }), formatSubtotal(listed)].filter(Boolean).join(' · ');
  const dayOptions = !days?.length ? null
    : proposal.eventDay && !days.includes(proposal.eventDay) ? [...days, proposal.eventDay] : days;
  const tiers = priorityMode === 'five_tier' ? FIVE_TIER_PRIORITIES : THREE_TIER_PRIORITIES;
  const sourceUrl = proposal.boothInfoUrl && /^https?:\/\//i.test(proposal.boothInfoUrl) ? proposal.boothInfoUrl : null;

  /** An edit answers the last failure, so the card goes back to waiting. The host keeps its operation id. */
  function updateProposal(update: (current: CopilotProposal) => CopilotProposal) {
    onChange(draft.id, current => ({ ...current, status: 'pending', error: null, proposal: update(current.proposal) }));
  }
  function editItem(itemIndex: number, patch: Partial<CopilotProposalItem>) {
    updateProposal(current => ({
      ...current, items: current.items.map((item, i) => (i === itemIndex ? { ...item, ...patch } : item)),
    }));
  }
  function changePrice(itemIndex: number, raw: string) {
    const price = parseWhole(raw, MAX_PRICE);
    const cap = proposal.items[itemIndex]?.maxUnitPriceMinor ?? null;
    editItem(itemIndex, { unitPriceMinor: price, maxUnitPriceMinor: cap !== null && price !== null && price > cap ? null : cap });
  }
  function changeDay(event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) {
    const eventDay = event.currentTarget.value || null;
    updateProposal(current => ({ ...dropBoothMatch(current), eventDay }));
  }
  const textField = (key: 'boothName' | 'customerName' | 'orderNote', maxLength: number) => ({
    type: 'text', maxLength, autoComplete: 'off', disabled: locked,
    value: (key === 'boothName' ? (proposal.boothName === '' ? '' : (proposal.boothName ?? proposal.circleName)) : proposal[key]) ?? '',
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.currentTarget;
      updateProposal(current => ({ ...current, [key]: value, ...(key === 'boothName' ? { circleName: value } : {}) }));
    },
  });
  /** The pressed button disappears with the status change, so keyboard focus moves to the card header first. */
  function leaveWith(action: () => void) {
    toggleRef.current?.focus({ preventScroll: true });
    action();
  }

  return (
    <section className="tba-card" data-status={status} data-expanded={expanded ? '' : undefined}
      aria-labelledby={`${cardId}-title`} aria-busy={status === 'saving' || undefined}>
      <h3 className="tba-card__head" id={`${cardId}-title`}>
        <button ref={toggleRef} type="button" className="tba-card__toggle" aria-expanded={expanded}
          aria-controls={expanded ? `${cardId}-body` : undefined} onClick={() => setExpanded(!expanded)}>
          <span className="tba-card__index ui-num">{`#${index + 1}`}</span>
          <span className="tba-card__lead">
            <CopilotBoothCode code={displayCode(shownCode)} state={codeState} />
            {circleName && <span className="tba-card__circle">{circleName}</span>}
          </span>
          <span className="tba-card__facts ui-num">{facts}</span>
          {draft.duplicates.length > 0 && (
            <span className="tba-card__dupe ui-num">
              <TriangleAlert size={12} aria-hidden="true" />{t('tbaDuplicateBadge', { count: draft.duplicates.length })}
            </span>
          )}
          <span className="tba-card__status">{statusLabels[status]}</span>
          <ChevronDown className="tba-card__chevron" size={16} aria-hidden="true" />
        </button>
      </h3>

      {expanded && (
        <div className="tba-card__body" id={`${cardId}-body`}>
          {draft.duplicates.length > 0 && (
            <div className="tba-card__dupes" role="note">
              <p>{t('tbaDuplicateHint')}</p>
              <ul>
                {draft.duplicates.map((hit, i) => (
                  <li key={`${hit.taskId}-${i}`} className="ui-num">
                    {`${[displayCode(hit.boothCode), hit.customerName, hit.itemName].filter(Boolean).join(' · ')} × ${hit.quantityRequested}`}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="tba-card__fields">
            <Field label={t('tbaFieldDay')}>
              {dayOptions ? (
                <select className="ui-num" value={proposal.eventDay ?? ''} disabled={locked} onChange={changeDay}>
                  <option value="">{t('tbaFieldDayUnset')}</option>
                  {dayOptions.map(day => <option key={day} value={day}>{day}</option>)}
                </select>
              ) : (
                <input type="date" className="ui-num" value={proposal.eventDay ?? ''} disabled={locked} onChange={changeDay} />
              )}
            </Field>
            <Field label={t('tbaFieldBooth')}>
              <input type="text" className="ui-num" maxLength={60} autoComplete="off" autoCapitalize="none" spellCheck={false}
                value={proposal.boothCode ?? ''} disabled={locked} aria-invalid={draft.error === 'MISSING_BOOTH' || undefined}
                aria-describedby={verification.state === 'unknown' ? undefined : `${cardId}-booth`}
                onChange={event => {
                  const boothCode = event.currentTarget.value;
                  updateProposal(current => ({ ...dropBoothMatch(current), boothCode }));
                }} />
            </Field>
            <CopilotBoothVerifyBar id={`${cardId}-booth`} draft={proposal} verification={verification} disabled={locked}
              onPick={candidate => updateProposal(current => applyBoothCandidate(current, candidate))} />
            <Field label={t('tbaFieldCircle')} wide={priorityMode === 'off' ? 'narrow' : 'always'}><input {...textField('boothName', 200)} /></Field>
            <Field label={t('tbaFieldCustomer')} wide={priorityMode === 'off' ? 'narrow' : undefined}>
              <input {...textField('customerName', 120)} aria-invalid={draft.error === 'MISSING_CUSTOMER' || undefined} />
            </Field>
            {priorityMode !== 'off' && (
              <Field label={t('tbaFieldPriority')}>
                <select value={priorityForMode(toDemandPriority(proposal.priority), priorityMode)} disabled={locked}
                  onChange={event => {
                    const priority = toDemandPriority(event.currentTarget.value);
                    updateProposal(current => ({ ...current, priority }));
                  }}>
                  {tiers.map(tier => <option key={tier} value={tier}>{STANDARD_PRIORITY_DISPLAY_LABELS[locale][tier]}</option>)}
                </select>
              </Field>
            )}
            <Field label={t('tbaFieldNote')} wide="always"><input {...textField('orderNote', 500)} /></Field>
          </div>

          <div className="tba-card__items" role="group" aria-labelledby={`${cardId}-items`}>
            <span className="tba-field__label" id={`${cardId}-items`}>{t('tbaItemsLabel')}</span>
            {proposal.items.map((item, i) => (
              <div className="tba-item" key={i}>
                <input type="text" className="tba-item__name" maxLength={200} autoComplete="off" value={item.itemName} disabled={locked}
                  aria-label={t('tbaItemName')} placeholder={t('tbaItemName')} aria-invalid={!item.itemName.trim() || undefined}
                  onChange={event => editItem(i, { itemName: event.currentTarget.value })} />
                <span className="tba-item__numbers ui-num">
                  <span aria-hidden="true">×</span>
                  <input type="number" className="tba-item__qty" inputMode="numeric" min={1} max={MAX_QUANTITY} step={1}
                    value={item.quantity || ''} disabled={locked} aria-label={t('tbaItemQuantity')}
                    onChange={event => editItem(i, { quantity: parseWhole(event.currentTarget.value, MAX_QUANTITY) ?? 0 })}
                    onBlur={() => { if (item.quantity < 1) editItem(i, { quantity: 1 }); }} />
                  <span aria-hidden="true">¥</span>
                  <input type="number" className="tba-item__price" inputMode="numeric" min={0} max={MAX_PRICE} step={1}
                    value={item.unitPriceMinor ?? ''} disabled={locked} aria-label={t('tbaItemPrice')} placeholder={t('tbaItemPrice')}
                    onChange={event => changePrice(i, event.currentTarget.value)} />
                  {item.maxUnitPriceMinor != null && <span className="tba-item__cap">{`≤ ${formatYen(item.maxUnitPriceMinor)}`}</span>}
                </span>
                <button type="button" className="tba-icon-btn" disabled={locked}
                  aria-label={t('tbaItemRemove', { item: item.itemName.trim() || `#${i + 1}` })}
                  onClick={() => updateProposal(current => ({ ...current, items: current.items.filter((_, other) => other !== i) }))}>
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
            ))}
            {editable && (
              <button type="button" className="tba-text-btn" disabled={locked || proposal.items.length >= MAX_ITEMS}
                onClick={() => updateProposal(current => ({
                  ...current, items: [...current.items, { itemName: '', quantity: 1, unitPriceMinor: null }],
                }))}>
                <Plus size={14} aria-hidden="true" />{t('tbaItemAdd')}
              </button>
            )}
          </div>

          {sourceUrl && (
            <a className="tba-card__link" href={sourceUrl} target="_blank" rel="noreferrer noopener">
              <Link2 size={13} aria-hidden="true" /><span>{sourceUrl.replace(/^https?:\/\//i, '')}</span>
            </a>
          )}
          {hasSourceImages && editable && (
            <label className="tba-card__check">
              <input type="checkbox" checked={draft.attachCatalogImages} disabled={locked}
                onChange={event => {
                  const attachCatalogImages = event.currentTarget.checked;
                  onChange(draft.id, current => ({ ...current, attachCatalogImages }));
                }} />
              <span>{t('tbaCardAttachCatalog')}</span>
            </label>
          )}
          {errorText && <p className="tba-card__error" role="alert">{errorText}</p>}

          {editable && (
            <div className="tba-card__actions">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => leaveWith(() => onDismiss(draft.id))}>
                {t('tbaCardDismiss')}
              </Button>
              <Button variant="primary" size="sm" disabled={busy} onClick={() => leaveWith(() => void onCommitSingle(draft.id))}>
                {status === 'error' ? t('tbaCardRetry') : t('tbaCardCommit')}
              </Button>
            </div>
          )}
          {status === 'saving' && (
            <div className="tba-card__actions">
              <Button variant="primary" size="sm" loading disabled>{t('tbaStatusSaving')}</Button>
            </div>
          )}
        </div>
      )}

      {/* Outside the fold: resolved cards are compact, and their outcome has to stay in view. */}
      {status === 'saved' && (
        <p className="tba-card__receipt ui-num">
          <CircleCheck size={14} aria-hidden="true" />
          {t('tbaCardSavedReceipt', { booth: shownCode?.trim() || '—', count: draft.savedTaskIds?.length ?? listed.length })}
        </p>
      )}
      {status === 'dismissed' && (
        <div className="tba-card__actions" data-compact="">
          <Button variant="ghost" size="sm" disabled={busy}
            onClick={() => leaveWith(() => onChange(draft.id, current => ({ ...current, status: 'pending', error: null })))}>
            <Undo2 size={14} aria-hidden="true" />{t('tbaCardRestore')}
          </Button>
        </div>
      )}
    </section>
  );
}
