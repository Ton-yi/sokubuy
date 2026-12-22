import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type FormEvent } from 'react';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import {
  Camera,
  Check,
  ChevronDown,
  Copy,
  Crop,
  ImagePlus,
  KeyRound,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import {
  ACCOUNT_BIO_MAX_IMAGES,
  ACCOUNT_BIO_MAX_LENGTH,
  accountAvatarPath,
  accountDisplayName,
  accountGoogleAvatarUrl,
  checkAccountAvatar,
  downloadAccountMediaBlob,
  loadAccountAvatar,
  loadMyAccountProfile,
  normalizeAccountBio,
  prepareAccountAvatar,
  prepareAccountAvatarSource,
  prepareAccountBioImage,
  saveAccountProfile,
  saveMyAccountProfile,
  signAccountMediaPaths,
  uploadAccountMedia,
  type AccountProfileDetails,
} from '../lib/account-profile.ts';
import {
  createCenteredAvatarCrop,
  decodeAvatarSourceImage,
  scalePersistedAvatarCropState,
  toPersistedAvatarCropState,
  type AvatarCropState,
  type DecodedAvatarSource,
  type PersistedAvatarCropState,
} from '../lib/avatar-crop.ts';
import { operationId } from '../lib/id.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import { cloudConfig } from '../lib/supabase.ts';
import { normalizeAccessDisplayName } from '../lib/access-passphrases.ts';
import { acceptsUploadImageType, validateUploadImageInput } from '../lib/upload-image.ts';
import { Button } from '../ui/index.ts';
import { getLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages } from '../i18n/workspace.ts';
import AvatarCropDialog from './AvatarCropDialog.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import LanguageSwitcher from './LanguageSwitcher.tsx';
import { MarkdownModeToggle, SafeMarkdown, type MarkdownEditorMode } from './SafeMarkdown.tsx';
import './personal-profile.css';

export type PersonalProfileProps = {
  client: SupabaseClient;
  user: User;
  onUpdated: (user: User) => void;
  onAvatarUpdated?: (userId: string, avatarPath: string | undefined, avatarBlob?: Blob) => void;
  onBusyChange?: (busy: boolean) => void;
  onEditChange?: (editing: boolean) => void;
};

type CropSourceOrigin = 'new' | 'existing-source' | 'existing-avatar';

type BioImageDraft =
  | { kind: 'saved'; id: string; path: string }
  | { kind: 'local'; id: string; file: File; previewUrl: string };

export default function PersonalProfile(props: PersonalProfileProps) {
  return <ProfileContent key={props.user.id} {...props} />;
}

function ProfileContent({ client, user, onUpdated, onAvatarUpdated, onBusyChange, onEditChange }: PersonalProfileProps) {
  const { t } = useWorkspaceMessages();
  const name = accountDisplayName(user);
  const path = accountAvatarPath(user);
  const googleAvatarUrl = accountGoogleAvatarUrl(user);
  const bioInputId = useId();

  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(name);
  const [draftBio, setDraftBio] = useState('');
  const [draftBioItems, setDraftBioItems] = useState<BioImageDraft[]>([]);
  const draftBioItemsRef = useRef<BioImageDraft[]>(draftBioItems);
  draftBioItemsRef.current = draftBioItems;
  const bioDirtyRef = useRef(false);
  const [bioDragging, setBioDragging] = useState(false);
  const [bioMode, setBioMode] = useState<MarkdownEditorMode>('edit');
  const bioDragDepth = useRef(0);
  const [avatarDragging, setAvatarDragging] = useState(false);
  const avatarDragDepth = useRef(0);
  const [avatarCircleDragging, setAvatarCircleDragging] = useState(false);
  const avatarCircleDragDepth = useRef(0);

  const [savedProfile, setSavedProfile] = useState<AccountProfileDetails | null>(null);
  const [savedBioUrls, setSavedBioUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [profileLoading, setProfileLoading] = useState(true);

  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<string>();
  const [removeAvatar, setRemoveAvatar] = useState(false);
  const [avatar, setAvatar] = useState<string>();
  const [avatarError, setAvatarError] = useState('');
  const [avatarRetry, setAvatarRetry] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copyNotice, setCopyNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [decodingAvatar, setDecodingAvatar] = useState(false);
  const [viewerState, setViewerState] = useState<{ mode: 'view' | 'edit'; imageId: string } | null>(null);

  const active = useRef<AbortController | undefined>(undefined);
  const attempt = useRef<{ source: File; prepared: File; path: string; uploaded: boolean } | undefined>(undefined);
  const sourceAttempt = useRef<{ source: File; prepared: File; path: string; uploaded: boolean } | undefined>(undefined);
  const bioUploadCache = useRef(new Map<File, { path: string; uploaded: boolean; prepared: File }>());
  const pickFile = useRef<HTMLInputElement | null>(null);
  const bioFileInput = useRef<HTMLInputElement | null>(null);
  const decodeActive = useRef<AbortController | undefined>(undefined);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const callbacks = useRef({ onAvatarUpdated, onBusyChange, onEditChange });
  callbacks.current = { onAvatarUpdated, onBusyChange, onEditChange };

  const [pendingCropSource, setPendingCropSource] = useState<DecodedAvatarSource | undefined>(undefined);
  const pendingCropSourceRef = useRef<DecodedAvatarSource | undefined>(undefined);
  pendingCropSourceRef.current = pendingCropSource;
  const pendingSourceOriginRef = useRef<CropSourceOrigin>('new');
  const [pendingInitialCrop, setPendingInitialCrop] = useState<AvatarCropState | undefined>(undefined);

  const [stagedCropSource, setStagedCropSource] = useState<DecodedAvatarSource | undefined>(undefined);
  const stagedCropSourceRef = useRef<DecodedAvatarSource | undefined>(undefined);
  stagedCropSourceRef.current = stagedCropSource;
  const stagedSourceOriginRef = useRef<CropSourceOrigin>('new');
  const [stagedCropState, setStagedCropState] = useState<AvatarCropState | undefined>(undefined);
  const [cropOpen, setCropOpen] = useState(false);

  function revokeCropSources(sources: Array<DecodedAvatarSource | undefined>, keep?: DecodedAvatarSource) {
    const revoked = new Set<string>();
    for (const item of sources) {
      if (!item || item === keep || revoked.has(item.url)) continue;
      revoked.add(item.url);
      URL.revokeObjectURL(item.url);
    }
  }

  function revokeLocalBioDrafts(items: readonly BioImageDraft[]) {
    for (const item of items) {
      if (item.kind === 'local') URL.revokeObjectURL(item.previewUrl);
    }
  }

  function clearAllCropSources() {
    revokeCropSources([pendingCropSourceRef.current, stagedCropSourceRef.current]);
    pendingCropSourceRef.current = undefined;
    stagedCropSourceRef.current = undefined;
    setPendingCropSource(undefined);
    setPendingInitialCrop(undefined);
    setStagedCropSource(undefined);
    setStagedCropState(undefined);
    setCropOpen(false);
  }

  function closePendingCrop() {
    const pending = pendingCropSourceRef.current;
    const staged = stagedCropSourceRef.current;
    revokeCropSources([pending], staged);
    pendingCropSourceRef.current = undefined;
    setPendingCropSource(undefined);
    setPendingInitialCrop(undefined);
    setCropOpen(false);
  }

  useEffect(() => {
    if (!editing) setDraftName(name);
  }, [name, editing]);

  useEffect(() => {
    const controller = new AbortController();
    setProfileLoading(true);
    void loadMyAccountProfile(client, user.id, controller.signal)
      .then(profile => {
        if (controller.signal.aborted) return;
        setSavedProfile(profile);
        if (!editingRef.current || !bioDirtyRef.current) {
          setDraftBio(profile.bio);
          setDraftBioItems(prev => {
            revokeLocalBioDrafts(prev);
            return profile.bioImages.map(imgPath => ({ kind: 'saved', id: imgPath, path: imgPath }));
          });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setSavedProfile(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setProfileLoading(false);
      });
    return () => controller.abort();
  }, [client, user.id]);

  const savedBioImagesKey = savedProfile?.bioImages.join('\n') ?? '';
  useEffect(() => {
    if (!savedProfile || !savedProfile.bioImages.length) {
      setSavedBioUrls(new Map());
      return;
    }
    const controller = new AbortController();
    void signAccountMediaPaths(client, user.id, savedProfile.bioImages, controller.signal)
      .then(urls => {
        if (!controller.signal.aborted) setSavedBioUrls(urls);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSavedBioUrls(new Map());
      });
    return () => controller.abort();
  }, [client, user.id, savedBioImagesKey]);

  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    setAvatar(undefined);
    setAvatarError('');
    if (path) {
      void loadAccountAvatar(client, user, controller.signal).then(blob => {
        if (!blob || controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setAvatar(url);
      }).catch(cause => {
        if (!controller.signal.aborted) {
          setAvatarError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('profileAvatarLoadErr'));
        }
      });
    }
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, user.id, path, avatarRetry]);

  useEffect(() => {
    if (!file) { setPreview(undefined); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      if (session?.user.id !== user.id) {
        active.current?.abort();
        decodeActive.current?.abort();
        setDecodingAvatar(false);
        setCropOpen(false);
      }
    });
    return () => {
      data.subscription.unsubscribe();
      active.current?.abort();
      decodeActive.current?.abort();
      callbacks.current.onBusyChange?.(false);
      callbacks.current.onEditChange?.(false);
    };
  }, [client, user.id]);

  useEffect(() => {
    return () => {
      decodeActive.current?.abort();
      revokeCropSources([pendingCropSourceRef.current, stagedCropSourceRef.current]);
      revokeLocalBioDrafts(draftBioItemsRef.current);
      pendingCropSourceRef.current = undefined;
      stagedCropSourceRef.current = undefined;
    };
  }, [user.id]);

  function changeEditing(value: boolean) {
    setEditing(value);
    callbacks.current.onEditChange?.(value);
  }

  function startEditing() {
    if (profileLoading) return;
    setNotice('');
    setError('');
    setAvatarError('');
    setRemoveAvatar(false);
    bioDirtyRef.current = false;
    setDraftName(name);
    setDraftBio(savedProfile?.bio ?? '');
    setDraftBioItems(prev => {
      revokeLocalBioDrafts(prev);
      return (savedProfile?.bioImages ?? []).map(imgPath => ({ kind: 'saved', id: imgPath, path: imgPath }));
    });
    setBioMode('edit');
    changeEditing(true);
  }

  function cancel() {
    if (active.current) return;
    changeEditing(false);
    setBioMode('edit');
    setFile(undefined);
    setRemoveAvatar(false);
    setAvatarDragging(false);
    avatarDragDepth.current = 0;
    setAvatarCircleDragging(false);
    avatarCircleDragDepth.current = 0;
    bioDirtyRef.current = false;
    setError('');
    setAvatarError('');
    setDraftName(name);
    setDraftBio(savedProfile?.bio ?? '');
    setDraftBioItems(prev => {
      revokeLocalBioDrafts(prev);
      return (savedProfile?.bioImages ?? []).map(imgPath => ({ kind: 'saved', id: imgPath, path: imgPath }));
    });
    attempt.current = undefined;
    sourceAttempt.current = undefined;
    decodeActive.current?.abort();
    setDecodingAvatar(false);
    clearAllCropSources();
  }

  function clearCrop() {
    setFile(undefined);
    attempt.current = undefined;
    sourceAttempt.current = undefined;
    clearAllCropSources();
    setError('');
  }

  async function openCropForFile(chosen: File, origin: CropSourceOrigin, initialState?: AvatarCropState | ((decoded: DecodedAvatarSource) => AvatarCropState | undefined)) {
    if (active.current || !editingRef.current) return;
    decodeActive.current?.abort();
    const controller = new AbortController();
    decodeActive.current = controller;
    setDecodingAvatar(true);
    try {
      const decoded = await decodeAvatarSourceImage(chosen, controller.signal);
      if (controller.signal.aborted || !editingRef.current) {
        URL.revokeObjectURL(decoded.url);
        return;
      }
      revokeCropSources([pendingCropSourceRef.current], stagedCropSourceRef.current);
      pendingCropSourceRef.current = decoded;
      pendingSourceOriginRef.current = origin;
      setPendingCropSource(decoded);
      setPendingInitialCrop(typeof initialState === 'function' ? initialState(decoded) : initialState);
      setCropOpen(true);
      setError('');
      setAvatarError('');
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : t('profileImageReadErr'));
    } finally {
      if (decodeActive.current === controller) {
        decodeActive.current = undefined;
        setDecodingAvatar(false);
      }
    }
  }

  async function handleChosenFile(chosen: File) {
    setRemoveAvatar(false);
    await openCropForFile(chosen, 'new');
  }

  function handleAvatarDropOrPasteFiles(files: File[]) {
    if (busy || decodingAvatar) return;
    if (files.length > 1) {
      setError(t('profileAvatarSingleOnly'));
      return;
    }
    const [chosen] = files;
    if (!chosen || !acceptsUploadImageType(chosen.type)) {
      setError(t('profileImagePickHintErr'));
      return;
    }
    void handleChosenFile(chosen);
  }

  function handleAvatarPaste(event: ClipboardEvent<HTMLElement>) {
    event.preventDefault();
    if (busy || decodingAvatar) return;
    const clipboard = event.clipboardData;
    const files = Array.from(clipboard.files).filter(candidate => acceptsUploadImageType(candidate.type));
    if (!files.length) {
      for (const item of Array.from(clipboard.items)) {
        if (item.kind !== 'file' || !acceptsUploadImageType(item.type)) continue;
        const pasted = item.getAsFile();
        if (pasted) files.push(pasted);
      }
    }
    handleAvatarDropOrPasteFiles(files);
  }

  async function handleClickExistingAvatar() {
    if (!editingRef.current || active.current || decodingAvatar) return;
    if (removeAvatar || (!hasExistingOrStagedAvatar && Boolean(avatarError))) {
      pickFile.current?.click();
      return;
    }

    // 1. Already cropped/staged in current edit session -> reopen immediately.
    if (stagedCropSourceRef.current) {
      const staged = stagedCropSourceRef.current;
      revokeCropSources([pendingCropSourceRef.current], staged);
      pendingCropSourceRef.current = staged;
      pendingSourceOriginRef.current = stagedSourceOriginRef.current;
      setPendingCropSource(staged);
      setPendingInitialCrop(stagedCropState);
      setCropOpen(true);
      return;
    }

    // 2. Saved original source image in account_profiles -> restore full source + last 1:1 crop box.
    if (savedProfile?.avatarSourcePath) {
      decodeActive.current?.abort();
      const controller = new AbortController();
      decodeActive.current = controller;
      setDecodingAvatar(true);
      setError('');
      try {
        const blob = await downloadAccountMediaBlob(client, user.id, savedProfile.avatarSourcePath, controller.signal);
        if (controller.signal.aborted || !editingRef.current) return;
        const sourceFile = new File([blob], 'avatar-source.webp', { type: blob.type || 'image/webp' });
        const decoded = await decodeAvatarSourceImage(sourceFile, controller.signal);
        if (controller.signal.aborted || !editingRef.current) {
          URL.revokeObjectURL(decoded.url);
          return;
        }
        const restored = savedProfile.avatarCropState
          ? scalePersistedAvatarCropState(savedProfile.avatarCropState, decoded)
          : createCenteredAvatarCrop(decoded, 0.8);
        revokeCropSources([pendingCropSourceRef.current], stagedCropSourceRef.current);
        pendingCropSourceRef.current = decoded;
        pendingSourceOriginRef.current = 'existing-source';
        setPendingCropSource(decoded);
        setPendingInitialCrop(restored);
        setCropOpen(true);
        return;
      } catch {
        if (controller.signal.aborted) return;
        // Fall through to loading the existing cropped avatar if source object is unavailable.
      } finally {
        if (decodeActive.current === controller) {
          decodeActive.current = undefined;
          setDecodingAvatar(false);
        }
      }
    }

    // 3. Legacy stored avatar without saved source -> load existing avatar for re-cropping.
    if (path) {
      decodeActive.current?.abort();
      const controller = new AbortController();
      decodeActive.current = controller;
      setDecodingAvatar(true);
      setError('');
      try {
        const blob = await loadAccountAvatar(client, user, controller.signal);
        if (!blob || controller.signal.aborted || !editingRef.current) return;
        const avatarFile = new File([blob], 'avatar.webp', { type: blob.type || 'image/webp' });
        const decoded = await decodeAvatarSourceImage(avatarFile, controller.signal);
        if (controller.signal.aborted || !editingRef.current) {
          URL.revokeObjectURL(decoded.url);
          return;
        }
        revokeCropSources([pendingCropSourceRef.current], stagedCropSourceRef.current);
        pendingCropSourceRef.current = decoded;
        pendingSourceOriginRef.current = 'existing-avatar';
        setPendingCropSource(decoded);
        setPendingInitialCrop(createCenteredAvatarCrop(decoded, 1));
        setCropOpen(true);
        return;
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : t('profileAvatarCropLoadErr'));
        }
        return;
      } finally {
        if (decodeActive.current === controller) {
          decodeActive.current = undefined;
          setDecodingAvatar(false);
        }
      }
    }

    // 4. Fallback Google OAuth avatar URL (not yet persisted to storage).
    if (googleAvatarUrl) {
      decodeActive.current?.abort();
      const controller = new AbortController();
      decodeActive.current = controller;
      setDecodingAvatar(true);
      setError('');
      try {
        const response = await fetch(googleAvatarUrl, {
          mode: 'cors',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('cors_blocked');
        const blob = await response.blob();
        if (!blob.size || controller.signal.aborted || !editingRef.current) return;
        const fetchedFile = new File([blob], 'google-avatar.png', { type: blob.type || 'image/png' });
        const decoded = await decodeAvatarSourceImage(fetchedFile, controller.signal);
        if (controller.signal.aborted || !editingRef.current) {
          URL.revokeObjectURL(decoded.url);
          return;
        }
        revokeCropSources([pendingCropSourceRef.current], stagedCropSourceRef.current);
        pendingCropSourceRef.current = decoded;
        pendingSourceOriginRef.current = 'new';
        setPendingCropSource(decoded);
        setPendingInitialCrop(createCenteredAvatarCrop(decoded, 1));
        setCropOpen(true);
      } catch {
        if (!controller.signal.aborted) {
          setError(t('profileAvatarCorsErr'));
        }
      } finally {
        if (decodeActive.current === controller) {
          decodeActive.current = undefined;
          setDecodingAvatar(false);
        }
      }
      return;
    }

    // 5. No avatar at all -> open local file picker directly.
    pickFile.current?.click();
  }

  function handleCropConfirm(cropped: File, cropState: AvatarCropState) {
    const confirmedSource = pendingCropSourceRef.current;
    const previousStaged = stagedCropSourceRef.current;
    if (confirmedSource && previousStaged && previousStaged !== confirmedSource) {
      URL.revokeObjectURL(previousStaged.url);
    }
    if (confirmedSource) {
      stagedCropSourceRef.current = confirmedSource;
      stagedSourceOriginRef.current = pendingSourceOriginRef.current;
      setStagedCropSource(confirmedSource);
    }
    pendingCropSourceRef.current = undefined;
    setPendingCropSource(undefined);
    setPendingInitialCrop(undefined);
    setStagedCropState(cropState);
    setRemoveAvatar(false);
    setFile(cropped);
    attempt.current = undefined;
    if (pendingSourceOriginRef.current !== 'existing-source') {
      sourceAttempt.current = undefined;
    }
    setCropOpen(false);
    setError('');
    setAvatarError('');
  }

  function handleRemoveAvatar() {
    if (busy || decodingAvatar) return;
    setRemoveAvatar(true);
    setFile(undefined);
    attempt.current = undefined;
    sourceAttempt.current = undefined;
    clearAllCropSources();
    setError('');
    setAvatarError('');
  }

  function handleAddBioImages(files: File[]) {
    if (busy || !files.length) return;
    const remaining = ACCOUNT_BIO_MAX_IMAGES - draftBioItemsRef.current.length;
    if (remaining <= 0) {
      setError(t('profileBioMaxImagesErr', { max: ACCOUNT_BIO_MAX_IMAGES }));
      return;
    }
    const nextItems: BioImageDraft[] = [];
    let firstError = '';
    for (const candidate of files.slice(0, remaining)) {
      try {
        validateUploadImageInput(candidate);
        nextItems.push({
          kind: 'local',
          id: operationId(),
          file: candidate,
          previewUrl: URL.createObjectURL(candidate),
        });
      } catch (cause) {
        if (!firstError) firstError = cause instanceof Error ? cause.message : t('profileImageInvalidFile');
      }
    }
    if (nextItems.length) {
      bioDirtyRef.current = true;
      setDraftBioItems(prev => [...prev, ...nextItems]);
    }
    if (files.length > remaining) {
      setError(t('profileBioLimitReachedErr', { max: ACCOUNT_BIO_MAX_IMAGES }));
    } else if (firstError) {
      setError(firstError);
    } else {
      setError('');
    }
  }

  function handleRemoveBioImage(id: string) {
    if (busy) return;
    bioDirtyRef.current = true;
    setDraftBioItems(prev => {
      const target = prev.find(item => item.id === id);
      if (target?.kind === 'local') URL.revokeObjectURL(target.previewUrl);
      return prev.filter(item => item.id !== id);
    });
  }

  async function copyAccountId() {
    try {
      await navigator.clipboard.writeText(user.id);
      setCopyNotice(t('profileCopyIdSuccess'));
    } catch {
      setCopyNotice(t('profileCopyIdFallback'));
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || decodeActive.current || cropOpen || cloudConfig.status !== 'configured') return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setNotice('');
    callbacks.current.onBusyChange?.(true);
    try {
      const displayName = normalizeAccessDisplayName(draftName);
      const normalizedBio = normalizeAccountBio(draftBio);

      // 1. Upload newly added bio images.
      const finalBioPaths: string[] = [];
      for (const item of draftBioItemsRef.current) {
        if (item.kind === 'saved') {
          finalBioPaths.push(item.path);
          continue;
        }
        let cached = bioUploadCache.current.get(item.file);
        if (!cached) {
          const prepared = await prepareAccountBioImage(item.file, controller.signal);
          const ext = checkAccountAvatar(prepared);
          cached = { prepared, path: `${user.id}/bio/${operationId()}.${ext}`, uploaded: false };
          bioUploadCache.current.set(item.file, cached);
        }
        if (!cached.uploaded) {
          await uploadAccountMedia(client, user.id, cached.prepared, cached.path, 'bio', controller.signal);
          cached.uploaded = true;
        }
        finalBioPaths.push(cached.path);
      }

      // 2. Upload new cropped avatar & original source if changed.
      let avatarPath: string | null | undefined;
      let uploadedAvatarBlob: Blob | undefined;
      let updateAvatarSource = false;
      let nextSourcePath: string | null = null;
      let nextCropState: PersistedAvatarCropState | null = null;

      if (removeAvatar) {
        avatarPath = null;
        updateAvatarSource = true;
        nextSourcePath = null;
        nextCropState = null;
      } else if (file) {
        if (attempt.current?.source !== file) {
          const prepared = await prepareAccountAvatar(file, controller.signal);
          attempt.current = {
            source: file,
            prepared,
            path: `${user.id}/${operationId()}.${checkAccountAvatar(prepared)}`,
            uploaded: false,
          };
        }
        const pending = attempt.current;
        if (!pending.uploaded) {
          await uploadAccountMedia(client, user.id, pending.prepared, pending.path, 'avatar', controller.signal);
          pending.uploaded = true;
        }
        avatarPath = pending.path;
        uploadedAvatarBlob = pending.prepared;

        const stagedSource = stagedCropSourceRef.current;
        if (stagedSource && stagedCropState) {
          updateAvatarSource = true;
          nextCropState = toPersistedAvatarCropState(stagedCropState, {
            width: stagedSource.width,
            height: stagedSource.height,
          });
          if (stagedSourceOriginRef.current === 'existing-source' && savedProfile?.avatarSourcePath) {
            nextSourcePath = savedProfile.avatarSourcePath;
          } else {
            if (sourceAttempt.current?.source !== stagedSource.file) {
              const preparedSource = await prepareAccountAvatarSource(stagedSource.file, controller.signal);
              sourceAttempt.current = {
                source: stagedSource.file,
                prepared: preparedSource,
                path: `${user.id}/source/${operationId()}.${checkAccountAvatar(preparedSource)}`,
                uploaded: false,
              };
            }
            const pendingSource = sourceAttempt.current;
            if (!pendingSource.uploaded) {
              await uploadAccountMedia(client, user.id, pendingSource.prepared, pendingSource.path, 'source', controller.signal);
              pendingSource.uploaded = true;
            }
            nextSourcePath = pendingSource.path;
          }
        }
      }

      // 3. Persist bio & avatar source state in private.account_profiles when changed or supported.
      let baselineProfile = savedProfile;
      if (!baselineProfile && (bioDirtyRef.current || updateAvatarSource)) {
        try {
          baselineProfile = await loadMyAccountProfile(client, user.id, controller.signal);
          if (controller.signal.aborted) return;
          setSavedProfile(baselineProfile);
        } catch {
          if (controller.signal.aborted) return;
          throw new Error(t('profileBioVerifyErr'));
        }
      }
      const effectiveBio = bioDirtyRef.current ? normalizedBio : (baselineProfile?.bio ?? '');
      const effectiveBioPaths = bioDirtyRef.current ? finalBioPaths : (baselineProfile?.bioImages ?? []);
      const prevBio = baselineProfile?.bio ?? '';
      const prevBioImages = baselineProfile?.bioImages ?? [];
      const bioChanged = bioDirtyRef.current && (
        effectiveBio !== prevBio
        || effectiveBioPaths.length !== prevBioImages.length
        || effectiveBioPaths.some((p, idx) => p !== prevBioImages[idx])
      );
      if (bioChanged || (updateAvatarSource && !baselineProfile?.migrationPending)) {
        const nextProfile = await saveMyAccountProfile(
          client,
          user.id,
          {
            bio: effectiveBio,
            bioImages: effectiveBioPaths,
            avatarSourcePath: nextSourcePath,
            avatarCropState: nextCropState,
            updateAvatarSource,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        bioDirtyRef.current = false;
        setSavedProfile(nextProfile);
        setDraftBio(nextProfile.bio);
        setDraftBioItems(prev => {
          revokeLocalBioDrafts(prev);
          return nextProfile.bioImages.map(imgPath => ({ kind: 'saved', id: imgPath, path: imgPath }));
        });
      }

      // 4. Persist display_name & avatar metadata on auth.users.
      const saved = await saveAccountProfile(
        client,
        cloudConfig,
        user.id,
        {
          displayName,
          ...(avatarPath !== undefined ? { avatarPath } : {}),
          ...(typeof avatarPath === 'string' ? { avatarCleared: false } : {}),
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;

      const savedAvatarPath = accountAvatarPath(saved);
      if (removeAvatar) {
        callbacks.current.onAvatarUpdated?.(saved.id, undefined, undefined);
      } else if (uploadedAvatarBlob || !savedAvatarPath) {
        callbacks.current.onAvatarUpdated?.(saved.id, savedAvatarPath, uploadedAvatarBlob);
      }
      onUpdated(saved);
      changeEditing(false);
      setBioMode('edit');
      setFile(undefined);
      setRemoveAvatar(false);
      attempt.current = undefined;
      sourceAttempt.current = undefined;
      clearAllCropSources();
      setNotice(t('profileSavedNotice'));
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : t('profileSaveErr'));
      }
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setBusy(false);
        callbacks.current.onBusyChange?.(false);
      }
    }
  }

  const displayedAvatar = removeAvatar ? undefined : (preview ?? avatar ?? googleAvatarUrl);
  const hasExistingOrStagedAvatar = Boolean(displayedAvatar);
  const savedBioImages = savedProfile?.bioImages ?? [];
  const hasSavedBioContent = Boolean(savedProfile?.bio.trim()) || savedBioImages.length > 0;

  const bioInputHandlers = imageInputEvents(handleAddBioImages, busy);

  const viewBioViewerEntries = useMemo<ImageViewerEntry[]>(() => savedBioImages.map((imgPath, index) => {
    const label = t('profileBioImageLabel', { index: index + 1 });
    return { id: imgPath, label, alt: label, url: savedBioUrls.get(imgPath) };
  }), [savedBioImages, savedBioUrls, t]);

  const editBioViewerEntries = useMemo<ImageViewerEntry[]>(() => draftBioItems.map((item, index) => {
    const label = t('profileBioDraftImageLabel', { index: index + 1 });
    return {
      id: item.id,
      label,
      alt: label,
      url: item.kind === 'local' ? item.previewUrl : savedBioUrls.get(item.path),
    };
  }), [draftBioItems, savedBioUrls, t]);

  const activeViewerEntries = viewerState?.mode === 'edit' ? editBioViewerEntries : viewBioViewerEntries;

  return <section className="personal-profile" aria-label={t('profileSectionAria')} aria-busy={busy || decodingAvatar}>
    <div className="personal-profile-identity">
      <div
        className="personal-profile-avatar"
        data-interactive={editing || undefined}
        data-dragging={editing && avatarCircleDragging || undefined}
      >
        {editing ? (
          <button
            type="button"
            className="personal-profile-avatar-trigger"
            data-dragging={avatarCircleDragging || undefined}
            disabled={busy || decodingAvatar}
            aria-label={hasExistingOrStagedAvatar ? t('profileAvatarAriaExisting') : t('profileAvatarAriaEmpty')}
            title={hasExistingOrStagedAvatar ? t('profileAvatarTitleExisting') : t('profileAvatarTitleEmpty')}
            onClick={() => void handleClickExistingAvatar()}
            onDragEnter={event => {
              if (!event.dataTransfer.types.includes('Files')) return;
              avatarCircleDragDepth.current += 1;
              if (!busy && !decodingAvatar) setAvatarCircleDragging(true);
            }}
            onDragOver={event => {
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = busy || decodingAvatar ? 'none' : 'copy';
            }}
            onDragLeave={() => {
              avatarCircleDragDepth.current = Math.max(0, avatarCircleDragDepth.current - 1);
              if (avatarCircleDragDepth.current === 0) setAvatarCircleDragging(false);
            }}
            onDrop={event => {
              avatarCircleDragDepth.current = 0;
              setAvatarCircleDragging(false);
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              handleAvatarDropOrPasteFiles(Array.from(event.dataTransfer.files));
            }}
          >
            {displayedAvatar ? (
              <img
                src={displayedAvatar}
                alt={t('profileAvatarAlt')}
                referrerPolicy="no-referrer"
                onError={() => { setAvatarError(t('profileAvatarDisplayErr')); }}
              />
            ) : name ? (
              <span aria-hidden="true">{[...name][0]}</span>
            ) : (
              <UserRound size={28} aria-hidden="true" />
            )}
            <span className="personal-profile-avatar-scrim" aria-hidden="true">
              {avatarCircleDragging ? (
                <Plus size={26} strokeWidth={2.4} />
              ) : hasExistingOrStagedAvatar ? (
                <Crop size={16} />
              ) : (
                <Camera size={16} />
              )}
            </span>
          </button>
        ) : displayedAvatar ? (
          <img
            src={displayedAvatar}
            alt={t('profileAvatarAlt')}
            referrerPolicy="no-referrer"
            onError={() => { setAvatarError(t('profileAvatarDisplayErr')); }}
          />
        ) : name ? (
          <span aria-hidden="true">{[...name][0]}</span>
        ) : (
          <UserRound size={28} aria-hidden="true" />
        )}
      </div>
      <div className="personal-profile-heading">
        <span className="personal-profile-eyebrow">{t('profileEyebrow')}</span>
        <h2>{name || t('profileSetNameFallback')}</h2>
        {user.email && <p>{user.email}</p>}
      </div>
      {!editing && (
        <Button variant="secondary" size="sm" scene="crisp" className="personal-profile-edit" disabled={profileLoading} onClick={startEditing}>
          <Pencil size={14} aria-hidden="true" />{t('profileEditBtn')}
        </Button>
      )}
    </div>

    {!editing && !profileLoading && hasSavedBioContent && (
      <div className="personal-profile-bio-view" aria-label={t('profileBioViewAria')}>
        <span className="personal-profile-section-eyebrow">{t('profileBioVisibilityView')}</span>
        {savedProfile?.bio.trim() && (
          <SafeMarkdown
            content={savedProfile.bio}
            compact
            headingOffset={2}
            className="personal-profile-bio-markdown"
          />
        )}
        {savedBioImages.length > 0 && (
          <div
            className="personal-profile-bio-gallery"
            role="list"
            aria-label={t('profileBioGalleryAria')}
            data-count={Math.min(savedBioImages.length, 3)}
          >
            {savedBioImages.map((imgPath, index) => {
              const url = savedBioUrls.get(imgPath);
              return (
                <button
                  key={imgPath}
                  type="button"
                  role="listitem"
                  className="personal-profile-bio-thumb"
                  aria-label={t('profileBioZoomAria', { index: index + 1 })}
                  disabled={!url}
                  onClick={() => setViewerState({ mode: 'view', imageId: imgPath })}
                >
                  {url ? (
                    <img src={url} alt={t('profileBioImageLabel', { index: index + 1 })} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="personal-profile-bio-thumb-placeholder" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    )}

    <details className="personal-profile-account-id">
      <summary>
        <KeyRound size={13} aria-hidden="true" />
        <span>{t('profileAccountIdLabel')}</span>
        <ChevronDown size={13} className="personal-profile-chevron" aria-hidden="true" />
      </summary>
      <div className="personal-profile-account-id-body">
        <code className="ui-mono">{user.id}</code>
        <Button variant="ghost" size="sm" scene="crisp" aria-label={t('profileCopyAccountIdAria')} onClick={() => void copyAccountId()}>
          <Copy size={13} aria-hidden="true" />{t('commonCopy')}
        </Button>
      </div>
      <p className="personal-profile-copy-notice" role="status">{copyNotice}</p>
    </details>

    <div className="personal-profile-language-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
      <span className="personal-profile-field-label">{t('commonLanguageLabel')}</span>
      <LanguageSwitcher compact />
    </div>

    {editing && (
      <form className="personal-profile-form" onSubmit={event => void save(event)}>
        <input
          ref={pickFile}
          type="file"
          accept="image/*,.heic,.heif"
          hidden
          disabled={busy || decodingAvatar}
          onChange={event => {
            const chosen = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (chosen) void handleChosenFile(chosen);
          }}
        />

        <div
          className="personal-profile-avatar-controls"
          data-dragging={avatarDragging || undefined}
          onPaste={handleAvatarPaste}
          onDragEnter={event => {
            if (!event.dataTransfer.types.includes('Files')) return;
            avatarDragDepth.current += 1;
            if (!busy && !decodingAvatar) setAvatarDragging(true);
          }}
          onDragOver={event => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = busy || decodingAvatar ? 'none' : 'copy';
          }}
          onDragLeave={() => {
            avatarDragDepth.current = Math.max(0, avatarDragDepth.current - 1);
            if (avatarDragDepth.current === 0) setAvatarDragging(false);
          }}
          onDrop={event => {
            avatarDragDepth.current = 0;
            setAvatarDragging(false);
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            handleAvatarDropOrPasteFiles(Array.from(event.dataTransfer.files));
          }}
        >
          <input
            type="text"
            value=""
            onChange={() => {}}
            disabled={busy || decodingAvatar}
            autoComplete="off"
            inputMode="none"
            className="personal-profile-avatar-paste-input"
            aria-label={t('profileAvatarDropAria')}
          />
          <div className="personal-profile-avatar-controls-head">
            <span className="personal-profile-field-label">{t('profileAvatarFieldLabel')}</span>
            <div className="personal-profile-avatar-toolbar">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                scene="crisp"
                disabled={busy || decodingAvatar}
                onClick={() => pickFile.current?.click()}
              >
                <Camera size={14} aria-hidden="true" />{t('profileChooseNewImage')}
              </Button>
              {hasExistingOrStagedAvatar && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  scene="crisp"
                  disabled={busy || decodingAvatar}
                  onClick={() => void handleClickExistingAvatar()}
                >
                  <Crop size={14} aria-hidden="true" />{t('profileCropCurrentAvatar')}
                </Button>
              )}
              {hasExistingOrStagedAvatar && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  scene="crisp"
                  className="personal-profile-avatar-remove"
                  disabled={busy || decodingAvatar}
                  onClick={handleRemoveAvatar}
                >
                  <Trash2 size={14} aria-hidden="true" />{t('profileRemoveAvatar')}
                </Button>
              )}
            </div>
          </div>

          {removeAvatar ? (
            <div className="personal-profile-crop-row personal-profile-crop-row--removed">
              <span>{t('profileRemoveAvatarPending')}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                scene="crisp"
                disabled={busy}
                onClick={() => setRemoveAvatar(false)}
              >
                <RotateCcw size={13} aria-hidden="true" />{t('profileUndoRemove')}
              </Button>
            </div>
          ) : file ? (
            <div className="personal-profile-crop-row">
              <span>{t('profileCroppedReady')}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                scene="crisp"
                disabled={busy || decodingAvatar}
                onClick={clearCrop}
              >
                <X size={14} aria-hidden="true" />{t('profileCancelChange')}
              </Button>
            </div>
          ) : (
            <p className="personal-profile-avatar-hint">
              {hasExistingOrStagedAvatar
                ? t('profileAvatarHintExisting')
                : t('profileAvatarHintEmpty')}
            </p>
          )}
        </div>

        <label>
          {t('profileDisplayNameLabel')}
          <input
            autoComplete="nickname"
            value={draftName}
            required
            maxLength={160}
            disabled={busy}
            onChange={event => setDraftName(event.currentTarget.value)}
            placeholder={t('profileDisplayNamePlaceholder')}
          />
        </label>

        <div
          className="personal-profile-bio-field"
          onPaste={bioInputHandlers.onPaste}
          onDragEnter={event => {
            if (!event.dataTransfer.types.includes('Files')) return;
            bioDragDepth.current += 1;
            setBioDragging(true);
          }}
          onDragOver={bioInputHandlers.onDragOver}
          onDragLeave={() => {
            bioDragDepth.current = Math.max(0, bioDragDepth.current - 1);
            if (bioDragDepth.current === 0) setBioDragging(false);
          }}
          onDrop={event => {
            bioDragDepth.current = 0;
            setBioDragging(false);
            bioInputHandlers.onDrop(event);
          }}
        >
          <div className="personal-profile-bio-label-row">
            <label htmlFor={bioInputId}>{t('profileBioLabel')}</label>
            <span className="personal-profile-bio-visibility">{t('profileBioVisibilityEdit')}</span>
            <div className="personal-profile-bio-label-tools">
              <span
                className="personal-profile-bio-counter"
                aria-live="polite"
                data-near-limit={draftBio.length >= ACCOUNT_BIO_MAX_LENGTH - 20 || undefined}
              >
                {draftBio.length}/{ACCOUNT_BIO_MAX_LENGTH}
              </span>
              <MarkdownModeToggle
                mode={bioMode}
                onModeChange={setBioMode}
                disabled={busy}
                className="personal-profile-bio-mode-toggle"
              />
            </div>
          </div>
          {bioMode === 'edit' && (
            <p className="personal-profile-bio-hint">{t('commonMarkdownHint')}</p>
          )}
          {bioMode === 'preview' ? (
            <div
              className="personal-profile-bio-preview"
              role="region"
              aria-label={t('profileBioPreviewAria')}
              data-dragging={bioDragging || undefined}
            >
              <SafeMarkdown
                content={draftBio}
                compact
                headingOffset={2}
                emptyFallback={<span className="safe-markdown__empty">{t('profileBioPreviewEmpty')}</span>}
              />
            </div>
          ) : (
            <div className="personal-profile-bio-input" data-dragging={bioDragging || undefined}>
              <textarea
                id={bioInputId}
                rows={3}
                maxLength={ACCOUNT_BIO_MAX_LENGTH}
                value={draftBio}
                disabled={busy}
                placeholder={t('profileBioPlaceholder')}
                onChange={event => {
                  bioDirtyRef.current = true;
                  setDraftBio(event.currentTarget.value);
                }}
              />
              <button
                type="button"
                className="personal-profile-bio-upload"
                aria-label={t('profileBioAddImageAria')}
                title={t('profileBioAddImageTitle', { count: draftBioItems.length, max: ACCOUNT_BIO_MAX_IMAGES })}
                disabled={busy || draftBioItems.length >= ACCOUNT_BIO_MAX_IMAGES}
                onClick={() => bioFileInput.current?.click()}
              >
                <ImagePlus size={15} aria-hidden="true" />
              </button>
              <input
                ref={bioFileInput}
                type="file"
                accept="image/*,.heic,.heif"
                multiple
                hidden
                disabled={busy}
                onChange={event => {
                  handleAddBioImages(Array.from(event.currentTarget.files ?? []));
                  event.currentTarget.value = '';
                }}
              />
            </div>
          )}
          {draftBioItems.length > 0 && (
            <div className="personal-profile-bio-thumbs" role="list" aria-label={t('profileBioSelectedThumbsAria')}>
              {draftBioItems.map((item, index) => {
                const url = item.kind === 'local' ? item.previewUrl : savedBioUrls.get(item.path);
                return (
                  <div key={item.id} className="personal-profile-bio-thumb-item" role="listitem">
                    <button
                      type="button"
                      className="personal-profile-bio-thumb-preview"
                      aria-label={t('profileBioPreviewThumbAria', { index: index + 1 })}
                      disabled={!url}
                      onClick={() => setViewerState({ mode: 'edit', imageId: item.id })}
                    >
                      {url ? (
                        <img src={url} alt={t('profileBioThumbAlt', { index: index + 1 })} referrerPolicy="no-referrer" />
                      ) : (
                        <span className="personal-profile-bio-thumb-placeholder" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="personal-profile-bio-thumb-remove"
                      aria-label={t('profileBioRemoveThumbAria', { index: index + 1 })}
                      disabled={busy}
                      onClick={() => handleRemoveBioImage(item.id)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="personal-profile-actions">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            scene="crisp"
            loading={busy}
            disabled={busy || decodingAvatar || cropOpen || !draftName.trim()}
          >
            {!busy && <Check size={14} aria-hidden="true" />}
            {busy ? t('commonSaving') : t('profileSaveBtn')}
          </Button>
          <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={cancel}>
            <X size={14} aria-hidden="true" />{t('commonCancel')}
          </Button>
        </div>
      </form>
    )}

    <AvatarCropDialog
      open={cropOpen}
      source={pendingCropSource}
      initialState={pendingInitialCrop}
      onOpenChange={next => {
        if (!next) closePendingCrop();
      }}
      onConfirm={handleCropConfirm}
    />

    {viewerState && activeViewerEntries.length > 0 && (
      <FieldImageViewer
        entries={activeViewerEntries}
        initialImageId={viewerState.imageId}
        onClose={() => setViewerState(null)}
      />
    )}

    {error && <p className="personal-profile-error" role="alert">{error}</p>}
    {avatarError && (
      <div className="personal-profile-image-error" role="status">
        <span>{avatarError}</span>
        {!file && !removeAvatar && (
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setAvatarRetry(value => value + 1)}>
            {t('commonRetry')}
          </Button>
        )}
      </div>
    )}
    {notice && <p className="personal-profile-notice" role="status"><Check size={14} aria-hidden="true" />{notice}</p>}
  </section>;
}
