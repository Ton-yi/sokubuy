import { useEffect, useState } from 'react';
import { useLoginMessages, type LoginMessageKey } from '../../i18n/login.ts';
import { cloudConfig } from '../../lib/supabase.ts';
import { parseInvitationToken, readPendingInviteToken, savePendingInviteToken } from '../../lib/member-operations.ts';

type InviteNoticeKey = Extract<LoginMessageKey, 'inviteNoticeInvalidLink' | 'inviteNoticeSaveFailed' | 'inviteNoticeRestoreFailed'>;

/** Captures `#join=` invitation links and restores an invitation saved earlier in this tab. */
export function usePendingInvitation() {
  const { t } = useLoginMessages();
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [noticeKey, setNoticeKey] = useState<InviteNoticeKey | null>(null);
  const [customNotice, setCustomNotice] = useState('');

  useEffect(() => {
    if (cloudConfig.status !== 'configured') return;
    const projectRef = cloudConfig.projectRef;
    function captureInvitation() {
      const hash = window.location.hash;
      const token = hash.startsWith('#join=') ? parseInvitationToken(hash) : null;
      if (hash.startsWith('#join=') && !token) {
        setCustomNotice('');
        setNoticeKey('inviteNoticeInvalidLink');
        return;
      }
      if (token) setInviteToken(token);
      try {
        if (token) {
          savePendingInviteToken(window.sessionStorage, projectRef, token);
          // Keep invitation credentials out of navigation history after saving locally.
          window.history.replaceState(null, '', window.location.pathname + window.location.search + '#environment');
        } else setInviteToken(readPendingInviteToken(window.sessionStorage, projectRef));
        setNoticeKey(null);
        setCustomNotice('');
      } catch {
        setCustomNotice('');
        setNoticeKey(token ? 'inviteNoticeSaveFailed' : 'inviteNoticeRestoreFailed');
      }
    }
    captureInvitation();
    window.addEventListener('hashchange', captureInvitation);
    return () => window.removeEventListener('hashchange', captureInvitation);
  }, []);

  const inviteNotice = customNotice || (noticeKey ? t(noticeKey) : '');
  const setInviteNotice = (next: string) => {
    setNoticeKey(null);
    setCustomNotice(next);
  };

  return { inviteToken, setInviteToken, inviteNotice, setInviteNotice };
}
