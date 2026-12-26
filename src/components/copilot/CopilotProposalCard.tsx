import { useEffect, useId, useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import { CircleCheck, Link2, MapPin, Plus, X } from 'lucide-react';
import {
  FIVE_TIER_PRIORITIES, STANDARD_PRIORITY_DISPLAY_LABELS, THREE_TIER_PRIORITIES,
  isDemandPriority, type DemandPriority, type EventPriorityMode,
} from '../../domain/priority.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../../i18n/workspace.ts';
import { priorityForMode } from '../../lib/copilot-replies.ts';
import { validateCopilotProposal } from '../../lib/ai-copilot-exec.ts';
import type {
  CopilotExecutedResult, CopilotProposal, CopilotProposalItem, CopilotProposalStatus,
} from '../../lib/ai-copilot.ts';
import { Button } from '../../ui/index.ts';
import {
  CopilotJoinGuidance, type CopilotJoinEventOutcome, type CopilotJoinEventRequest, type CopilotPreviewEventInfo,
} from './CopilotJoinGuidance.tsx';
import { buildProposalEventGroups, resolveProposalGuidanceTarget } from './copilot-proposal-helpers.ts';

export type CopilotEventOption = {
  id: string; teamId: string; name: string; canManage?: boolean; priorityMode?: EventPriorityMode;
  joined?: boolean; canJoinDirectly?: boolean; teamSlug?: string | null; eventSlug?: string | null;
};
export type DraftReader = () => { proposal: CopilotProposal; attachCatalogImages: boolean } | null;
export type CopilotProposalCardProps = {
  readerRef?: Ref<DraftReader>;
  proposal: CopilotProposal; status: CopilotProposalStatus; executedResult: CopilotExecutedResult | null;
  events: readonly CopilotEventOption[]; previewEvent?: CopilotPreviewEventInfo | null;
  externalJoinedEvent?: CopilotEventOption | null; indexLabel?: string;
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
  NO_PERMISSION: 'copilotProposalErrNoPermission',
  PROPOSAL_CONFLICT: 'copilotProposalConflict',
  IMAGE_UNAVAILABLE: 'copilotImageUnavailable',
  BATCH_JOIN_REQUIRED: 'copilotBatchJoinRequired',
  MISSING_EVENT: 'copilotProposalErrMissingEvent', MISSING_BOOTH: 'copilotProposalErrMissingBooth',
  MISSING_CUSTOMER: 'copilotProposalErrMissingCustomer', MISSING_ITEMS: 'copilotProposalErrMissingItems',
  BOOTH_NOT_FOUND: 'copilotProposalErrBoothNotFound',
};

const MAX_ITEMS = 30;
const MAX_QUANTITY = 999;
const MAX_PRICE = 10_000_000;
const formatYen = (minor: number) => `¥${minor.toLocaleString('en-US')}`;

/** The Edge Function answers `urgent` / `optional`; stored tasks only accept `must` / `casual`. */
const toDemandPriority = (value: string): DemandPriority =>
  value === 'urgent' ? 'must' : value === 'optional' ? 'casual' : isDemandPriority(value) ? value : 'normal';

function dropBoothMatch(proposal: CopilotProposal): CopilotProposal {
  const copiedName = proposal.boothMatch?.existingBoothName;
  return { ...proposal, boothMatch: null, boothName: copiedName && proposal.boothName === copiedName ? null : proposal.boothName };
}

function normalizeDraft(current: CopilotProposal, priority: DemandPriority): CopilotProposal {
  return {
    ...current, priority,
    boothCode: current.boothCode?.trim() || null, boothName: current.boothName?.trim() || null,
    customerName: current.customerName?.trim() || null, orderNote: current.orderNote?.trim() || null,
    items: current.items.filter(item => item.itemName.trim())
      .map(item => ({ ...item, itemName: item.itemName.trim(), quantity: Math.max(1, item.quantity) })),
  };
}

function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <label className="copilot-field" data-wide={wide ? '' : undefined}><span className="copilot-field__label">{label}</span>{children}</label>;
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
  readerRef, proposal, status, executedResult, events, previewEvent = null, externalJoinedEvent = null, indexLabel,
  hasSourceImages, busy = false, error = null, onConfirm, onDismiss, onJoinEvent, onOpenDemandImport,
  onDraftChange, onJoinedPropagate,
}: CopilotProposalCardProps) {
  const { t, locale } = useWorkspaceMessages();
  const titleId = useId();
  const [draft, setDraft] = useState<CopilotProposal>(() => ({ ...proposal, priority: toDemandPriority(proposal.priority) }));
  const [attachCatalog, setAttachCatalog] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);
  const [justJoinedName, setJustJoinedName] = useState<string | null>(null);

  const grouped = buildProposalEventGroups(proposal, events, previewEvent);
  const selectedId = draft.eventId ?? draft.previewEventId ?? null;
  const selectedOption = grouped.all.find(item => item.id === selectedId);
  const selectedEventMode = selectedOption?.priorityMode ?? draft.priorityMode;
  const selectablePriorities = selectedEventMode === 'three_tier' ? THREE_TIER_PRIORITIES : FIVE_TIER_PRIORITIES;
  const effectivePriority = priorityForMode(draft.priority, selectedEventMode);
  const heading = indexLabel ? `${indexLabel} · ${t('copilotProposalTitle')}` : t('copilotProposalTitle');

  useImperativeHandle(readerRef, () => () => {
    const edited = normalizeDraft(draft, effectivePriority);
    const code = validateCopilotProposal(edited);
    setLocalError(code ? t(COPILOT_PROPOSAL_ERRORS[code] ?? 'copilotErrGeneric') : null);
    return code ? null : { proposal: edited, attachCatalogImages: hasSourceImages && attachCatalog };
  });

  useEffect(() => {
    if (!externalJoinedEvent || status !== 'pending') return;
    if (selectedId && selectedId !== externalJoinedEvent.id) return;
    const currentOpt = grouped.all.find(item => item.id === selectedId);
    if (currentOpt && currentOpt.joined !== false && currentOpt.canManage !== false) return;
    setDraft(current => ({
      ...(selectedId ? current : dropBoothMatch(current)),
      eventId: externalJoinedEvent.id, previewEventId: null, teamId: externalJoinedEvent.teamId, eventName: externalJoinedEvent.name,
      canManageEvent: externalJoinedEvent.canManage, canJoinToWrite: false, priorityMode: externalJoinedEvent.priorityMode,
      targetEventAccess: externalJoinedEvent.canManage === false ? 'readonly_member' : 'writable',
      eventAccessStatus: externalJoinedEvent.canManage === false ? 'runner_only' : 'manageable',
    }));
    setJustJoinedName(externalJoinedEvent.name);
  }, [externalJoinedEvent?.id]);

  useEffect(() => {
    onDraftChange?.(normalizeDraft(draft, effectivePriority), attachCatalog);
  }, [draft, effectivePriority, attachCatalog]);

  if (status !== 'pending') {
    const executed = status === 'executed';
    const summary = executed && executedResult
      ? t('copilotProposalDoneSummary', { customer: executedResult.customerName, count: executedResult.itemCount, booth: executedResult.boothCode })
      : [proposal.eventName, proposal.boothCode, proposal.customerName].filter(Boolean).join(' · ');
    return (
      <section className="copilot-proposal" data-status={status} aria-labelledby={titleId}>
        <header className="copilot-proposal__head">
          <h3 id={titleId}>{heading}</h3>
          <span className="copilot-proposal__badge">
            {executed && <CircleCheck size={13} aria-hidden="true" />}
            {t(executed ? 'copilotProposalExecutedBadge' : 'copilotProposalDismissedBadge')}
          </span>
        </header>
        {summary && <p className="copilot-proposal__summary ui-num">{summary}</p>}
        <ItemList items={executed && executedResult?.items?.length ? executedResult.items : proposal.items} />
      </section>
    );
  }

  const guidance = resolveProposalGuidanceTarget(draft, selectedOption, previewEvent, events, justJoinedName);
  const blockedByAccess = guidance?.kind === 'join_direct' || guidance?.kind === 'join_passphrase' || guidance?.kind === 'runner_only';
  const match = draft.boothMatch?.matched ? draft.boothMatch : null;
  const sourceUrl = draft.boothInfoUrl && /^https?:\/\//i.test(draft.boothInfoUrl) ? draft.boothInfoUrl : null;
  const shownError = localError ?? error;

  function edit(update: (current: CopilotProposal) => CopilotProposal) { setLocalError(null); setDraft(update); }
  function editItem(index: number, patch: Partial<CopilotProposalItem>) {
    edit(current => ({ ...current, items: current.items.map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
  }
  function changeEvent(eventId: string) {
    const next = grouped.all.find(item => item.id === eventId);
    const isUnjoined = next?.joined === false;
    setJustJoinedName(null);
    edit(current => ({
      ...(selectedId === next?.id ? current : dropBoothMatch(current)),
      eventId: isUnjoined ? null : (next?.id ?? null),
      previewEventId: isUnjoined ? (next?.id ?? null) : null,
      teamId: next?.teamId ?? null, eventName: next?.name ?? null, canManageEvent: next?.canManage,
      priorityMode: next?.priorityMode,
      canJoinToWrite: isUnjoined ? Boolean(next?.canJoinDirectly) : false,
      targetEventAccess: !next ? 'unknown' : isUnjoined ? 'unjoined_team_event' : next.canManage === false ? 'readonly_member' : 'writable',
      eventAccessStatus: !next ? undefined : isUnjoined
        ? (next.canJoinDirectly ? 'unjoined_joinable' : 'unjoined_passphrase')
        : next.canManage === false ? 'runner_only' : 'manageable',
      ...(selectedId === next?.id ? {} : { eventDay: null, hallName: null }),
    }));
  }
  function handleJoinedEvent(joinedEvent: CopilotEventOption) {
    setLocalError(null); setJustJoinedName(joinedEvent.name);
    setDraft(current => ({
      ...current, eventId: joinedEvent.id, previewEventId: null, teamId: joinedEvent.teamId, eventName: joinedEvent.name,
      canManageEvent: joinedEvent.canManage, canJoinToWrite: false, priorityMode: joinedEvent.priorityMode,
      targetEventAccess: joinedEvent.canManage === false ? 'readonly_member' : 'writable',
      eventAccessStatus: joinedEvent.canManage === false ? 'runner_only' : 'manageable',
    }));
    onJoinedPropagate?.(joinedEvent);
  }
  function changePrice(index: number, raw: string) {
    const parsed = Number.parseInt(raw, 10);
    const price = Number.isFinite(parsed) ? Math.min(MAX_PRICE, Math.max(0, parsed)) : null;
    const cap = draft.items[index]?.maxUnitPriceMinor ?? null;
    editItem(index, { unitPriceMinor: price, maxUnitPriceMinor: cap !== null && price !== null && price > cap ? null : cap });
  }
  function changeQuantity(index: number, raw: string) {
    const parsed = Number.parseInt(raw, 10);
    editItem(index, { quantity: Number.isFinite(parsed) ? Math.min(MAX_QUANTITY, Math.max(0, parsed)) : 0 });
  }
  function confirm() {
    if (busy || blockedByAccess) return;
    const edited = normalizeDraft(draft, effectivePriority);
    const code = validateCopilotProposal(edited);
    setLocalError(code ? t(COPILOT_PROPOSAL_ERRORS[code] ?? 'copilotErrGeneric') : null);
    if (!code) void onConfirm(edited, hasSourceImages && attachCatalog);
  }

  return (
    <section className="copilot-proposal" data-status="pending" aria-labelledby={titleId} aria-busy={busy || undefined}>
      <header className="copilot-proposal__head"><h3 id={titleId}>{heading}</h3></header>
      {guidance && (
        <CopilotJoinGuidance
          target={guidance} busy={busy} hasManageableAlternative={grouped.manageable.length > 0}
          onJoinEvent={onJoinEvent} onJoinedSelect={handleJoinedEvent} onOpenDemandImport={onOpenDemandImport}
          onPickManageableAlternative={grouped.manageable[0] ? () => changeEvent(grouped.manageable[0]!.id) : undefined}
        />
      )}
      {match && (
        <p className="copilot-proposal__match ui-num">
          <MapPin size={13} aria-hidden="true" />
          {[match.hallName, match.boothCode, match.existingBoothName].filter(Boolean).join(' · ')}
        </p>
      )}
      <fieldset className="copilot-proposal__fields" disabled={busy}>
        <Field label={t('copilotProposalEventLabel')} wide>
          <select value={selectedId ?? ''} onChange={event => changeEvent(event.currentTarget.value)}>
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
        <Field label={t('copilotProposalPriorityLabel')}>
          <select value={effectivePriority} onChange={event => { const priority = toDemandPriority(event.currentTarget.value); edit(current => ({ ...current, priority })); }}>
            {selectablePriorities.map(tier => <option key={tier} value={tier}>{STANDARD_PRIORITY_DISPLAY_LABELS[locale][tier]}</option>)}
          </select>
        </Field>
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
      {shownError && <p className="copilot-proposal__error" role="alert">{shownError}</p>}
      <footer className="copilot-proposal__actions">
        <Button variant="ghost" className="copilot-action" disabled={busy} onClick={() => void onDismiss()}>{t('copilotProposalDismiss')}</Button>
        <Button variant="primary" className="copilot-action" loading={busy} disabled={busy || blockedByAccess} onClick={confirm}>
          {t(busy ? 'copilotProposalConfirming' : 'copilotProposalConfirm')}
        </Button>
      </footer>
    </section>
  );
}
