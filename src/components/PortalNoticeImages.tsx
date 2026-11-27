import type { SupabaseClient } from '@supabase/supabase-js';
import { X } from 'lucide-react';
import './portal-notice-images.css';
import { resolveCustomerPortalNoticeImageUrl } from '../lib/customer-portal.ts';

export function PortalNoticeImages({ client, images, onRemove, disabled }: {
  client: SupabaseClient | null;
  images: readonly string[];
  onRemove?: (path: string) => void;
  disabled?: boolean;
}) {
  if (!images.length) return null;
  return <div className="customer-portal-notice__images">
    {images.map((path, i) => {
      const url = resolveCustomerPortalNoticeImageUrl(client, path);
      const label = `告知附图 ${i + 1}`;
      return <div className="customer-portal-notice__image" key={path}>
        {url && <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          <img src={url} alt={label} loading="lazy" referrerPolicy="no-referrer" />
        </a>}
        {onRemove && <button type="button" aria-label={`移除${label}`} title={`移除${label}`}
          disabled={disabled} onClick={() => onRemove(path)}><X size={14} /></button>}
      </div>;
    })}
  </div>;
}
