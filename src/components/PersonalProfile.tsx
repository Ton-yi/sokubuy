import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { Camera, Check, ChevronDown, Copy, KeyRound, Pencil, UserRound, X } from 'lucide-react';
import { accountAvatarPath, prepareAccountAvatar, accountDisplayName, checkAccountAvatar, loadAccountAvatar,
  saveAccountProfile, uploadAccountAvatar } from '../lib/account-profile.ts';
import { validateUploadImageInput } from '../lib/upload-image.ts';
import { operationId } from '../lib/id.ts';
import { cloudConfig } from '../lib/supabase.ts';
import { normalizeAccessDisplayName } from '../lib/access-passphrases.ts';
import { Button } from '../ui/index.ts';
import './personal-profile.css';

export type PersonalProfileProps = {
  client: SupabaseClient;
  user: User;
  onUpdated: (user: User) => void;
  onBusyChange?: (busy: boolean) => void;
  onEditChange?: (editing: boolean) => void;
};

export default function PersonalProfile(props: PersonalProfileProps) {
  return <ProfileContent key={props.user.id} {...props} />;
}

function ProfileContent({ client, user, onUpdated, onBusyChange, onEditChange }: PersonalProfileProps) {
  const name = accountDisplayName(user);
  const path = accountAvatarPath(user);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(name);
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<string>();
  const [avatar, setAvatar] = useState<string>();
  const [avatarError, setAvatarError] = useState('');
  const [avatarRetry, setAvatarRetry] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copyNotice, setCopyNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  const attempt = useRef<{ source: File; prepared: File; path: string; uploaded: boolean } | undefined>(undefined);
  const pickFile = useRef<HTMLInputElement>(null);
  const callbacks = useRef({ onBusyChange, onEditChange });
  callbacks.current = { onBusyChange, onEditChange };

  useEffect(() => {
    if (!editing) setDraftName(name);
  }, [name, editing]);

  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    setAvatar(undefined);
    setAvatarError('');
    if (path) void loadAccountAvatar(client, user, controller.signal).then(blob => {
      if (!blob || controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setAvatar(url);
    }).catch(cause => { if (!controller.signal.aborted) setAvatarError(cause instanceof Error ? cause.message : '头像暂时无法读取。'); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [client, user.id, path, avatarRetry]);

  useEffect(() => {
    if (!file) { setPreview(undefined); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      if (session?.user.id !== user.id) active.current?.abort();
    });
    return () => {
      data.subscription.unsubscribe();
      active.current?.abort();
      callbacks.current.onBusyChange?.(false);
      callbacks.current.onEditChange?.(false);
    };
  }, [client, user.id]);

  function changeEditing(value: boolean) {
    setEditing(value);
    callbacks.current.onEditChange?.(value);
  }

  function cancel() {
    if (active.current) return;
    changeEditing(false); setFile(undefined); setError(''); setAvatarError(''); setDraftName(name); attempt.current = undefined;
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
    if (active.current || cloudConfig.status !== 'configured') return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError(''); setNotice(''); callbacks.current.onBusyChange?.(true);
    try {
      const displayName = normalizeAccessDisplayName(draftName);
      let avatarPath: string | undefined;
      if (file) {
        if (attempt.current?.source !== file) {
          const prepared = await prepareAccountAvatar(file, controller.signal);
          attempt.current = { source: file, prepared, path: `${user.id}/${operationId()}.${checkAccountAvatar(prepared)}`, uploaded: false };
        }
        const pending = attempt.current;
        if (!pending.uploaded) {
          await uploadAccountAvatar(client, user.id, pending.prepared, pending.path, controller.signal);
          pending.uploaded = true;
        }
        avatarPath = pending.path;
      }
      const saved = await saveAccountProfile(client, cloudConfig, user.id, { displayName, avatarPath }, controller.signal);
      if (controller.signal.aborted) return;
      onUpdated(saved);
      changeEditing(false); setFile(undefined); attempt.current = undefined;
      setNotice('个人资料已保存。');
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法保存，请重试。');
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setBusy(false); callbacks.current.onBusyChange?.(false);
      }
    }
  }

  const displayedAvatar = preview ?? avatar;
  return <section className="personal-profile" aria-label="个人档案" aria-busy={busy}>
    <div className="personal-profile-identity">
      <div className="personal-profile-avatar">
        {displayedAvatar ? <img src={displayedAvatar} alt="我的头像" onError={() => { setAvatarError('图片暂时无法显示，请选择其他图片。'); }} />
          : name ? <span aria-hidden="true">{[...name][0]}</span> : <UserRound size={28} aria-hidden="true" />}
        {editing && <button type="button" className="personal-profile-avatar-edit" aria-label="更换头像" disabled={busy}
          onClick={() => pickFile.current?.click()}><Camera size={15} aria-hidden="true" /></button>}
      </div>
      <div className="personal-profile-heading">
        <span className="personal-profile-eyebrow">个人档案</span>
        <h2>{name || '设置你的名称'}</h2>
        {user.email && <p>{user.email}</p>}
      </div>
      {!editing && <Button variant="secondary" size="sm" scene="crisp" className="personal-profile-edit"
        onClick={() => { changeEditing(true); setNotice(''); }}>
        <Pencil size={14} aria-hidden="true" />编辑资料
      </Button>}
    </div>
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
    {editing && <form className="personal-profile-form" onSubmit={event => void save(event)}>
      <label>显示名称<input autoComplete="nickname" value={draftName} required maxLength={160} disabled={busy}
        onChange={event => setDraftName(event.currentTarget.value)} placeholder="填写你的名称" /></label>
      <div className="personal-profile-photo-row">
        <Button variant="tonal" size="sm" scene="crisp" disabled={busy} onClick={() => pickFile.current?.click()}>
          <Camera size={14} aria-hidden="true" />{file ? '重新选择头像' : '选择头像'}
        </Button>
        <span>{file ? '新头像将在保存后生效' : '上传时自动压缩至最长边 320 像素'}</span>
      </div>
      <input ref={pickFile} type="file" accept="image/*,.heic,.heif" hidden disabled={busy} onChange={event => {
        const chosen = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!chosen) return;
        try { validateUploadImageInput(chosen); setFile(chosen); setError(''); setAvatarError(''); attempt.current = undefined; }
        catch (cause) { setError(cause instanceof Error ? cause.message : '无法选择这张图片。'); }
      }} />
      <div className="personal-profile-actions">
        <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy} disabled={busy || !draftName.trim()}>
          {!busy && <Check size={14} aria-hidden="true" />}{busy ? '正在保存…' : '保存资料'}
        </Button>
        <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={cancel}>
          <X size={14} aria-hidden="true" />取消
        </Button>
      </div>
    </form>}
    {error && <p className="personal-profile-error" role="alert">{error}</p>}
    {avatarError && <div className="personal-profile-image-error" role="status">
      <span>{avatarError}</span>
      {!file && <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setAvatarRetry(value => value + 1)}>重试</Button>}
    </div>}
    {notice && <p className="personal-profile-notice" role="status"><Check size={14} aria-hidden="true" />{notice}</p>}
  </section>;
}
