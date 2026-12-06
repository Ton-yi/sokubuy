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
import { SAFE_MARKDOWN_SYNTAX_HINT } from '../lib/safe-markdown.ts';
import { Button } from '../ui/index.ts';
import AvatarCropDialog from './AvatarCropDialog.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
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
          setAvatarError(cause instanceof Error ? cause.message : '头像暂时无法读取。');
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
      setError(cause instanceof Error ? cause.message : '无法读取这张图片，请重试。');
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
      setError('请一次添加一张头像图片。');
      return;
    }
    const [chosen] = files;
    if (!chosen || !acceptsUploadImageType(chosen.type)) {
      setError('请选择、拖入或粘贴图片。');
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
          setError(cause instanceof Error ? cause.message : '当前头像暂时无法载入裁切，请重试或选择新图片。');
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
          setError('当前外部头像受跨域限制无法直接裁切，请点击「选择新图片」或拖入、粘贴本地图片。');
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
      setError(`个人简介最多可附带 ${ACCOUNT_BIO_MAX_IMAGES} 张图片。`);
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
        if (!firstError) firstError = cause instanceof Error ? cause.message : '请选择有效的图片文件。';
      }
    }
    if (nextItems.length) {
      bioDirtyRef.current = true;
      setDraftBioItems(prev => [...prev, ...nextItems]);
    }
    if (files.length > remaining) {
      setError(`简介附图已达上限（最多 ${ACCOUNT_BIO_MAX_IMAGES} 张），超出部分未添加。`);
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
      setCopyNotice('已复制账号 ID。');
    } catch {
      setCopyNotice('可选中或长按账号 ID 复制。');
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
          throw new Error('暂时无法核对原有个人简介，请稍后重试。');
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
      setNotice('个人资料已保存。');
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '暂时无法保存，请重试。');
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

  const viewBioViewerEntries = useMemo<ImageViewerEntry[]>(() => savedBioImages.map((imgPath, index) => ({
    id: imgPath,
    label: `个人简介图片 ${index + 1}`,
    alt: `个人简介图片 ${index + 1}`,
    url: savedBioUrls.get(imgPath),
  })), [savedBioImages, savedBioUrls]);

  const editBioViewerEntries = useMemo<ImageViewerEntry[]>(() => draftBioItems.map((item, index) => ({
    id: item.id,
    label: `简介附图 ${index + 1}`,
    alt: `简介附图 ${index + 1}`,
    url: item.kind === 'local' ? item.previewUrl : savedBioUrls.get(item.path),
  })), [draftBioItems, savedBioUrls]);

  const activeViewerEntries = viewerState?.mode === 'edit' ? editBioViewerEntries : viewBioViewerEntries;

  return <section className="personal-profile" aria-label="个人档案" aria-busy={busy || decodingAvatar}>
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
            aria-label={hasExistingOrStagedAvatar ? '点击重新裁切现有头像，或拖入图片更换头像' : '点击选择或拖入头像图片'}
            title={hasExistingOrStagedAvatar ? '点击重新裁切头像，或拖入新图片上传' : '选择或拖入头像图片'}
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
                alt="我的头像"
                referrerPolicy="no-referrer"
                onError={() => { setAvatarError('图片暂时无法显示，请选择其他图片。'); }}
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
            alt="我的头像"
            referrerPolicy="no-referrer"
            onError={() => { setAvatarError('图片暂时无法显示，请选择其他图片。'); }}
          />
        ) : name ? (
          <span aria-hidden="true">{[...name][0]}</span>
        ) : (
          <UserRound size={28} aria-hidden="true" />
        )}
      </div>
      <div className="personal-profile-heading">
        <span className="personal-profile-eyebrow">个人档案</span>
        <h2>{name || '设置你的名称'}</h2>
        {user.email && <p>{user.email}</p>}
      </div>
      {!editing && (
        <Button variant="secondary" size="sm" scene="crisp" className="personal-profile-edit" disabled={profileLoading} onClick={startEditing}>
          <Pencil size={14} aria-hidden="true" />编辑资料
        </Button>
      )}
    </div>

    {!editing && !profileLoading && hasSavedBioContent && (
      <div className="personal-profile-bio-view" aria-label="个人简介">
        <span className="personal-profile-section-eyebrow">个人简介 · 仅团队与活动内部成员可见</span>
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
            aria-label="个人简介附图"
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
                  aria-label={`放大查看个人简介图片 ${index + 1}`}
                  disabled={!url}
                  onClick={() => setViewerState({ mode: 'view', imageId: imgPath })}
                >
                  {url ? (
                    <img src={url} alt={`个人简介图片 ${index + 1}`} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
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
        <span>账号 ID</span>
        <ChevronDown size={13} className="personal-profile-chevron" aria-hidden="true" />
      </summary>
      <div className="personal-profile-account-id-body">
        <code className="ui-mono">{user.id}</code>
        <Button variant="ghost" size="sm" scene="crisp" aria-label="复制账号 ID" onClick={() => void copyAccountId()}>
          <Copy size={13} aria-hidden="true" />复制
        </Button>
      </div>
      <p className="personal-profile-copy-notice" role="status">{copyNotice}</p>
    </details>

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
            aria-label="头像上传区：支持拖拽或粘贴剪贴板图片"
          />
          <div className="personal-profile-avatar-controls-head">
            <span className="personal-profile-field-label">头像</span>
            <div className="personal-profile-avatar-toolbar">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                scene="crisp"
                disabled={busy || decodingAvatar}
                onClick={() => pickFile.current?.click()}
              >
                <Camera size={14} aria-hidden="true" />选择新图片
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
                  <Crop size={14} aria-hidden="true" />裁切当前头像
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
                  <Trash2 size={14} aria-hidden="true" />移除头像
                </Button>
              )}
            </div>
          </div>

          {removeAvatar ? (
            <div className="personal-profile-crop-row personal-profile-crop-row--removed">
              <span>保存后将移除当前头像并恢复首字母圆徽。</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                scene="crisp"
                disabled={busy}
                onClick={() => setRemoveAvatar(false)}
              >
                <RotateCcw size={13} aria-hidden="true" />撤销移除
              </Button>
            </div>
          ) : file ? (
            <div className="personal-profile-crop-row">
              <span>已裁切 1:1 头像，点击上方头像可再次微调选框。</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                scene="crisp"
                disabled={busy || decodingAvatar}
                onClick={clearCrop}
              >
                <X size={14} aria-hidden="true" />取消更改
              </Button>
            </div>
          ) : (
            <p className="personal-profile-avatar-hint">
              {hasExistingOrStagedAvatar
                ? '点击上方头像可直接重新裁切 1:1 选框；可点击此处粘贴（Ctrl/⌘+V）或拖入新图片上传。'
                : '可点击此处粘贴（Ctrl/⌘+V）、拖入或选择图片，经 1:1 裁切后自动压缩至 320 像素。'}
            </p>
          )}
        </div>

        <label>
          显示名称
          <input
            autoComplete="nickname"
            value={draftName}
            required
            maxLength={160}
            disabled={busy}
            onChange={event => setDraftName(event.currentTarget.value)}
            placeholder="填写你的名称"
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
            <label htmlFor={bioInputId}>个人简介</label>
            <span className="personal-profile-bio-visibility">仅本人及同团队／同活动内部成员可见</span>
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
            <p className="personal-profile-bio-hint">{SAFE_MARKDOWN_SYNTAX_HINT}</p>
          )}
          {bioMode === 'preview' ? (
            <div
              className="personal-profile-bio-preview"
              role="region"
              aria-label="个人简介预览"
              data-dragging={bioDragging || undefined}
            >
              <SafeMarkdown
                content={draftBio}
                compact
                headingOffset={2}
                emptyFallback={<span className="safe-markdown__empty">暂无可预览的个人简介内容</span>}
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
                placeholder="可填写跑摊习惯、常驻区域或联系说明（支持拖拽或粘贴图片）"
                onChange={event => {
                  bioDirtyRef.current = true;
                  setDraftBio(event.currentTarget.value);
                }}
              />
              <button
                type="button"
                className="personal-profile-bio-upload"
                aria-label="添加简介图片"
                title={`添加简介图片（${draftBioItems.length}/${ACCOUNT_BIO_MAX_IMAGES}）`}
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
            <div className="personal-profile-bio-thumbs" role="list" aria-label="已选简介附图">
              {draftBioItems.map((item, index) => {
                const url = item.kind === 'local' ? item.previewUrl : savedBioUrls.get(item.path);
                return (
                  <div key={item.id} className="personal-profile-bio-thumb-item" role="listitem">
                    <button
                      type="button"
                      className="personal-profile-bio-thumb-preview"
                      aria-label={`预览简介图片 ${index + 1}`}
                      disabled={!url}
                      onClick={() => setViewerState({ mode: 'edit', imageId: item.id })}
                    >
                      {url ? (
                        <img src={url} alt={`简介图片 ${index + 1}`} referrerPolicy="no-referrer" />
                      ) : (
                        <span className="personal-profile-bio-thumb-placeholder" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="personal-profile-bio-thumb-remove"
                      aria-label={`移除简介图片 ${index + 1}`}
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
            {busy ? '正在保存…' : '保存资料'}
          </Button>
          <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={cancel}>
            <X size={14} aria-hidden="true" />取消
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
            重试
          </Button>
        )}
      </div>
    )}
    {notice && <p className="personal-profile-notice" role="status"><Check size={14} aria-hidden="true" />{notice}</p>}
  </section>;
}
