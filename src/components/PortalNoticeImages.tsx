import { useEffect, useRef, useState } from 'react';
import { signManagedMediaPaths, signPortalNoticeImages } from '../lib/media-storage.ts';
import { startNoticeRefresh } from '../lib/portal-notice-refresh.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { X } from 'lucide-react';
import './portal-notice-images.css';
import { resolveCustomerPortalNoticeImageUrl, CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET } from '../lib/customer-portal.ts';
import { usePortalMessages } from '../i18n/portal.ts';

export function PortalNoticeImages({ client, images, onRemove, disabled, kind, token }: {
  client: SupabaseClient | null;
  images: readonly string[];
  kind?: 'portal' | 'intake';
  token?: string | null;
  onRemove?: (path: string) => void;
  disabled?: boolean;
}) {
  const { t } = usePortalMessages();
  const key = JSON.stringify(images);
  const [signed, setSigned] = useState<{ key: string; kind?: 'portal' | 'intake'; token?: string | null; client: SupabaseClient | null; urls: Map<string, string> }>();
  const refresh = useRef<ReturnType<typeof startNoticeRefresh> | null>(null);
  useEffect(() => {
    const paths: string[] = JSON.parse(key);
    if (!paths.length || (kind ? !token : !client)) return;
    const handle = startNoticeRefresh(
      signal => kind && token
        ? signPortalNoticeImages(client, kind, token, paths, resolveCustomerPortalNoticeImageUrl, signal)
        : signManagedMediaPaths(client!, CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET, paths, 300, signal),
      urls => setSigned({ key, kind, token, client, urls })
    );
    refresh.current = handle;
    return () => { handle.stop(); refresh.current = null; };
  }, [client, key, kind, token]);
  if (!images.length) return null;
  return <div className="customer-portal-notice__images">
    {images.map((path, i) => {
      const url = signed?.key === key && signed.kind === kind && signed.token === token && signed.client === client ? signed.urls.get(path) : undefined;
      const label = t('noticeImageAlt', { index: i + 1 });
      return <div className="customer-portal-notice__image" key={path}>
        {url && <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          <img onError={() => refresh.current?.imageFailed()} src={url} alt={label} loading="lazy" referrerPolicy="no-referrer" />
        </a>}
        {onRemove && <button type="button" aria-label={t('noticeImageRemoveAria', { label })} title={t('noticeImageRemoveAria', { label })}
          disabled={disabled} onClick={() => onRemove(path)}><X size={14} /></button>}
      </div>;
    })}
  </div>;
}
