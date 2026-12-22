import { useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { RefreshCw, UserRound } from 'lucide-react';
import {
  downloadAccountMediaBlob,
  loadMemberProfileCard,
  signAccountMediaPaths,
  type MemberProfileCard,
} from '../lib/account-profile.ts';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../ui/index.ts';
import { getLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages } from '../i18n/workspace.ts';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';
import './member-profile-card.css';

export type MemberProfileCardTarget = {
  userId: string;
  displayName?: string;
  roleLabel?: string;
  avatarUrl?: string;
  teamId?: string;
  eventId?: string;
};

export type MemberProfileCardDialogProps = {
  client: SupabaseClient;
  viewerUserId: string;
  target: MemberProfileCardTarget | null;
  onClose: () => void;
  scene?: 'crisp' | 'expressive';
};

export default function MemberProfileCardDialog({
  client,
  viewerUserId,
  target,
  onClose,
  scene = 'crisp',
}: MemberProfileCardDialogProps) {
  const { t } = useWorkspaceMessages();
  const [card, setCard] = useState<MemberProfileCard | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retryTick, setRetryTick] = useState(0);
  const [loadedAvatarUrl, setLoadedAvatarUrl] = useState<string | undefined>(undefined);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | undefined>(undefined);
  const [bioImageUrls, setBioImageUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [viewerImageId, setViewerImageId] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!target) {
      setCard(null);
      setLoading(false);
      setError('');
      setLoadedAvatarUrl(undefined);
      setFailedAvatarUrl(undefined);
      setBioImageUrls(new Map());
      setViewerImageId(undefined);
      return;
    }

    const controller = new AbortController();
    let avatarObjectUrl: string | undefined;
    setCard(null);
    setLoading(true);
    setError('');
    setLoadedAvatarUrl(undefined);
    setFailedAvatarUrl(undefined);
    setBioImageUrls(new Map());
    setViewerImageId(undefined);

    void loadMemberProfileCard(
      client,
      viewerUserId,
      target.userId,
      { teamId: target.teamId, eventId: target.eventId },
      controller.signal,
    ).then(async loaded => {
      if (controller.signal.aborted) return;
      setCard(loaded);
      setLoading(false);

      const tasks: Promise<void>[] = [];
      if (!target.avatarUrl && loaded.avatarPath) {
        tasks.push(
          downloadAccountMediaBlob(client, viewerUserId, loaded.avatarPath, controller.signal)
            .then(blob => {
              if (controller.signal.aborted) return;
              avatarObjectUrl = URL.createObjectURL(blob);
              setLoadedAvatarUrl(avatarObjectUrl);
            })
            .catch(() => { /* Fall back to initial badge. */ }),
        );
      }
      if (loaded.bioImages.length > 0) {
        tasks.push(
          signAccountMediaPaths(client, viewerUserId, loaded.bioImages, controller.signal)
            .then(urls => {
              if (!controller.signal.aborted) setBioImageUrls(urls);
            })
            .catch(() => { /* Keep thumbnails in fallback state if signing fails. */ }),
        );
      }
      await Promise.allSettled(tasks);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setLoading(false);
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('memberCardLoadErr'));
    });

    return () => {
      controller.abort();
      if (avatarObjectUrl) URL.revokeObjectURL(avatarObjectUrl);
    };
  }, [client, viewerUserId, target?.userId, target?.teamId, target?.eventId, target?.avatarUrl, retryTick]);

  const displayName = card?.displayName || target?.displayName || t('memberCardFallbackName');
  const rawAvatarUrl = target?.avatarUrl || loadedAvatarUrl || card?.fallbackAvatarUrl || undefined;
  const avatarUrl = rawAvatarUrl && rawAvatarUrl !== failedAvatarUrl ? rawAvatarUrl : undefined;
  const isSelf = target?.userId === viewerUserId;
  const bioImages = card?.bioImages ?? [];
  const hasBioText = Boolean(card?.bio.trim());
  const hasBioContent = hasBioText || bioImages.length > 0;

  const viewerEntries = useMemo<ImageViewerEntry[]>(() => bioImages.map((path, index) => {
    const label = t('memberCardBioImageLabel', { name: displayName, index: index + 1 });
    return {
      id: path,
      label,
      alt: label,
      url: bioImageUrls.get(path),
    };
  }), [bioImages, bioImageUrls, displayName, t]);

  return (
    <>
      <Dialog
        open={Boolean(target)}
        onOpenChange={next => {
          if (!next && !viewerImageId) onClose();
        }}
      >
        <DialogContent
          size="sm"
          scene={scene}
          className="member-profile-card-dialog"
          closeLabel={t('memberCardCloseAria')}
        >
          <DialogHeader className="member-profile-card-header">
            <div className="member-profile-card-identity">
              <span className="member-profile-card-avatar" aria-hidden="true">
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setFailedAvatarUrl(avatarUrl)}
                  />
                ) : displayName ? (
                  <span>{[...displayName][0]}</span>
                ) : (
                  <UserRound size={22} />
                )}
              </span>
              <div className="member-profile-card-meta">
                <DialogTitle className="member-profile-card-name">
                  <span>{displayName}</span>
                  {isSelf && <span className="member-profile-card-self">{t('commonYou')}</span>}
                </DialogTitle>
                {target?.roleLabel && (
                  <span className="member-profile-card-role">{target.roleLabel}</span>
                )}
              </div>
            </div>
          </DialogHeader>

          <DialogBody className="member-profile-card-body">
            {loading && (
              <p className="member-profile-card-status" role="status">{t('memberCardLoadingBio')}</p>
            )}
            {!loading && error && (
              <div className="member-profile-card-error" role="alert">
                <span>{error}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  scene={scene}
                  onClick={() => setRetryTick(tick => tick + 1)}
                >
                  <RefreshCw size={13} aria-hidden="true" />{t('commonRetry')}
                </Button>
              </div>
            )}
            {!loading && !error && card && (
              hasBioContent ? (
                <div className="member-profile-card-bio">
                  <span className="member-profile-card-section-label">{t('memberCardBioSection')}</span>
                  {hasBioText && (
                    <SafeMarkdown
                      content={card.bio}
                      compact
                      headingOffset={2}
                      className="member-profile-card-bio-markdown"
                    />
                  )}
                  {bioImages.length > 0 && (
                    <div
                      className="member-profile-card-gallery"
                      role="list"
                      aria-label={t('memberCardBioImagesAria')}
                      data-count={Math.min(bioImages.length, 3)}
                    >
                      {bioImages.map((path, index) => {
                        const url = bioImageUrls.get(path);
                        return (
                          <button
                            key={path}
                            type="button"
                            role="listitem"
                            className="member-profile-card-thumb"
                            aria-label={t('memberCardZoomBioAria', { index: index + 1 })}
                            disabled={!url}
                            onClick={() => setViewerImageId(path)}
                          >
                            {url ? (
                              <img
                                src={url}
                                alt={t('memberCardBioImageLabel', { name: displayName, index: index + 1 })}
                                loading="lazy"
                                decoding="async"
                                referrerPolicy="no-referrer"
                              />
                            ) : (
                              <span className="member-profile-card-thumb-loading" aria-hidden="true" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <p className="member-profile-card-empty">{t('memberCardEmptyBio')}</p>
              )
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>

      {viewerImageId && viewerEntries.length > 0 && (
        <FieldImageViewer
          entries={viewerEntries}
          initialImageId={viewerImageId}
          onClose={() => setViewerImageId(undefined)}
        />
      )}
    </>
  );
}
