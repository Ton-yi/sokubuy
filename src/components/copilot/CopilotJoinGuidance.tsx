import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowRight, CheckCircle2, KeyRound, ShieldAlert, UserPlus } from 'lucide-react';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import type { CopilotProposal } from '../../lib/ai-copilot.ts';
import type { EventRole } from '../../lib/workspace-selection.ts';
import { Button } from '../../ui/index.ts';
import type { CopilotEventOption } from './CopilotProposalCard.tsx';
import './copilot-enhancements.css';

export type CopilotPreviewEventInfo = {
  teamId: string;
  eventId: string;
  name: string;
  teamName?: string;
  teamSlug?: string | null;
  eventSlug?: string | null;
  canJoinDirectly: boolean;
  joinRole?: EventRole;
};

export type CopilotJoinEventRequest =
  | { mode: 'direct'; teamId: string; eventId: string }
  | {
    mode: 'passphrase';
    teamId: string;
    eventId: string;
    teamSlug?: string | null;
    eventSlug?: string | null;
    passphrase: string;
    displayName?: string;
  };

export type CopilotJoinEventOutcome =
  | { ok: true; event: CopilotEventOption }
  | { ok: false; reason: 'invalid' | 'rate_limited' | 'error'; message?: string };

export type CopilotGuidanceTarget =
  | { kind: 'join_direct'; teamId: string; eventId: string; name: string; teamSlug?: string | null; eventSlug?: string | null }
  | { kind: 'join_passphrase'; teamId: string; eventId: string; name: string; teamSlug?: string | null; eventSlug?: string | null }
  | { kind: 'runner_only'; teamId: string; eventId: string; name: string }
  | { kind: 'joined_ready'; name: string };

export type CopilotJoinGuidanceProps = {
  target: CopilotGuidanceTarget;
  busy?: boolean;
  hasManageableAlternative?: boolean;
  onJoinEvent?: (request: CopilotJoinEventRequest) => Promise<CopilotJoinEventOutcome>;
  onJoinedSelect?: (event: CopilotEventOption) => void;
  onOpenDemandImport?: (teamId: string, eventId: string) => void;
  onPickManageableAlternative?: () => void;
};

/** What a draft takes over from the event it was just joined to. */
export const joinedEventPatch = (event: CopilotEventOption): Partial<CopilotProposal> => ({
  eventId: event.id, previewEventId: null, teamId: event.teamId, eventName: event.name,
  canManageEvent: event.canManage, canJoinToWrite: false, priorityMode: event.priorityMode,
  targetEventAccess: event.canManage === false ? 'readonly_member' : 'writable',
  eventAccessStatus: event.canManage === false ? 'runner_only' : 'manageable',
});

export function CopilotJoinGuidance({
  target,
  busy = false,
  hasManageableAlternative = false,
  onJoinEvent,
  onJoinedSelect,
  onOpenDemandImport,
  onPickManageableAlternative,
}: CopilotJoinGuidanceProps) {
  const { t } = useWorkspaceMessages();
  const [passphraseOpen, setPassphraseOpen] = useState(target.kind === 'join_passphrase');
  const [passphrase, setPassphrase] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const passInputRef = useRef<HTMLInputElement>(null);
  const focusPassphraseRef = useRef(false);

  useEffect(() => {
    focusPassphraseRef.current = false;
    setPassphraseOpen(target.kind === 'join_passphrase');
    setPassphrase('');
    setJoinError(null);
  }, [target.kind, target.kind !== 'joined_ready' ? target.eventId : target.name]);

  // Only a field the user asked for takes focus: a card that arrives with it open must not pull focus from the composer.
  useEffect(() => {
    if (!passphraseOpen || !focusPassphraseRef.current) return;
    focusPassphraseRef.current = false;
    passInputRef.current?.focus({ preventScroll: true });
  }, [passphraseOpen]);

  if (target.kind === 'joined_ready') {
    return (
      <div className="copilot-guide" data-tone="ok" role="status">
        <div className="copilot-guide__row">
          <CheckCircle2 size={15} className="copilot-guide__icon" aria-hidden="true" />
          <p className="copilot-guide__title">{t('copilotGuideJoinSuccess', { name: target.name })}</p>
        </div>
      </div>
    );
  }

  if (target.kind === 'runner_only') {
    return (
      <div className="copilot-guide" data-tone="warn" role="status">
        <div className="copilot-guide__row">
          <ShieldAlert size={15} className="copilot-guide__icon" aria-hidden="true" />
          <div className="copilot-guide__copy">
            <p className="copilot-guide__title">{t('copilotGuideRunnerTitle')}</p>
            <p className="copilot-guide__body">{t('copilotGuideRunnerBody', { name: target.name })}</p>
          </div>
        </div>
        <div className="copilot-guide__actions">
          {onOpenDemandImport && (
            <Button
              variant="secondary"
              size="sm"
              scene="crisp"
              disabled={busy}
              onClick={() => onOpenDemandImport(target.teamId, target.eventId)}
            >
              {t('copilotGuideRunnerGoImport')}
              <ArrowRight size={13} aria-hidden="true" />
            </Button>
          )}
          {hasManageableAlternative && onPickManageableAlternative && (
            <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onPickManageableAlternative}>
              {t('copilotGuideSwitchManageable')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  function openPassphrase() {
    focusPassphraseRef.current = true;
    setPassphraseOpen(true);
  }

  async function handleDirectJoin() {
    if (!onJoinEvent || joining || busy || (target.kind !== 'join_direct' && target.kind !== 'join_passphrase')) return;
    setJoining(true);
    setJoinError(null);
    try {
      const outcome = await onJoinEvent({ mode: 'direct', teamId: target.teamId, eventId: target.eventId });
      if (outcome.ok) {
        onJoinedSelect?.(outcome.event);
      } else {
        setJoinError(outcome.message || t('copilotGuideJoinErrGeneric'));
        if (outcome.reason === 'invalid') openPassphrase();
      }
    } catch {
      setJoinError(t('copilotGuideJoinErrGeneric'));
    } finally {
      setJoining(false);
    }
  }

  async function handlePassphraseJoin() {
    if (!onJoinEvent || joining || busy || (target.kind !== 'join_direct' && target.kind !== 'join_passphrase')) return;
    const cleanPass = passphrase.trim();
    if (!cleanPass) {
      setJoinError(t('copilotGuideJoinErrInvalid'));
      passInputRef.current?.focus();
      return;
    }
    setJoining(true);
    setJoinError(null);
    try {
      const outcome = await onJoinEvent({
        mode: 'passphrase',
        teamId: target.teamId,
        eventId: target.eventId,
        teamSlug: target.teamSlug,
        eventSlug: target.eventSlug,
        passphrase: cleanPass,
        displayName: displayName.trim() || undefined,
      });
      if (outcome.ok) {
        setPassphrase('');
        onJoinedSelect?.(outcome.event);
      } else if (outcome.reason === 'rate_limited') {
        setJoinError(outcome.message || t('copilotGuideJoinErrRateLimited'));
      } else if (outcome.reason === 'invalid') {
        setJoinError(outcome.message || t('copilotGuideJoinErrInvalid'));
      } else {
        setJoinError(outcome.message || t('copilotGuideJoinErrGeneric'));
      }
    } catch {
      setJoinError(t('copilotGuideJoinErrGeneric'));
    } finally {
      setJoining(false);
    }
  }

  function submitOnEnter(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void handlePassphraseJoin();
  }

  const isDirect = target.kind === 'join_direct';
  return (
    <div className="copilot-guide" data-tone="info" role="region" aria-label={target.name}>
      <div className="copilot-guide__row">
        {isDirect
          ? <UserPlus size={15} className="copilot-guide__icon" aria-hidden="true" />
          : <KeyRound size={15} className="copilot-guide__icon" aria-hidden="true" />}
        <div className="copilot-guide__copy">
          <p className="copilot-guide__title">
            {t(isDirect ? 'copilotGuideJoinDirectTitle' : 'copilotGuideJoinPassphraseTitle', { name: target.name })}
          </p>
          <p className="copilot-guide__body">
            {t(isDirect ? 'copilotGuideJoinDirectBody' : 'copilotGuideJoinPassphraseBody')}
          </p>
        </div>
      </div>

      {onJoinEvent && (
        <>
          <div className="copilot-guide__actions">
            {isDirect && (
              <Button variant="primary" size="sm" scene="crisp" loading={joining} disabled={busy || joining} onClick={() => void handleDirectJoin()}>
                {joining ? t('copilotGuideJoiningBtn') : t('copilotGuideJoinDirectBtn', { name: target.name })}
              </Button>
            )}
            {!passphraseOpen && (
              <Button variant={isDirect ? 'ghost' : 'primary'} size="sm" scene="crisp" disabled={busy || joining} onClick={openPassphrase}>
                <KeyRound size={13} aria-hidden="true" />
                {t('copilotGuidePassphraseOpenBtn', { name: target.name })}
              </Button>
            )}
          </div>

          {passphraseOpen && (
            <div className="copilot-guide__passphrase">
              <input
                ref={passInputRef}
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={64}
                disabled={busy || joining}
                value={passphrase}
                placeholder={t('copilotGuidePassphrasePh')}
                aria-label={t('copilotGuidePassphrasePh')}
                onChange={event => { setPassphrase(event.currentTarget.value); setJoinError(null); }}
                onKeyDown={submitOnEnter}
              />
              <input
                type="text"
                autoComplete="off"
                maxLength={40}
                disabled={busy || joining}
                value={displayName}
                placeholder={t('copilotGuideDisplayNamePh')}
                aria-label={t('copilotGuideDisplayNamePh')}
                onChange={event => setDisplayName(event.currentTarget.value)}
                onKeyDown={submitOnEnter}
              />
              <div className="copilot-guide__actions">
                <Button variant="primary" size="sm" scene="crisp" loading={joining} disabled={busy || joining || !passphrase.trim()} onClick={() => void handlePassphraseJoin()}>
                  {joining ? t('copilotGuideJoiningBtn') : t('copilotGuidePassphraseSubmitBtn')}
                </Button>
                {isDirect && (
                  <Button variant="ghost" size="sm" scene="crisp" disabled={joining} onClick={() => { setPassphraseOpen(false); setJoinError(null); }}>
                    {t('commonCancel')}
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {joinError && <p className="copilot-guide__error" role="alert">{joinError}</p>}
    </div>
  );
}
