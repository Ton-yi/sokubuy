import { useEffect, useRef, useState } from 'react';
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator } from '../../i18n/workspace.ts';
import { decodeEventBannerSource, type DecodedEventBannerSource } from '../../lib/event-banner.ts';
import { describeTeamEditorError } from '../../lib/team-editor-flow.ts';

const BANNER_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/webp']);
const BANNER_SOURCE_MAX_BYTES = 25 * 1024 * 1024;

export type TeamBannerCropRequest = { mode: 'new'; source: DecodedEventBannerSource } | { mode: 'recrop' };

export interface TeamBannerIntake {
  crop: TeamBannerCropRequest | null;
  decoding: boolean;
  error: string;
  pick: (file: File) => Promise<void>;
  recrop: () => void;
  close: () => void;
}

/** Decodes a banner master for the dual-aspect crop dialog. Stale decodes are released and never shown. */
export function useTeamBannerIntake(): TeamBannerIntake {
  const [crop, setCrop] = useState<TeamBannerCropRequest | null>(null);
  const [decoding, setDecoding] = useState(false);
  const [error, setError] = useState('');
  const ticket = useRef(0);
  const cropRef = useRef(crop);
  cropRef.current = crop;

  useEffect(() => () => {
    ticket.current += 1;
    if (cropRef.current?.mode === 'new') cropRef.current.source.release();
  }, []);

  async function pick(file: File) {
    const t = getWorkspaceTranslator(getLocale());
    if (!BANNER_TYPES.has(file.type)) { setError(t('bannerErrType')); return; }
    if (file.size > BANNER_SOURCE_MAX_BYTES) { setError(t('bannerErrTooLarge')); return; }
    const id = ++ticket.current;
    setDecoding(true); setError('');
    try {
      const source = await decodeEventBannerSource(file);
      if (id !== ticket.current) { source.release(); return; }
      setCrop({ mode: 'new', source });
    } catch (cause) {
      if (id === ticket.current) setError(describeTeamEditorError(cause, t('bannerErrRead')));
    } finally {
      if (id === ticket.current) setDecoding(false);
    }
  }

  function close() {
    setCrop(current => { if (current?.mode === 'new') current.source.release(); return null; });
  }

  return { crop, decoding, error, pick, recrop: () => setCrop({ mode: 'recrop' }), close };
}
