import { useId, useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import { CircleCheck, Link2, MapPin, Plus, X } from 'lucide-react';
import {
  FIVE_TIER_PRIORITIES, STANDARD_PRIORITY_DISPLAY_LABELS, THREE_TIER_PRIORITIES,
  isDemandPriority, type DemandPriority, type EventPriorityMode,
} from '../../domain/priority.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../../i18n/workspace.ts';
import { priorityForMode, proposalTarget } from '../../lib/copilot-replies.ts';
import { validateCopilotProposal } from '../../lib/ai-copilot-exec.ts';
import type {
  CopilotExecutedResult, CopilotProposal, CopilotProposalItem, CopilotProposalStatus,
} from '../../lib/ai-copilot.ts';
import { Button } from '../../ui/index.ts';

export type CopilotEventOption = {
  id: string;
  teamId: string;
  name: string;
  canManage?: boolean;
  priorityMode?: EventPriorityMode;
};
export type DraftReader = () => { proposal: CopilotProposal; attachCatalogImages: boolean } | null;
export type CopilotProposalCardProps = {
  readerRef?: Ref<DraftReader>;
  proposal: CopilotProposal;
  status: CopilotProposalStatus;
  executedResult: CopilotExecutedResult | null;
  events: readonly CopilotEventOption[];
  hasSourceImages: boolean;
  busy?: boolean;
  saving?: boolean;
  error?: string | null;
  onConfirm: (edited: CopilotProposal, attachCatalogImages: boolean) => Promise<void>;
  onDismiss: () => Promise<void>;
};

/** Validation and executor error codes mapped to their messages. */
export const COPILOT_PROPOSAL_ERRORS: Readonly<Record<string, WorkspaceMessageKey>> = {
  NO_PERMISSION: 'copilotProposalErrNoPermission',
  PROPOSAL_CONFLICT: 'copilotProposalConflict',
  IMAGE_UNAVAILABLE: 'copilotImageUnavailable',
  BATCH_JOIN_REQUIRED: 'copilotBatchJoinRequired',
  MISSING_EVENT: 'copilotProposalErrMissingEvent',
  MISSING_BOOTH: 'copilotProposalErrMissingBooth',
  MISSING_CUSTOMER: 'copilotProposalErrMissingCustomer',
  MISSING_ITEMS: 'copilotProposalErrMissingItems',
  BOOTH_NOT_FOUND: 'copilotProposalErrBoothNotFound',
};

const MAX_ITEMS = 30;
const MAX_QUANTITY = 999;
const MAX_PRICE = 10_000_000;

const formatYen = (minor: number) => `¥${minor.toLocaleString('en-US')}`;

/** The Edge Function answers `urgent` / `optional`; stored tasks only accept `must` / `casual`. */
function toDemandPriority(value: string): DemandPriority {
  if (value === 'urgent') return 'must';
  if (value === 'optional') return 'casual';
  return isDemandPriority(value) ? value : 'normal';
}

/**
 * The executor trusts a matched booth ID over the typed code, so every location edit has to drop it,
 * together with a circle name that was only copied from that booth.
 */
function dropBoothMatch(proposal: CopilotProposal): CopilotProposal {
  const copiedName = proposal.boothMatch?.existingBoothName;
  return {
    ...proposal,
    boothMatch: null,
    boothName: copiedName && proposal.boothName === copiedName ? null : proposal.boothName,
  };
}

function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className="copilot-field" data-wide={wide ? '' : undefined}>
      <span className="copilot-field__label">{label}</span>
      {children}
    </label>
  );
}

function ItemList({ items }: { items: readonly CopilotProposalItem[] }) {
  return (
    <ul className="copilot-proposal__list">
      {items.map((item, index) => (
        <li key={index}>
          <span className="copilot-proposal__list-name">{item.itemName}</span>
          <span className="ui-num">×{item.quantity}</span>
          {item.unitPriceMinor != null && <span className="ui-num copilot-proposal__list-price">{formatYen(item.unitPriceMinor)}</span>}
        </li>
      ))}
    </ul>
  );
}

export function CopilotProposalCard({
  proposal, status, executedResult, events, readerRef, hasSourceImages, busy = false, saving = false, error = null, onConfirm, onDismiss,
}: CopilotProposalCardProps) {
  const { t, locale } = useWorkspaceMessages();
  const titleId = useId();
  const [draft, setDraft] = useState<CopilotProposal>(() => ({ ...proposal, priority: toDemandPriority(proposal.priority) }));
  const [attachCatalog, setAttachCatalog] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);

  const target = proposalTarget(draft, events);
  const selectedEventMode = target.priorityMode;
  const selectablePriorities = selectedEventMode === 'three_tier' ? THREE_TIER_PRIORITIES : FIVE_TIER_PRIORITIES;
  const effectivePriority = priorityForMode(draft.priority, selectedEventMode);
  const match = draft.boothMatch?.matched ? draft.boothMatch : null;
  const sourceUrl = draft.boothInfoUrl && /^https?:\/\//i.test(draft.boothInfoUrl) ? draft.boothInfoUrl : null;
  const shownError = localError ?? error;
  const readOnly = Boolean(target.id && !target.writable && !target.join);
  useImperativeHandle(readerRef, () => readDraft);

  if (status !== 'pending') {
    const executed = status === 'executed';
    const summary = executed ? (executedResult?.customerName && executedResult.boothCode
      ? t('copilotProposalDoneSummary', {
        customer: executedResult.customerName, count: executedResult.itemCount, booth: executedResult.boothCode,
      }) : '')
      : [proposal.eventName, proposal.boothCode, proposal.customerName].filter(Boolean).join(' · ');
    return (
      <section className="copilot-proposal" data-status={status} aria-labelledby={titleId}>
        <header className="copilot-proposal__head">
          <h3 id={titleId}>{t('copilotProposalTitle')}</h3>
          <span className="copilot-proposal__badge">
            {executed && <CircleCheck size={13} aria-hidden="true" />}
            {t(executed ? 'copilotProposalExecutedBadge' : 'copilotProposalDismissedBadge')}
          </span>
        </header>
        {summary && <p className="copilot-proposal__summary ui-num">{summary}</p>}
        <ItemList items={executed ? executedResult?.items ?? [] : proposal.items} />
      </section>
    );
  }

  function edit(update: (current: CopilotProposal) => CopilotProposal) {
    setLocalError(null);
    setDraft(update);
  }
  function editItem(index: number, patch: Partial<CopilotProposalItem>) {
    edit(current => ({ ...current, items: current.items.map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
  }
  function changeEvent(eventId: string) {
    const next = events.find(item => item.id === eventId);
    // Days and halls belong to one event, so they never carry over to another.
    edit(current => ({
      ...dropBoothMatch(current), eventId: next?.id ?? null, teamId: next?.teamId ?? null, eventName: next?.name ?? null,
      canManageEvent: next?.canManage, priorityMode: next?.priorityMode, previewEventId: null, canJoinToWrite: false,
      targetEventAccess: next?.canManage ? 'writable' : 'readonly_member', eventDay: null, hallName: null,
    }));
  }
  function changePrice(index: number, raw: string) {
    const parsed = Number.parseInt(raw, 10);
    const price = Number.isFinite(parsed) ? Math.min(MAX_PRICE, Math.max(0, parsed)) : null;
    const cap = draft.items[index]?.maxUnitPriceMinor ?? null;
    editItem(index, { unitPriceMinor: price, maxUnitPriceMinor: cap !== null && price !== null && price > cap ? null : cap });
  }
  function changeQuantity(index: number, raw: string) {
    const parsed = Number.parseInt(raw, 10);
    // 0 stands for a field that is still empty; blur and confirm turn it back into 1.
    editItem(index, { quantity: Number.isFinite(parsed) ? Math.min(MAX_QUANTITY, Math.max(0, parsed)) : 0 });
  }
  function readDraft() {
    if (busy || status !== 'pending') return null;
    const edited: CopilotProposal = {
      ...draft,
      ...(target.writable ? { eventId: target.id ?? null, canManageEvent: true, targetEventAccess: 'writable' as const,
        previewEventId: null, canJoinToWrite: false } : { canManageEvent: false }),
      priority: effectivePriority, priorityMode: selectedEventMode,
      boothCode: draft.boothCode?.trim() || null,
      boothName: draft.boothName?.trim() || null,
      customerName: draft.customerName?.trim() || null,
      orderNote: draft.orderNote?.trim() || null,
      items: draft.items.filter(item => item.itemName.trim())
        .map(item => ({ ...item, itemName: item.itemName.trim(), quantity: Math.max(1, item.quantity) })),
    };
    const code = readOnly ? 'NO_PERMISSION' : validateCopilotProposal(target.join
      ? { ...edited, eventId: draft.previewEventId ?? null, canManageEvent: true, targetEventAccess: 'writable' }
      : edited);
    setLocalError(code ? t(COPILOT_PROPOSAL_ERRORS[code] ?? 'copilotErrGeneric') : null);
    return code ? null : { proposal: edited, attachCatalogImages: hasSourceImages && attachCatalog };
  }
  function confirm() {
    const result = readDraft();
    if (result) void onConfirm(result.proposal, result.attachCatalogImages);
  }

  // Not a <form>: Enter inside a field must never write tasks.
  return (
    <section className="copilot-proposal" data-status="pending" aria-labelledby={titleId} aria-busy={busy || undefined}>
      <header className="copilot-proposal__head">
        <h3 id={titleId}>{t('copilotProposalTitle')}</h3>
      </header>
      {match && (
        <p className="copilot-proposal__match ui-num">
          <MapPin size={13} aria-hidden="true" />
          {[match.hallName, match.boothCode, match.existingBoothName].filter(Boolean).join(' · ')}
        </p>
      )}
      <fieldset className="copilot-proposal__fields" disabled={busy}>
        <Field label={t('copilotProposalEventLabel')} wide>
          <select value={target.id ?? ''} onChange={event => changeEvent(event.currentTarget.value)}>
            {!target.id && <option value="">{t('copilotProposalErrMissingEvent')}</option>}
            {target.id && !events.some(item => item.id === target.id) &&
              <option value={target.id}>{draft.eventName ?? target.id}</option>}
            {events.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </Field>
        <Field label={t('copilotProposalDayLabel')}>
          <input type="date" className="ui-num" value={draft.eventDay ?? ''}
            onChange={event => { const eventDay = event.currentTarget.value || null; edit(current => ({ ...dropBoothMatch(current), eventDay })); }} />
        </Field>
        <Field label={t('copilotProposalBoothLabel')}>
          <input type="text" className="ui-num" maxLength={60} autoComplete="off" autoCapitalize="none" spellCheck={false} value={draft.boothCode ?? ''}
            onChange={event => { const boothCode = event.currentTarget.value; edit(current => ({ ...dropBoothMatch(current), boothCode })); }} />
        </Field>
        <Field label={t('copilotProposalCircleLabel')} wide>
          <input type="text" maxLength={200} autoComplete="off" value={draft.boothName ?? ''}
            onChange={event => { const boothName = event.currentTarget.value; edit(current => ({ ...current, boothName })); }} />
        </Field>
        <Field label={t('copilotProposalCustomerLabel')}>
          <input type="text" maxLength={120} autoComplete="off" value={draft.customerName ?? ''}
            onChange={event => { const customerName = event.currentTarget.value; edit(current => ({ ...current, customerName })); }} />
        </Field>
        {selectedEventMode !== 'off' && <Field label={t('copilotProposalPriorityLabel')}>
          <select value={effectivePriority}
            onChange={event => { const priority = toDemandPriority(event.currentTarget.value); edit(current => ({ ...current, priority })); }}>
            {selectablePriorities.map(tier => <option key={tier} value={tier}>{STANDARD_PRIORITY_DISPLAY_LABELS[locale][tier]}</option>)}
          </select>
        </Field>}
        <Field label={t('copilotProposalNoteLabel')} wide>
          <input type="text" maxLength={500} autoComplete="off" value={draft.orderNote ?? ''}
            onChange={event => { const orderNote = event.currentTarget.value; edit(current => ({ ...current, orderNote })); }} />
        </Field>
      </fieldset>

      <fieldset className="copilot-proposal__items" disabled={busy}>
        <legend>{t('copilotProposalItemsLabel')}</legend>
        {draft.items.map((item, index) => (
          <div className="copilot-item" key={index}>
            <input type="text" className="copilot-item__name" maxLength={200} autoComplete="off" value={item.itemName}
              aria-label={t('copilotProposalItemNamePh')} placeholder={t('copilotProposalItemNamePh')} aria-invalid={!item.itemName.trim() || undefined}
              onChange={event => editItem(index, { itemName: event.currentTarget.value })} />
            <button type="button" className="copilot-icon-btn" aria-label={`${t('copilotProposalRemoveItemAria')} ${item.itemName}`.trim()}
              onClick={() => edit(current => ({ ...current, items: current.items.filter((_, i) => i !== index) }))}>
              <X size={15} aria-hidden="true" />
            </button>
            <span className="copilot-item__numbers ui-num">
              <span aria-hidden="true">×</span>
              <input type="number" inputMode="numeric" min={1} max={MAX_QUANTITY} step={1} value={item.quantity || ''}
                aria-label={t('copilotProposalQtyPh')} placeholder={t('copilotProposalQtyPh')}
                onChange={event => changeQuantity(index, event.currentTarget.value)}
                onBlur={() => { if (item.quantity < 1) editItem(index, { quantity: 1 }); }} />
              <span aria-hidden="true">¥</span>
              <input type="number" inputMode="numeric" min={0} max={MAX_PRICE} step={1} value={item.unitPriceMinor ?? ''}
                aria-label={t('copilotProposalPricePh')} placeholder={t('copilotProposalPricePh')}
                onChange={event => changePrice(index, event.currentTarget.value)} />
              {item.maxUnitPriceMinor != null && <span className="copilot-item__cap">≤ {formatYen(item.maxUnitPriceMinor)}</span>}
            </span>
          </div>
        ))}
        <button type="button" className="copilot-text-btn" disabled={draft.items.length >= MAX_ITEMS}
          onClick={() => edit(current => ({ ...current, items: [...current.items, { itemName: '', quantity: 1, unitPriceMinor: null }] }))}>
          <Plus size={14} aria-hidden="true" />{t('copilotProposalAddItem')}
        </button>
      </fieldset>

      {sourceUrl && (
        <a className="copilot-proposal__source" href={sourceUrl} target="_blank" rel="noreferrer noopener">
          <Link2 size={13} aria-hidden="true" /><span>{sourceUrl.replace(/^https?:\/\//i, '')}</span>
        </a>
      )}
      {hasSourceImages && (
        <label className="copilot-check">
          <input type="checkbox" checked={attachCatalog} disabled={busy} onChange={event => setAttachCatalog(event.currentTarget.checked)} />
          <span>{t('copilotProposalAttachCatalog')}</span>
        </label>
      )}
      {readOnly && <p className="copilot-proposal__summary">{t('copilotReadOnly')}</p>}
      {shownError && <p className="copilot-proposal__error" role="alert">{shownError}</p>}
      <footer className="copilot-proposal__actions">
        <Button variant="ghost" className="copilot-action" disabled={busy} onClick={() => void onDismiss()}>{t('copilotProposalDismiss')}</Button>
        <Button variant="primary" className="copilot-action" disabled={busy || readOnly} loading={saving} onClick={confirm}>
          {t(saving ? 'copilotProposalConfirming' : target.join ? 'copilotJoinWrite' : 'copilotProposalConfirm')}
        </Button>
      </footer>
    </section>
  );
}
