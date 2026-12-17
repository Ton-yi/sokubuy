import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, Check, RefreshCw, RotateCcw } from 'lucide-react';
import type { AccessSettingsDraftCache } from '../../lib/access-passphrases.ts';
import { decodeEventBannerSource, type DecodedEventBannerSource } from '../../lib/event-banner.ts';
import type { TeamCreateAttempt } from '../../lib/team-attempt.ts';
import {
  describeTeamEditorError, draftFromTeamProfile, emptyTeamEditorDraft, getTeamEditorTabs, isTeamEditorDraftDirty,
  isTeamEditorTabId, isTeamProfileConflict, resolveTeamUiPermissions, shouldBlockEditorClose, toSaveTeamProfileInput,
  type TeamEditorDraft, type TeamEditorMode, type TeamEditorTabId,
} from '../../lib/team-editor-flow.ts';
import { loadTeamProfile, saveTeamProfile, TEAM_BIO_MAX, validateTeamProfileDraft, type TeamProfile } from '../../lib/team-profile.ts';
import { useTeamAssets } from '../../lib/useTeamAssets.ts';
import type { TeamRow } from '../../lib/workspace-selection.ts';
import {
  Button, Dialog, DialogCompactHeader, DialogContent, DialogDescription, DialogScrollBody, DialogStickyFooter,
  DialogTabsBar, DialogTitle, Tabs, TabsContent, TabsList, TabsTrigger,
} from '../../ui/index.ts';
import { AccessSettingsEditor } from '../AccessSettingsEditor.tsx';
import { MarkdownModeToggle, SafeMarkdown, type MarkdownEditorMode } from '../SafeMarkdown.tsx';
import TeamBannerTab, { TEAM_BANNER_ACCEPT } from './TeamBannerTab.tsx';
import TeamBasicTab from './TeamBasicTab.tsx';
import { TeamGalleryEditor } from './TeamGalleryEditor.tsx';
import { isCreateProfileDraftValid, readPendingTeamAttempt, submitTeamCreate } from './team-create-submit.ts';
import { useObjectUrl } from './useObjectUrls.ts';
import '../access-passphrases.css';
import './team-editor.css';

const DualAspectBannerCropDialog = lazy(() => import('../directory/DualAspectBannerCropDialog.tsx'));
const BANNER_SOURCE_MAX_BYTES = 25 * 1024 * 1024;

export interface TeamEditorDrawerProps {
  open: boolean;
  mode: TeamEditorMode;
  client: SupabaseClient;
  userId: string;
  /** Required in `edit` mode. */
  team?: TeamRow | null | undefined;
  initialTab?: TeamEditorTabId | undefined;
  defaultDisplayName?: string | undefined;
  /** Shared with the team members page so unsaved passphrase drafts survive navigation. */
  accessSettingsDraftCache: AccessSettingsDraftCache;
  /** Unverified create attempt restored by the page; reused so the server sees the same operation. */
  pendingAttempt?: TeamCreateAttempt | null | undefined;
  onOpenChange: (open: boolean) => void;
  onCreated?: ((result: { teamId: string; duplicate: boolean; profileSaved: boolean }) => void) | undefined;
  onSaved?: ((profile: TeamProfile) => void) | undefined;
  onPassphraseSaved?: (() => void) | undefined;
  onAccessDraftChange?: ((dirty: boolean) => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
}

export default function TeamEditorDrawer(props: TeamEditorDrawerProps) {
  if (!props.open || (props.mode === 'edit' && !props.team)) return null;
  return <TeamEditorSession key={`${props.mode}:${props.userId}:${props.team?.id ?? 'new'}`} {...props} />;
}

type CropRequest = { mode: 'new'; source: DecodedEventBannerSource } | { mode: 'recrop' };

function TeamEditorSession({
  mode, client, userId, team, initialTab, defaultDisplayName = '', accessSettingsDraftCache, pendingAttempt,
  onOpenChange, onCreated, onSaved, onPassphraseSaved, onAccessDraftChange, onBusyChange,
}: TeamEditorDrawerProps) {
  const permissions = team ? resolveTeamUiPermissions(team) : null;
  const tabs = useMemo(() => getTeamEditorTabs(mode).filter(tab => tab.id !== 'passphrase' || permissions?.canEditPassphrase),
    [mode, permissions?.canEditPassphrase]);
  const [tab, setTab] = useState<TeamEditorTabId>(() => tabs.some(item => item.id === initialTab) ? initialTab! : 'basic');
  const [attempt, setAttempt] = useState<TeamCreateAttempt | null>(() =>
    mode === 'create' ? pendingAttempt ?? readPendingTeamAttempt(userId) : null);
  const [baseline, setBaseline] = useState<TeamEditorDraft>(() => emptyTeamEditorDraft('', defaultDisplayName));
  const [draft, setDraft] = useState<TeamEditorDraft>(() => attempt
    ? emptyTeamEditorDraft(attempt.input.teamName, attempt.input.displayName) : emptyTeamEditorDraft('', defaultDisplayName));
  const [profile, setProfile] = useState<TeamProfile>();
  const [loading, setLoading] = useState(mode === 'edit');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(attempt ? '已恢复上次尚未核对的团队创建进度。重试会核对上次提交，不会重复建立同名团队。' : '');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [created, setCreated] = useState<{ teamId: string; duplicate: boolean } | null>(null);
  const [passphraseDirty, setPassphraseDirty] = useState(false);
  const [accessBusy, setAccessBusy] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [bioMode, setBioMode] = useState<MarkdownEditorMode>('edit');
  const [crop, setCrop] = useState<CropRequest | null>(null);
  const [decoding, setDecoding] = useState(false);
  const [bannerError, setBannerError] = useState('');
  const controller = useRef(new AbortController());
  const decodeTicket = useRef(0);
  const callbacks = useRef({ onBusyChange, onAccessDraftChange });
  callbacks.current = { onBusyChange, onAccessDraftChange };
  const cropRef = useRef(crop);
  cropRef.current = crop;

  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => {
      current.abort(); decodeTicket.current += 1; callbacks.current.onBusyChange?.(false);
      if (cropRef.current?.mode === 'new') cropRef.current.source.release();
    };
  }, []);
  const busy = saving || accessBusy || decoding;
  useEffect(() => { callbacks.current.onBusyChange?.(busy); }, [busy]);

  // Keyed by id: a background workspace refresh hands over a new TeamRow object but must not wipe the draft.
  const teamId = team?.id;
  useEffect(() => {
    if (mode !== 'edit' || !teamId) return;
    const request = new AbortController();
    setLoading(true); setError('');
    loadTeamProfile(client, userId, teamId, request.signal).then(next => {
      if (request.signal.aborted) return;
      const base = draftFromTeamProfile(next);
      setConflict(false); setProfile(next); setBaseline(base); setDraft(base);
    }).catch(cause => {
      if (!request.signal.aborted) setError(describeTeamEditorError(cause, '团队档案暂时无法读取。'));
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [mode, client, userId, teamId, reload]);

  const remotePaths = useMemo(() => profile ? [profile.iconPath, profile.bannerPath, ...profile.gallery.map(item => item.path)] : [], [profile]);
  const signed = useTeamAssets(client, userId, remotePaths);
  const localIcon = useObjectUrl(draft.iconFile);
  const localBanner = useObjectUrl(draft.bannerFile);
  const iconUrl = draft.iconFile ? localIcon : draft.iconPath ? signed.get(draft.iconPath) : undefined;
  const bannerUrl = draft.bannerFile ? localBanner : draft.bannerPath ? signed.get(draft.bannerPath) : undefined;
  const profileDirty = isTeamEditorDraftDirty(draft, baseline);
  const locked = saving || (mode === 'edit' && (loading || !profile));
  const identityLocked = mode === 'create' && (Boolean(attempt) || Boolean(created));

  const patch = useCallback((next: Partial<TeamEditorDraft>) => {
    setDraft(current => ({ ...current, ...next }));
    setNotice(''); setConfirmClose(false);
  }, []);

  function handlePassphraseDraft(dirty: boolean) {
    setPassphraseDirty(dirty);
    callbacks.current.onAccessDraftChange?.(dirty);
    if (!dirty) setConfirmClose(false);
  }

  function requestClose() {
    if (saving || decoding || accessBusy) return;
    if (crop) return;
    if (shouldBlockEditorClose({ profileDirty: profileDirty || Boolean(created), passphraseDirty })) { setConfirmClose(true); return; }
    onOpenChange(false);
  }

  function discardAndClose() {
    if (passphraseDirty && team) accessSettingsDraftCache.remove(userId, team.id, null);
    callbacks.current.onAccessDraftChange?.(false);
    if (created) onCreated?.({ ...created, profileSaved: false });
    onOpenChange(false);
  }

  async function saveEdit() {
    if (!team || !profile || saving) return;
    if (!draft.name.trim()) { setError('请填写团队名称。'); setTab('basic'); return; }
    const input = toSaveTeamProfileInput(draft, team.id, profile.revision, draft.name.trim() !== profile.teamName);
    if (!validateTeamProfileDraft(input).ok) { setError('团队档案有字段超出限制，请核对后重试。'); return; }
    setSaving(true); setError(''); setNotice(''); setConflict(false);
    try {
      const result = await saveTeamProfile(client, userId, input, controller.current.signal);
      const base = draftFromTeamProfile(result.profile);
      setProfile(result.profile); setBaseline(base); setDraft(base);
      setNotice('团队档案已保存。');
      onSaved?.(result.profile);
    } catch (cause) {
      if (controller.current.signal.aborted) return;
      setConflict(isTeamProfileConflict(cause));
      setError(isTeamProfileConflict(cause) ? '团队档案已被其他成员更新。请重新读取最新档案后再修改。'
        : describeTeamEditorError(cause, '团队档案尚未确认保存，请重试。'));
    } finally {
      if (!controller.current.signal.aborted) setSaving(false);
    }
  }

  async function saveCreate() {
    if (saving) return;
    if (!isCreateProfileDraftValid(draft)) { setError('团队档案有字段超出限制，请核对后重试。'); return; }
    setSaving(true); setError(''); setNotice('');
    try {
      const outcome = await submitTeamCreate({ client, userId, draft, attempt, created, signal: controller.current.signal });
      if (controller.current.signal.aborted) return;
      if (outcome.kind === 'restored') {
        setAttempt(outcome.attempt);
        patch({ name: outcome.attempt.input.teamName, displayName: outcome.attempt.input.displayName });
        setError(outcome.message);
      } else if (outcome.kind === 'blocked') {
        setError(outcome.message);
      } else if (outcome.kind === 'create_failed') {
        setAttempt(outcome.attempt); setError(outcome.message);
      } else if (outcome.kind === 'profile_failed') {
        setAttempt(null); setCreated({ teamId: outcome.teamId, duplicate: outcome.duplicate }); setError(outcome.message);
      } else {
        setAttempt(null);
        callbacks.current.onAccessDraftChange?.(false);
        onCreated?.({ teamId: outcome.teamId, duplicate: outcome.duplicate, profileSaved: outcome.profileSaved });
        onOpenChange(false);
      }
    } finally {
      if (!controller.current.signal.aborted) setSaving(false);
    }
  }

  async function pickBanner(file: File) {
    if (!TEAM_BANNER_ACCEPT.split(',').includes(file.type)) { setBannerError('请选择 JPG、PNG 或 WebP 格式的图片。'); return; }
    if (file.size > BANNER_SOURCE_MAX_BYTES) { setBannerError('图片超过 25 MB，请先压缩或更换图片。'); return; }
    const ticket = ++decodeTicket.current;
    setDecoding(true); setBannerError('');
    try {
      const source = await decodeEventBannerSource(file);
      if (ticket !== decodeTicket.current) { source.release(); return; }
      setCrop({ mode: 'new', source });
    } catch (cause) {
      if (ticket === decodeTicket.current) setBannerError(describeTeamEditorError(cause, '无法读取所选图片。'));
    } finally {
      if (ticket === decodeTicket.current) setDecoding(false);
    }
  }

  function closeCrop() {
    setCrop(current => { if (current?.mode === 'new') current.source.release(); return null; });
  }

  const title = mode === 'create' ? '创建团队' : `编辑团队 · ${profile?.teamName ?? team?.name ?? ''}`;
  const primaryLabel = mode === 'edit' ? (saving ? '正在保存…' : '保存团队档案')
    : created ? (saving ? '正在保存档案…' : '仅重试保存团队档案')
      : saving ? '正在创建…' : attempt ? '核对上次创建' : '建立团队';

  return (
    <Dialog open onOpenChange={next => { if (!next) requestClose(); }}>
      <DialogContent size="xl" scrollable fixedHeight className="team-editor-popup" closeLabel="关闭团队编辑">
        <DialogCompactHeader className="team-editor-head">
          <DialogTitle className="team-editor-head-title">{title}</DialogTitle>
          <DialogDescription>
            {mode === 'create' ? '先建立团队，再补充品牌档案；图片在点击保存时才统一上传。' : '修改会在保存后同步到团队主页与「我的团队」卡片。'}
          </DialogDescription>
        </DialogCompactHeader>

        <Tabs value={tab} onValueChange={next => { if (isTeamEditorTabId(next)) setTab(next); }} className="flex min-h-0 flex-1 flex-col">
          <DialogTabsBar hideScrollbar className="team-editor-tabs">
            <TabsList variant="underline" className="border-b-0 flex-nowrap" aria-label="团队编辑分页">
              {tabs.map(item => (
                <TabsTrigger key={item.id} value={item.id}>
                  {item.label}
                  {item.id === 'passphrase' && passphraseDirty ? <span className="team-editor-tab-dot" aria-label="有未保存的修改" /> : null}
                </TabsTrigger>
              ))}
            </TabsList>
          </DialogTabsBar>

          <DialogScrollBody hideScrollbar>
            {error ? (
              <p className="team-notice" data-tone="error" role="alert" style={{ marginBottom: 12 }}>
                <AlertTriangle size={14} aria-hidden="true" /><span>{error}</span>
              </p>
            ) : null}
            {notice ? <p className="team-notice" data-tone="ok" role="status" style={{ marginBottom: 12 }}><Check size={14} aria-hidden="true" />{notice}</p> : null}
            {mode === 'edit' && loading ? <p className="team-placeholder">正在读取团队档案…</p> : null}

            <TabsContent keepMounted value="basic" className="mt-0">
              <TeamBasicTab mode={mode} draft={draft} iconUrl={iconUrl} bannerUrl={bannerUrl} disabled={locked}
                identityLocked={identityLocked} onPatch={patch} />
            </TabsContent>
            <TabsContent keepMounted value="bio" className="mt-0">
              <div className="team-editor-stack">
                <div className="team-inline">
                  <MarkdownModeToggle mode={bioMode} onModeChange={setBioMode} hint />
                  <span className="team-field-count ui-num" data-over={[...draft.bioMarkdown].length > TEAM_BIO_MAX ? 'true' : 'false'}>
                    {`${[...draft.bioMarkdown].length} / ${TEAM_BIO_MAX}`}
                  </span>
                </div>
                {bioMode === 'edit' ? (
                  <textarea className="team-input team-bio-input" value={draft.bioMarkdown} disabled={locked} aria-label="团队介绍（Markdown）"
                    placeholder={'## 跑摊说明\n- 集合时间与地点\n- 分工与联络方式'}
                    onChange={event => patch({ bioMarkdown: [...event.currentTarget.value].slice(0, TEAM_BIO_MAX).join('') })} />
                ) : (
                  <div className="team-bio-preview">
                    <SafeMarkdown content={draft.bioMarkdown} headingOffset={1}
                      emptyFallback={<p className="team-placeholder">还没有团队介绍。</p>} />
                  </div>
                )}
              </div>
            </TabsContent>
            <TabsContent keepMounted value="gallery" className="mt-0">
              <TeamGalleryEditor items={draft.gallery} assetUrls={signed} disabled={locked} onChange={gallery => patch({ gallery })} />
            </TabsContent>
            <TabsContent keepMounted value="banner" className="mt-0">
              <TeamBannerTab draft={draft} bannerUrl={bannerUrl} decoding={decoding} error={bannerError} disabled={locked}
                onPickFile={file => { void pickBanner(file); }}
                onRecrop={() => { if (bannerUrl) setCrop({ mode: 'recrop' }); }}
                onReset={() => patch({ bannerFile: null, bannerPath: null, bannerCrop: null })} />
            </TabsContent>
            {mode === 'edit' && team && permissions?.canEditPassphrase ? (
              <TabsContent keepMounted value="passphrase" className="mt-0">
                <p className="team-passphrase-intro">团队合言葉用于正式成员加入团队，在本页单独保存；未保存的输入在切换分页或离开页面后仍会保留。</p>
                <AccessSettingsEditor client={client} userId={userId} teamId={team.id} eventId={null}
                  name={profile?.teamName ?? team.name} disabled={saving} draftCache={accessSettingsDraftCache} embedded
                  onBusyChange={setAccessBusy} onDraftChange={handlePassphraseDraft}
                  onSaved={() => { setNotice('团队合言葉已保存。'); onPassphraseSaved?.(); }} />
              </TabsContent>
            ) : null}
          </DialogScrollBody>
        </Tabs>

        <DialogStickyFooter>
          {confirmClose ? (
            <div className="team-editor-confirm" role="group" aria-label="确认关闭团队编辑">
              <span>{created ? '团队已建立，但团队档案尚未保存。关闭后可稍后在团队主页继续编辑。'
                : `有未保存的修改（${[profileDirty && '团队档案', passphraseDirty && '团队合言葉'].filter(Boolean).join('、')}），关闭后将丢失。`}</span>
              <Button variant="ghost" size="sm" scene="crisp" onClick={() => setConfirmClose(false)}>继续编辑</Button>
              <Button variant="danger" size="sm" scene="crisp" onClick={discardAndClose}>{created ? '稍后再编辑' : '放弃修改并关闭'}</Button>
            </div>
          ) : <>
            <span className="team-editor-footer-note">
              {tab === 'passphrase' ? '合言葉使用上方的独立保存按钮。' : profileDirty ? '有未保存的修改' : mode === 'edit' ? '没有未保存的修改' : ''}
            </span>
            {conflict || (mode === 'edit' && !loading && !profile) ? (
              <Button variant="secondary" size="sm" scene="crisp" disabled={saving || loading} onClick={() => setReload(v => v + 1)}>
                <RefreshCw size={13} aria-hidden="true" />{conflict ? '重新读取最新档案' : '重试读取'}
              </Button>
            ) : null}
            {created ? (
              <Button variant="ghost" size="sm" scene="crisp" disabled={saving} onClick={discardAndClose}>
                <RotateCcw size={13} aria-hidden="true" />稍后再编辑
              </Button>
            ) : (
              <Button variant="ghost" size="sm" scene="crisp" disabled={saving || decoding || accessBusy} onClick={requestClose}>取消</Button>
            )}
            <Button variant="primary" size="sm" scene="crisp" loading={saving}
              disabled={locked || decoding || (mode === 'edit' && (!profileDirty || conflict))}
              onClick={() => { void (mode === 'edit' ? saveEdit() : saveCreate()); }}>
              {primaryLabel}
            </Button>
          </>}
        </DialogStickyFooter>

        {crop ? (
          <Suspense fallback={null}>
            <DualAspectBannerCropDialog open source={crop.mode === 'new' ? crop.source : null}
              existingUrl={crop.mode === 'recrop' ? bannerUrl : undefined}
              bannerKey={draft.bannerPath ?? 'local-draft'} initialCrop={crop.mode === 'recrop' ? draft.bannerCrop : null}
              previewTitle={draft.name.trim() || '新团队'}
              onOpenChange={next => { if (!next) closeCrop(); }}
              onConfirmNew={result => { patch({ bannerFile: result.file, bannerPath: null, bannerCrop: result.crop }); closeCrop(); }}
              onConfirmRecrop={next => { patch({ bannerCrop: next }); closeCrop(); }} />
          </Suspense>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
