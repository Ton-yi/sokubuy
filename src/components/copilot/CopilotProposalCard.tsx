import { useEffect, useId, useImperativeHandle, useRef, useState, type ChangeEvent, type ReactNode, type Ref } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ChevronDown, CircleCheck, Link2, Plus, X } from 'lucide-react';
import {
  FIVE_TIER_PRIORITIES, STANDARD_PRIORITY_DISPLAY_LABELS, THREE_TIER_PRIORITIES,
  isDemandPriority, type DemandPriority, type EventPriorityMode,
} from '../../domain/priority.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../../i18n/workspace.ts';
import { priorityForMode } from '../../lib/copilot-replies.ts';
import { validateCopilotProposal } from '../../lib/ai-copilot-exec.ts';
import type { CopilotExecutedResult, CopilotProposal, CopilotProposalItem, CopilotProposalStatus } from '../../lib/ai-copilot.ts';
import { Button } from '../../ui/index.ts';
import {
  CopilotBoothCode, CopilotBoothVerifyBar, applyBoothCandidate, applyBoothMatch, dropBoothMatch, useCopilotBoothVerify,
} from './CopilotBoothVerifyBar.tsx';
import {
  CopilotJoinGuidance, joinedEventPatch, type CopilotJoinEventOutcome, type CopilotJoinEventRequest, type CopilotPreviewEventInfo,
} from './CopilotJoinGuidance.tsx';
import { buildProposalEventGroups, resolveProposalGuidanceTarget } from './copilot-proposal-helpers.ts';

export type CopilotEventOption = {
  id: string; teamId: string; name: string; canManage?: boolean; priorityMode?: EventPriorityMode;
  joined?: boolean; canJoinDirectly?: boolean; teamSlug?: string | null; eventSlug?: string | null;
};
export type DraftReader = () => { proposal: CopilotProposal; attachCatalogImages: boolean } | null;
export type CopilotProposalCardProps = {
  readerRef?: Ref<DraftReader>;
  /** The live booth check needs both. Without them the card shows what the proposal already says. */
  client?: SupabaseClient; userId?: string;
  proposal: CopilotProposal; status: CopilotProposalStatus; executedResult: CopilotExecutedResult | null;
  events: readonly CopilotEventOption[]; previewEvent?: CopilotPreviewEventInfo | null;
  externalJoinedEvent?: CopilotEventOption | null; indexLabel?: string;
  /** Initial state only. When omitted, pending cards start open and resolved cards start compact. */
  defaultExpanded?: boolean;
  hasSourceImages: boolean; busy?: boolean; error?: string | null;
  onConfirm: (edited: CopilotProposal, attachCatalogImages: boolean) => Promise<void>;
  onDismiss: () => Promise<void>;
  onJoinEvent?: (request: CopilotJoinEventRequest) => Promise<CopilotJoinEventOutcome>;
  onOpenDemandImport?: (teamId: string, eventId: string) => void;
  onDraftChange?: (edited: CopilotProposal, attachCatalog: boolean) => void;
  onJoinedPropagate?: (event: CopilotEventOption) => void;
};

/** Validation and executor error codes mapped to their messages. */
export const COPILOT_PROPOSAL_ERRORS: Readonly<Record<string, WorkspaceMessageKey>> = {
  NO_PERMISSION: 'copilotProposalErrNoPermission', PROPOSAL_CONFLICT: 'copilotProposalConflict',
  IMAGE_UNAVAILABLE: 'copilotImageUnavailable', BATCH_JOIN_REQUIRED: 'copilotBatchJoinRequired',
  MISSING_EVENT: 'copilotProposalErrMissingEvent', MISSING_BOOTH: 'copilotProposalErrMissingBooth',
  MISSING_CUSTOMER: 'copilotProposalErrMissingCustomer', MISSING_ITEMS: 'copilotProposalErrMissingItems',
  BOOTH_NOT_FOUND: 'copilotProposalErrBoothNotFound',
};

const MAX_ITEMS = 30;
const MAX_QUANTITY = 999;
const MAX_PRICE = 10_000_000;
const formatYen = (minor: number) => `¥${minor.toLocaleString('en-US')}`;
function parseWhole(raw: string, max: number): number | null {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(0, parsed)) : null;
}

/** The Edge Function answers `urgent` / `optional`; stored tasks only accept `must` / `casual`. */
const toDemandPriority = (value: string): DemandPriority =>
  value === 'urgent' ? 'must' : value === 'optional' ? 'casual' : isDemandPriority(value) ? value : 'normal';

function normalizeDraft(current: CopilotProposal, priority: DemandPriority): CopilotProposal {
  return {
    ...current, priority,
    boothCode: current.boothCode?.trim() || null, boothName: current.boothName?.trim() || null,
    customerName: current.customerName?.trim() || null, orderNote: current.orderNote?.trim() || null,
    items: current.items.filter(item => item.itemName.trim())
      .map(item => ({ ...item, itemName: item.itemName.trim(), quantity: Math.max(1, item.quantity) })),
  };
}

/** Reference total of the priced items. A trailing `+` means that some items have no price yet. */
function formatTotal(items: readonly CopilotProposalItem[]): string | null {
  const priced = items.filter(item => item.unitPriceMinor != null);
  if (priced.length === 0) return null;
  const total = priced.reduce((sum, item) => sum + (item.unitPriceMinor ?? 0) * item.quantity, 0);
  return `${formatYen(total)}${priced.length < items.length ? '+' : ''}`;
}

function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <label className="copilot-field" data-wide={wide ? '' : undefined}><span className="copilot-field__label">{label}</span>{children}</label>;
}

function ItemList({ items }: { items: readonly CopilotProposalItem[] }) {
  return (
    <ul className="copilot-proposal__list">{items.map((item, index) => (
      <li key={index}>
        <span className="copilot-proposal__list-name">{item.itemName}</span><span className="ui-num">×{item.quantity}</span>
        {item.unitPriceMinor != null && <span className="ui-num copilot-proposal__list-price">{formatYen(item.unitPriceMinor)}</span>}
      </li>
    ))}</ul>
  );
}

export function CopilotProposalCard({
  readerRef, client, userId, proposal, status, executedResult, events, previewEvent = null, externalJoinedEvent = null,
  indexLabel, defaultExpanded, hasSourceImages, busy = false, error = null, onConfirm, onDismiss, onJoinEvent,
  onOpenDemandImport, onDraftChange, onJoinedPropagate,
}: CopilotProposalCardProps) {
  const { t, locale } = useWorkspaceMessages();
  const cardId = useId();
  const errorRef = useRef<HTMLParagraphElement>(null);
  const pending = status === 'pending';
  const [draft, setDraft] = useState<CopilotProposal>(() => ({ ...proposal, priority: toDemandPriority(proposal.priority) }));
  const [attachCatalog, setAttachCatalog] = useState(true);
  const [issue, setIssue] = useState<{ code: string } | null>(null);
  const [editedError, setEditedError] = useState<string | null>(null);
  const [justJoinedName, setJustJoinedName] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [expanded, setExpanded] = useState(defaultExpanded ?? (status === 'pending'));
  const [opened, setOpened] = useState(expanded);
  const [lastStatus, setLastStatus] = useState(status);
  // Adjusted while rendering, so a card that was just saved folds up without flashing its full list first.
  if (lastStatus !== status) { setLastStatus(status); setExpanded(pending); }
  if (expanded && !opened) setOpened(true);

  const grouped = buildProposalEventGroups(proposal, events, previewEvent);
  const selectedId = draft.eventId ?? draft.previewEventId ?? null;
  const selectedOption = grouped.all.find(item => item.id === selectedId);
  const selectedEventMode = selectedOption?.priorityMode ?? draft.priorityMode;
  const selectablePriorities = selectedEventMode === 'three_tier' ? THREE_TIER_PRIORITIES : FIVE_TIER_PRIORITIES;
  const effectivePriority = priorityForMode(draft.priority, selectedEventMode);
  const guidance = pending ? resolveProposalGuidanceTarget(draft, selectedOption, previewEvent, events, justJoinedName) : null;
  const blockedByAccess = guidance !== null && guidance.kind !== 'joined_ready';
  const sourceUrl = draft.boothInfoUrl && /^https?:\/\//i.test(draft.boothInfoUrl) ? draft.boothInfoUrl : null;
  const booth = useCopilotBoothVerify({
    client, userId, draft, enabled: pending, onMatch: match => setDraft(current => applyBoothMatch(current, match)),
  });

  const issueText = issue ? t(COPILOT_PROPOSAL_ERRORS[issue.code] ?? 'copilotErrGeneric') : null;
  const shownError = pending ? issueText ?? (error === editedError ? null : error) : null;
  const itemSource: readonly CopilotProposalItem[] = !pending && executedResult?.items?.length ? executedResult.items : draft.items;
  const listed = itemSource.filter(item => item.itemName.trim());
  const total = formatTotal(listed);
  const facts = [t('copilotProposalItemCount', { count: listed.length }), total && t('copilotProposalTotal', { amount: total })];
  const circleName = (draft.boothName || draft.circleName)?.trim();
  const summary = status === 'executed' && executedResult
    ? t('copilotProposalDoneSummary', { customer: executedResult.customerName, count: executedResult.itemCount, booth: executedResult.boothCode })
    : [draft.eventName ?? selectedOption?.name, draft.customerName?.trim(), listed.slice(0, 2).map(item => item.itemName).join(' / ')].filter(Boolean).join(' · ');
  const strip = pending && expanded ? null : shownError ?? summary;

  /** Returns the edited draft, or opens the card on its first problem and returns null. */
  function readDraft() {
    const edited = normalizeDraft(draft, effectivePriority);
    const code = validateCopilotProposal(edited);
    setIssue(code ? { code } : null);
    if (!code) return { proposal: edited, attachCatalogImages: hasSourceImages && attachCatalog };
    setExpanded(true);
    return null;
  }
  useImperativeHandle(readerRef, () => readDraft);

  useEffect(() => {
    if (!externalJoinedEvent || !pending) return;
    if (selectedId && selectedId !== externalJoinedEvent.id) return;
    if (selectedOption && selectedOption.joined !== false && selectedOption.canManage !== false) return;
    setDraft(current => ({ ...(selectedId ? current : dropBoothMatch(current)), ...joinedEventPatch(externalJoinedEvent) }));
    setJustJoinedName(externalJoinedEvent.name);
  }, [externalJoinedEvent?.id]);
  useEffect(() => { onDraftChange?.(normalizeDraft(draft, effectivePriority), attachCatalog); }, [draft, effectivePriority, attachCatalog]);
  // A failed save opens its card. Once the next attempt clears the message, the same text counts as new again.
  useEffect(() => { if (error) setExpanded(pending); else setEditedError(null); }, [error]);
  useEffect(() => { if (expanded && shownError) errorRef.current?.scrollIntoView({ block: 'nearest' }); }, [expanded, issue, error]);

  function edit(update: (current: CopilotProposal) => CopilotProposal) { setIssue(null); setEditedError(error); setDraft(update); }
  function editItem(index: number, patch: Partial<CopilotProposalItem>) {
    edit(current => ({ ...current, items: current.items.map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
  }
  const textField = (key: 'boothName' | 'customerName' | 'orderNote', maxLength: number) => ({
    type: 'text', maxLength, autoComplete: 'off', value: draft[key] ?? '',
    onChange: (event: ChangeEvent<HTMLInputElement>) => { const { value } = event.currentTarget; edit(current => ({ ...current, [key]: value })); },
  });
  function changeEvent(eventId: string) {
    const next = grouped.all.find(item => item.id === eventId);
    const isUnjoined = next?.joined === false;
    setJustJoinedName(null);
    edit(current => ({
      ...(selectedId === next?.id ? current : dropBoothMatch(current)),
      eventId: isUnjoined ? null : (next?.id ?? null), previewEventId: isUnjoined ? (next?.id ?? null) : null,
      teamId: next?.teamId ?? null, eventName: next?.name ?? null, canManageEvent: next?.canManage, priorityMode: next?.priorityMode,
      canJoinToWrite: isUnjoined ? Boolean(next?.canJoinDirectly) : false,
      targetEventAccess: !next ? 'unknown' : isUnjoined ? 'unjoined_team_event' : next.canManage === false ? 'readonly_member' : 'writable',
      eventAccessStatus: !next ? undefined : isUnjoined
        ? (next.canJoinDirectly ? 'unjoined_joinable' : 'unjoined_passphrase')
        : next.canManage === false ? 'runner_only' : 'manageable',
      ...(selectedId === next?.id ? {} : { eventDay: null, hallName: null }),
    }));
  }
  function handleJoinedEvent(joinedEvent: CopilotEventOption) {
    setJustJoinedName(joinedEvent.name);
    edit(current => ({ ...current, ...joinedEventPatch(joinedEvent) }));
    onJoinedPropagate?.(joinedEvent);
  }
  function changePrice(index: number, raw: string) {
    const price = parseWhole(raw, MAX_PRICE);
    const cap = draft.items[index]?.maxUnitPriceMinor ?? null;
    editItem(index, { unitPriceMinor: price, maxUnitPriceMinor: cap !== null && price !== null && price > cap ? null : cap });
  }
  async function confirm() {
    const ready = busy || blockedByAccess ? null : readDraft();
    if (!ready) return;
    setConfirming(true);
    try { await onConfirm(ready.proposal, ready.attachCatalogImages); } finally { setConfirming(false); }
  }

  return (
    <section className="copilot-proposal" data-status={status} data-expanded={expanded ? '' : undefined} aria-labelledby={`${cardId}-title`} aria-busy={busy || undefined}>
      {/* Not announced: the header repeats what is being typed in the form below. */}
      <h3 className="copilot-proposal__head" id={`${cardId}-title`} aria-live="off">
        <button type="button" className="copilot-proposal__toggle" aria-expanded={expanded} aria-controls={opened ? `${cardId}-body` : undefined} onClick={() => setExpanded(!expanded)}>
          <span className="copilot-proposal__lead">
            {(indexLabel || pending) && <span className="copilot-proposal__eyebrow ui-num">{indexLabel ?? t('copilotProposalTitle')}</span>}
            <span className="copilot-proposal__booth">
              <CopilotBoothCode
                code={status === 'executed' && executedResult?.boothCode ? executedResult.boothCode : draft.boothCode}
                state={pending
                  ? booth.state
                  : status === 'executed' && executedResult?.boothCode
                    ? (executedResult.boothCode === draft.boothCode && booth.state === 'matched' ? 'matched' : 'unknown')
                    : (booth.state === 'matched' ? 'matched' : 'unknown')}
              />
              {circleName && <span className="copilot-proposal__circle">{circleName}</span>}
            </span>
            <span className="copilot-proposal__facts ui-num">{facts.filter(Boolean).join(' · ')}</span>
          </span>
          {!pending && (
            <span className="copilot-proposal__badge">
              {status === 'executed' && <CircleCheck size={13} aria-hidden="true" />}{t(status === 'executed' ? 'copilotProposalExecutedBadge' : 'copilotProposalDismissedBadge')}
            </span>
          )}
          <ChevronDown className="copilot-proposal__chevron" size={16} aria-hidden="true" />
        </button>
      </h3>
      {strip && <p className="copilot-proposal__strip ui-num" data-tone={shownError ? 'danger' : undefined}>{strip}</p>}
      {opened && !pending && <div id={`${cardId}-body`} className="copilot-proposal__body" hidden={!expanded}><ItemList items={listed} /></div>}
      {opened && pending && (
        <div id={`${cardId}-body`} className="copilot-proposal__body" hidden={!expanded}>
          {guidance && (
            <CopilotJoinGuidance
              target={guidance} busy={busy} hasManageableAlternative={grouped.manageable.length > 0}
              onJoinEvent={onJoinEvent} onJoinedSelect={handleJoinedEvent} onOpenDemandImport={onOpenDemandImport}
              onPickManageableAlternative={grouped.manageable[0] ? () => changeEvent(grouped.manageable[0]!.id) : undefined}
            />
          )}
          <fieldset className="copilot-proposal__fields" disabled={busy}>
            <Field label={t('copilotProposalEventLabel')} wide>
              <select value={selectedId ?? ''} aria-invalid={issue?.code === 'MISSING_EVENT' || undefined} onChange={event => changeEvent(event.currentTarget.value)}>
                {!selectedId && <option value="">{t('copilotProposalErrMissingEvent')}</option>}
                {grouped.manageable.length > 0 && <optgroup label={t('copilotEventGroupManageable')}>{grouped.manageable.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>}
                {grouped.runner.length > 0 && <optgroup label={t('copilotEventGroupRunner')}>{grouped.runner.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>}
                {grouped.unjoined.length > 0 && <optgroup label={t('copilotEventGroupUnjoined')}>{grouped.unjoined.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>}
              </select>
            </Field>
            <Field label={t('copilotProposalDayLabel')}>
              <input type="date" className="ui-num" value={draft.eventDay ?? ''}
                onChange={event => { const eventDay = event.currentTarget.value || null; edit(current => ({ ...dropBoothMatch(current), eventDay })); }} />
            </Field>
            <Field label={t('copilotProposalBoothLabel')}>
              <input type="text" className="ui-num" maxLength={60} autoComplete="off" autoCapitalize="none" spellCheck={false} value={draft.boothCode ?? ''}
                aria-describedby={booth.state === 'unknown' ? undefined : `${cardId}-booth`} aria-invalid={issue?.code === 'MISSING_BOOTH' || undefined}
                onChange={event => { const boothCode = event.currentTarget.value; edit(current => ({ ...dropBoothMatch(current), boothCode })); }} />
            </Field>
            <CopilotBoothVerifyBar id={`${cardId}-booth`} draft={draft} verification={booth} disabled={busy} onPick={candidate => edit(current => applyBoothCandidate(current, candidate))} />
            <Field label={t('copilotProposalCircleLabel')} wide><input {...textField('boothName', 200)} /></Field>
            <Field label={t('copilotProposalCustomerLabel')}>
              <input {...textField('customerName', 120)} aria-invalid={issue?.code === 'MISSING_CUSTOMER' || undefined} />
            </Field>
            <Field label={t('copilotProposalPriorityLabel')}>
              <select value={effectivePriority} onChange={event => { const priority = toDemandPriority(event.currentTarget.value); edit(current => ({ ...current, priority })); }}>
                {selectablePriorities.map(tier => <option key={tier} value={tier}>{STANDARD_PRIORITY_DISPLAY_LABELS[locale][tier]}</option>)}
              </select>
            </Field>
            <Field label={t('copilotProposalNoteLabel')} wide><input {...textField('orderNote', 500)} /></Field>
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
                    onChange={event => editItem(index, { quantity: parseWhole(event.currentTarget.value, MAX_QUANTITY) ?? 0 })}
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
          {shownError && <p ref={errorRef} className="copilot-proposal__error" role="alert">{shownError}</p>}
          <div className="copilot-proposal__actions">
            <Button variant="ghost" className="copilot-action" disabled={busy} onClick={() => void onDismiss()}>{t('copilotProposalDismiss')}</Button>
            <Button variant="primary" className="copilot-action" loading={confirming} disabled={busy || blockedByAccess} onClick={() => void confirm()}>
              {t(confirming ? 'copilotProposalConfirming' : 'copilotProposalConfirm')}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
