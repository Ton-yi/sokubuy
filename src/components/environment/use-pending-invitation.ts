import { useEffect, useState } from 'react';
import { cloudConfig } from '../../lib/supabase.ts';
import { parseInvitationToken, readPendingInviteToken, savePendingInviteToken } from '../../lib/member-operations.ts';

/** Captures `#join=` invitation links and restores an invitation saved earlier in this tab. */
export function usePendingInvitation() {
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState('');

  useEffect(() => {
    if (cloudConfig.status !== 'configured') return;
    const projectRef = cloudConfig.projectRef;
    function captureInvitation() {
      const hash = window.location.hash;
      const token = hash.startsWith('#join=') ? parseInvitationToken(hash) : null;
      if (hash.startsWith('#join=') && !token) {
        setInviteNotice('邀请链接格式不正确，请让对方重新复制完整链接。');
        return;
      }
      if (token) setInviteToken(token);
      try {
        if (token) {
          savePendingInviteToken(window.sessionStorage, projectRef, token);
          // Keep invitation credentials out of navigation history after saving locally.
          window.history.replaceState(null, '', window.location.pathname + window.location.search + '#environment');
        } else setInviteToken(readPendingInviteToken(window.sessionStorage, projectRef));
        setInviteNotice('');
      } catch {
        setInviteNotice(token ? '暂时无法保留邀请进度。请保留原链接，登录后再打开。' : '上次邀请暂时无法恢复，请重新打开原邀请链接。');
      }
    }
    captureInvitation();
    window.addEventListener('hashchange', captureInvitation);
    return () => window.removeEventListener('hashchange', captureInvitation);
  }, []);

  return { inviteToken, setInviteToken, inviteNotice, setInviteNotice };
}
