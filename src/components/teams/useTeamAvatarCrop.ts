import { useEffect, useRef, useState } from 'react';
import type { AvatarCropState, DecodedAvatarSource } from '../../lib/avatar-crop.ts';
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator } from '../../i18n/workspace.ts';
import { describeTeamEditorError } from '../../lib/team-editor-flow.ts';

const AVATAR_SOURCE_MAX_BYTES = 25 * 1024 * 1024;

/** The untouched master plus the crop that produced `output` (the file placed in the draft). */
type AvatarMaster = { file: File; crop: AvatarCropState; output: File };
export type PendingAvatarCrop = { file: File; source: DecodedAvatarSource; initial: AvatarCropState | undefined };

export interface AvatarCropIntake {
  pending: PendingAvatarCrop | null;
  decoding: boolean;
  error: string;
  /** True while the draft icon is still the output of the kept master. */
  canRecrop: boolean;
  pick: (file: File) => Promise<void>;
  recrop: () => void;
  confirm: (output: File, crop: AvatarCropState) => void;
  close: () => void;
  forget: () => void;
  fail: (message: string) => void;
}

/** 1:1 team avatar intake: every pick is decoded and cropped first; only a confirmed crop reaches the draft. */
export function useAvatarCropIntake(currentIcon: File | null, onCommit: (file: File) => void): AvatarCropIntake {
  const [pending, setPending] = useState<PendingAvatarCrop | null>(null);
  const [master, setMaster] = useState<AvatarMaster | null>(null);
  const [decoding, setDecoding] = useState(false);
  const [error, setError] = useState('');
  const pendingRef = useRef<PendingAvatarCrop | null>(null);
  const ticket = useRef(0);
  const commit = useRef(onCommit);
  commit.current = onCommit;

  useEffect(() => () => {
    ticket.current += 1;
    const current = pendingRef.current;
    pendingRef.current = null;
    if (current) URL.revokeObjectURL(current.source.url);
  }, []);

  async function open(file: File, initial?: AvatarCropState) {
    // A crop dialog is already open: routed pastes must not swap its source.
    if (pendingRef.current) return;
    const t = getWorkspaceTranslator(getLocale());
    if (file.size > AVATAR_SOURCE_MAX_BYTES) { setError(t('bannerErrTooLarge')); return; }
    const id = ++ticket.current;
    setDecoding(true); setError('');
    try {
      const { createCenteredAvatarCrop, decodeAvatarSourceImage } = await import('../../lib/avatar-crop.ts');
      const source = await decodeAvatarSourceImage(file);
      if (id !== ticket.current) { URL.revokeObjectURL(source.url); return; }
      const next: PendingAvatarCrop = { file, source, initial: initial ?? createCenteredAvatarCrop(source, 1) };
      pendingRef.current = next;
      setPending(next);
    } catch (cause) {
      if (id === ticket.current) setError(describeTeamEditorError(cause, t('teamAvatarReadErr')));
    } finally {
      if (id === ticket.current) setDecoding(false);
    }
  }

  function close() {
    const current = pendingRef.current;
    pendingRef.current = null;
    if (current) URL.revokeObjectURL(current.source.url);
    setPending(null);
  }

  function confirm(output: File, crop: AvatarCropState) {
    const current = pendingRef.current;
    if (!current) return;
    setMaster({ file: current.file, crop, output });
    commit.current(output);
    close();
  }

  const canRecrop = Boolean(master && currentIcon && master.output === currentIcon);
  return {
    pending, decoding, error, canRecrop, confirm, close,
    pick: file => open(file),
    recrop: () => { if (master && canRecrop) void open(master.file, master.crop); },
    forget: () => { ticket.current += 1; setDecoding(false); setMaster(null); setError(''); close(); },
    fail: message => setError(message),
  };
}
