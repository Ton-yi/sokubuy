import { useEffect, useRef, useState } from 'react';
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
    if (!BANNER_TYPES.has(file.type)) { setError('请选择 JPG、PNG 或 WebP 格式的图片。'); return; }
    if (file.size > BANNER_SOURCE_MAX_BYTES) { setError('图片超过 25 MB，请先压缩或更换图片。'); return; }
    const id = ++ticket.current;
    setDecoding(true); setError('');
    try {
      const source = await decodeEventBannerSource(file);
      if (id !== ticket.current) { source.release(); return; }
      setCrop({ mode: 'new', source });
    } catch (cause) {
      if (id === ticket.current) setError(describeTeamEditorError(cause, '无法读取所选图片。'));
    } finally {
      if (id === ticket.current) setDecoding(false);
    }
  }

  function close() {
    setCrop(current => { if (current?.mode === 'new') current.source.release(); return null; });
  }

  return { crop, decoding, error, pick, recrop: () => setCrop({ mode: 'recrop' }), close };
}
