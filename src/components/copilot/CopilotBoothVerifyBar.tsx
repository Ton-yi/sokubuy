import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Check, TriangleAlert } from 'lucide-react';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../../i18n/workspace.ts';
import { lookupCopilotBoothRealtime } from '../../lib/ai-copilot-exec.ts';
import type {
  CopilotBoothCandidate, CopilotBoothCandidateReason, CopilotBoothMatch, CopilotProposal,
} from '../../lib/ai-copilot.ts';
import './copilot-enhancements.css';

const LOOKUP_DELAY_MS = 280;
const MAX_CANDIDATES = 3;

export type CopilotBoothVerifyState = 'matched' | 'candidates' | 'checking' | 'unmatched' | 'unknown';
export type CopilotBoothVerification = {
  state: CopilotBoothVerifyState;
  /** At most three, and only filled in the `candidates` state. */
  candidates: readonly CopilotBoothCandidate[];
};

const REASON_LABELS: Readonly<Record<CopilotBoothCandidateReason, WorkspaceMessageKey>> = {
  exact: 'copilotBoothReasonExact',
  tolerant: 'copilotBoothReasonTolerant',
  hall_stripped: 'copilotBoothReasonHallStripped',
  homoglyph: 'copilotBoothReasonHomoglyph',
  circle_lookup: 'copilotBoothReasonCircleLookup',
  nearby: 'copilotBoothReasonNearby',
};

const CODE_CUES: Readonly<Partial<Record<CopilotBoothVerifyState, { tone: 'ok' | 'warn' | 'busy'; label: WorkspaceMessageKey }>>> = {
  matched: { tone: 'ok', label: 'copilotBoothDotMatched' },
  candidates: { tone: 'warn', label: 'copilotBoothDotUnmatched' },
  unmatched: { tone: 'warn', label: 'copilotBoothDotUnmatched' },
  checking: { tone: 'busy', label: 'copilotBoothChecking' },
};

const joinParts = (...parts: ReadonlyArray<string | null | undefined>) => parts.filter(Boolean).join(' · ');
/** `2026-12-30` → `12/30`. */
const shortDay = (day: string) => day.slice(5).replace('-', '/');

/** Clears everything that was only true for the previous event, day or code, including stale hall and copied circle name. */
export function dropBoothMatch(proposal: CopilotProposal): CopilotProposal {
  const copiedName = proposal.boothMatch?.existingBoothName;
  return {
    ...proposal,
    hallName: null,
    boothMatch: null,
    boothCandidates: [],
    boothName: copiedName && proposal.boothName === copiedName ? null : proposal.boothName,
    ...(copiedName && proposal.circleName === copiedName ? { circleName: null } : {}),
  };
}

function fillBoothName(current: CopilotProposal, existingBoothName: string | null, adoptCanonical = false): string | null {
  const trimmed = current.boothName?.trim() ?? '';
  if (!trimmed) return existingBoothName ?? current.boothName;
  if (adoptCanonical && existingBoothName) return existingBoothName;
  return current.boothName;
}

/** A live match fills the gaps around the typed booth code. The code itself stays as the user wrote it. */
export function applyBoothMatch(current: CopilotProposal, match: CopilotBoothMatch): CopilotProposal {
  return {
    ...current,
    eventDay: current.eventDay ?? match.eventDay,
    hallName: match.hallName ?? current.hallName,
    boothName: fillBoothName(current, match.existingBoothName),
    boothMatch: match,
    boothCandidates: [],
  };
}

/** Picking a candidate replaces the typed code and counts as a verified match straight away. */
export function applyBoothCandidate(current: CopilotProposal, cand: CopilotBoothCandidate): CopilotProposal {
  const currentName = current.boothName?.trim().toLowerCase() ?? '';
  const adoptCanonical = Boolean(
    cand.existingBoothName
    && (cand.reason === 'circle_lookup'
      || (currentName.length > 0 && cand.existingBoothName.toLowerCase().includes(currentName))),
  );
  return {
    ...current,
    boothCode: cand.boothCode,
    eventDay: cand.eventDay ?? current.eventDay,
    hallName: cand.hallName ?? current.hallName,
    boothName: fillBoothName(current, cand.existingBoothName, adoptCanonical),
    boothMatch: {
      matched: true,
      boothId: cand.boothId,
      joinedBoothId: cand.joinedBoothId,
      hallId: cand.hallId,
      hallName: cand.hallName,
      eventDay: cand.eventDay,
      boothCode: cand.boothCode,
      existingBoothName: cand.existingBoothName,
    },
    boothCandidates: [],
  };
}

/** Earlier groups win, so chips that are already on screen keep their place when live results arrive. */
export function mergeBoothCandidates(
  ...groups: ReadonlyArray<readonly CopilotBoothCandidate[] | null | undefined>
): CopilotBoothCandidate[] {
  const byId = new Map<string, CopilotBoothCandidate>();
  for (const candidate of groups.flatMap(group => group ?? [])) {
    if (!byId.has(candidate.boothId)) byId.set(candidate.boothId, candidate);
  }
  return [...byId.values()].slice(0, MAX_CANDIDATES);
}

type LookupResult = { key: string; failed: boolean; candidates: readonly CopilotBoothCandidate[] };

/**
 * Checks the draft's booth against the event maps while the card can still be edited. A match goes to `onMatch`.
 * Without `client` and `userId` it only reports what the proposal already carries.
 */
export function useCopilotBoothVerify({ client, userId, draft, enabled, onMatch }: {
  client?: SupabaseClient;
  userId?: string;
  draft: CopilotProposal;
  enabled: boolean;
  onMatch: (match: CopilotBoothMatch) => void;
}): CopilotBoothVerification {
  const [result, setResult] = useState<LookupResult | null>(null);
  const onMatchRef = useRef(onMatch);
  onMatchRef.current = onMatch;
  const { teamId, eventId, eventDay, hallName } = draft;
  const boothCode = draft.boothCode?.trim() ?? '';
  const boothName = draft.boothName?.trim() ?? '';
  const matched = Boolean(draft.boothMatch?.matched);
  const key = enabled && !matched && client && userId && teamId && eventId && (boothCode || boothName)
    ? JSON.stringify([teamId, eventId, eventDay ?? null, hallName ?? null, boothCode, boothName])
    : null;

  useEffect(() => {
    if (!key || !client || !userId || !teamId || !eventId) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      lookupCopilotBoothRealtime(client, userId, { teamId, eventId, eventDay, hallName, boothCode, boothName: boothName || null }, signal)
        .then(({ match, candidates, unavailable }) => {
          if (signal.aborted) return;
          setResult({ key, failed: Boolean(unavailable), candidates });
          if (match?.matched) onMatchRef.current(match);
        })
        // Advisory only: saving resolves the booth again, so a failed check stays quiet.
        .catch(() => { if (!signal.aborted) setResult({ key, failed: true, candidates: [] }); });
    }, LOOKUP_DELAY_MS);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [key, client, userId]);

  if (matched) return { state: 'matched', candidates: [] };
  const settled = key !== null && result?.key === key ? result : null;
  const candidates = mergeBoothCandidates(draft.boothCandidates, settled?.candidates);
  if (candidates.length > 0) return { state: 'candidates', candidates };
  if (key !== null && !settled) return { state: 'checking', candidates };
  const unmatched = Boolean(boothCode) && ((settled !== null && !settled.failed) || draft.boothMatch?.matched === false);
  return { state: unmatched ? 'unmatched' : 'unknown', candidates };
}

/** Booth code for the card header, with a dot that tells whether the event maps know it. */
export function CopilotBoothCode({ code, state }: { code: string | null; state: CopilotBoothVerifyState }) {
  const { t } = useWorkspaceMessages();
  const cue = CODE_CUES[state];
  const shownCode = code?.trim();
  return (
    <span className="copilot-booth-code" data-empty={shownCode ? undefined : ''}>
      {cue && (
        <span className="copilot-booth-code__dot" data-tone={cue.tone} role="img" aria-label={t(cue.label)}>
          {cue.tone === 'ok' && <Check size={10} strokeWidth={3.4} aria-hidden="true" />}
        </span>
      )}
      <span className="copilot-booth-code__text ui-num">{shownCode || t('copilotProposalNoBooth')}</span>
    </span>
  );
}

export type CopilotBoothVerifyBarProps = {
  id?: string;
  draft: CopilotProposal;
  verification: CopilotBoothVerification;
  disabled?: boolean;
  onPick: (candidate: CopilotBoothCandidate) => void;
};

/** Sits directly under the booth field: verified badge, checking cue, candidate chips or a calm warning. */
export function CopilotBoothVerifyBar({ id, draft, verification, disabled = false, onPick }: CopilotBoothVerifyBarProps) {
  const { t } = useWorkspaceMessages();
  const displayCode = useBoothCodeDisplay();
  const hintId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const pickedRef = useRef(false);
  const { state, candidates } = verification;

  // The chosen chip disappears with its list, so keyboard focus moves on to the badge that replaces it.
  useEffect(() => {
    if (state !== 'matched' || !pickedRef.current) return;
    pickedRef.current = false;
    rootRef.current?.focus({ preventScroll: true });
  }, [state]);

  if (state === 'unknown') return null;
  const match = draft.boothMatch;
  return (
    <div ref={rootRef} id={id} className="copilot-verify" data-state={state} tabIndex={-1}>
      {state === 'matched' && (
        <span className="copilot-verify__badge ui-num">
          {t('copilotBoothMatched', { booth: joinParts(match?.hallName, displayCode(match?.boothCode ?? draft.boothCode), match?.existingBoothName) })}
        </span>
      )}
      {state === 'checking' && (
        <><span className="copilot-verify__pulse" aria-hidden="true" /><span>{t('copilotBoothChecking')}</span></>
      )}
      {state === 'unmatched' && (
        <><TriangleAlert size={13} aria-hidden="true" /><span>{t('copilotBoothUnmatched')}</span></>
      )}
      {state === 'candidates' && (
        <>
          <span className="copilot-verify__hint" id={hintId}>{t('copilotBoothCandidatesHint')}</span>
          <div className="copilot-verify__chips" role="group" aria-labelledby={hintId}>
            {candidates.map(candidate => {
              const reason = candidate.reason ? REASON_LABELS[candidate.reason] : undefined;
              const otherDay = candidate.eventDay && candidate.eventDay !== draft.eventDay ? candidate.eventDay : null;
              return (
                <button
                  key={candidate.boothId}
                  type="button"
                  className="copilot-booth-chip"
                  disabled={disabled}
                  onClick={() => { pickedRef.current = true; onPick(candidate); }}
                >
                  <span className="copilot-booth-chip__code ui-num">{joinParts(candidate.hallName, displayCode(candidate.boothCode))}</span>
                  {candidate.existingBoothName && <span className="copilot-booth-chip__name">{candidate.existingBoothName}</span>}
                  {otherDay && <span className="copilot-booth-chip__cue ui-num">{shortDay(otherDay)}</span>}
                  {reason && <span className="copilot-booth-chip__cue">{t(reason)}</span>}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
