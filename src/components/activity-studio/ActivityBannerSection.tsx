import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ImageIcon } from 'lucide-react';
import { dualAspectBannerCropsEqual, type DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import {
  setEventBanner,
  setEventBannerWithCrop,
  uploadAndSaveDualAspectEventBanner,
  uploadAndSaveEventBanner,
} from '../../lib/event-banner.ts';
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages } from '../../i18n/workspace.ts';
import { EventBannerEditor } from '../EventBannerCropDialog.tsx';
import type { ActivitySettingsPanelProps } from './ActivityMgmtTypes.tsx';

type BannerOverride =
  | { kind: 'uploaded'; path: string; url: string; crop: DualAspectBannerCrop | null }
  | { kind: 'recropped'; path: string; crop: DualAspectBannerCrop }
  | { kind: 'removed'; previousPath: string | null };

export function ActivityBannerSection({ client, userId, teamId, event, bannerUrl, disabled, onChanged, onBusy }: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  event: ActivitySettingsPanelProps['event'];
  bannerUrl: string | null | undefined;
  disabled: boolean;
  onChanged: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useWorkspaceMessages();
  const [working, setWorking] = useState<'upload' | 'recrop' | 'remove' | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [override, setOverride] = useState<BannerOverride | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const storedPath = event.bannerPath ?? null;
  const storedCrop = event.bannerCrop ?? null;

  useEffect(() => () => { controllerRef.current?.abort(); }, []);
  useEffect(() => {
    setError(''); setNotice(''); setOverride(null);
  }, [event.id]);
  useEffect(() => () => {
    if (override?.kind === 'uploaded') URL.revokeObjectURL(override.url);
  }, [override]);
  useEffect(() => {
    if (override?.kind === 'uploaded' && storedPath === override.path && bannerUrl) setOverride(null);
    if (override?.kind === 'recropped' && storedPath === override.path && dualAspectBannerCropsEqual(storedCrop, override.crop)) {
      setOverride(null);
    }
    if (override?.kind === 'removed' && storedPath !== override.previousPath) setOverride(null);
  }, [override, storedPath, storedCrop, bannerUrl]);

  const removedLocally = override?.kind === 'removed';
  const uploaded = override?.kind === 'uploaded' ? override : null;
  const displayUrl = removedLocally ? null : uploaded ? uploaded.url : bannerUrl;
  const currentPath = removedLocally ? null : uploaded ? uploaded.path : storedPath;
  const displayCrop = removedLocally
    ? null
    : uploaded
      ? uploaded.crop
      : override?.kind === 'recropped'
        ? override.crop
        : storedCrop;
  const hasBanner = removedLocally ? false : Boolean(uploaded || storedPath);

  async function run(kind: 'upload' | 'recrop' | 'remove', action: (signal: AbortSignal) => Promise<void>) {
    if (working || disabled) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setWorking(kind); setError(''); setNotice(''); onBusy(true);
    try {
      await action(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) {
        const msg = getWorkspaceTranslator(getLocale());
        setError(
          cause instanceof Error
            ? cause.message
            : kind === 'upload'
              ? msg('mgmtBannerUploadErr')
              : kind === 'recrop'
                ? msg('mgmtBannerCropErr')
                : msg('mgmtBannerRemoveErr'),
        );
      }
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      setWorking(null); onBusy(false);
    }
  }

  const upload = (file: File) => run('upload', async signal => {
    const result = await uploadAndSaveEventBanner(client, userId, teamId, event.id, file, signal);
    if (signal.aborted) return;
    setOverride({ kind: 'uploaded', path: result.bannerPath, url: URL.createObjectURL(file), crop: null });
    setNotice(getWorkspaceTranslator(getLocale())('mgmtBannerUpdated'));
    onChanged();
  });

  const uploadDual = (file: File, crop: DualAspectBannerCrop) => run('upload', async signal => {
    const result = await uploadAndSaveDualAspectEventBanner(client, userId, teamId, event.id, file, crop, signal);
    if (signal.aborted) return;
    setOverride({ kind: 'uploaded', path: result.bannerPath, url: URL.createObjectURL(file), crop: result.bannerCrop });
    setNotice(getWorkspaceTranslator(getLocale())('mgmtDualBannerUpdated'));
    onChanged();
  });

  const recrop = (crop: DualAspectBannerCrop) => run('recrop', async signal => {
    if (!currentPath) return;
    const result = await setEventBannerWithCrop(client, userId, teamId, event.id, currentPath, crop, signal, { recropOnly: true });
    if (signal.aborted) return;
    if (result.bannerCrop) {
      setOverride(prev => (
        prev?.kind === 'uploaded' && prev.path === currentPath
          ? { ...prev, crop: result.bannerCrop }
          : { kind: 'recropped', path: currentPath, crop: result.bannerCrop! }
      ));
    }
    setNotice(getWorkspaceTranslator(getLocale())('mgmtDualCropSaved'));
    onChanged();
  });

  const remove = () => run('remove', async signal => {
    await setEventBanner(client, userId, teamId, event.id, null, signal);
    if (signal.aborted) return;
    setOverride({ kind: 'removed', previousPath: storedPath });
    setNotice(getWorkspaceTranslator(getLocale())('mgmtBannerRemoved'));
    onChanged();
  });

  return (
    <section className="activity-panel-section activity-banner-section" aria-labelledby={`${event.id}-banner`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-banner`}><ImageIcon size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{t('mgmtBannerHeading')}</h3>
        <small>{t('mgmtBannerSubheading')}</small>
      </div>
      <EventBannerEditor eventId={event.id} eventName={event.name} url={displayUrl} bannerPath={currentPath} crop={displayCrop} hasBanner={hasBanner}
        disabled={disabled} working={working}
        onCropped={file => void upload(file)}
        onDualCropped={({ file, crop }) => void uploadDual(file, crop)}
        onRecrop={currentPath ? nextCrop => void recrop(nextCrop) : undefined}
        onRemove={() => void remove()} />
      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      {notice && !error && <p className="activity-panel-help" role="status">{notice}</p>}
      <p className="activity-panel-help">{t('mgmtBannerHelp')}</p>
    </section>
  );
}
