import type { SupabaseClient } from '@supabase/supabase-js';
import { isValidPersistedRouteSlug } from './clean-routes.ts';
import { cloneDualAspectBannerCrop, isValidDualAspectBannerCrop, type DualAspectBannerCrop } from './dual-aspect-crop.ts';
import { FieldMediaCache, isExplicitMediaAuthDenial } from './field-media-cache.ts';
import { mediaUrlExpiresAt, signManagedMediaPaths, uploadManagedMediaBatch, type MediaUpload } from './media-storage.ts';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import { isAccountId } from './team-members.ts';
import { mapWithConcurrency, UPLOAD_IMAGE_CONCURRENCY } from './upload-concurrency.ts';
import { prepareUploadImage } from './upload-image.ts';
import type { TeamRole } from './workspace-selection.ts';

export const TEAM_ASSETS_BUCKET = 'stallrun-team-assets';
export const TEAM_GALLERY_MAX_ITEMS = 9;
export const TEAM_SHORT_CODE_MAX = 6;
export const TEAM_SUMMARY_MAX = 120;
export const TEAM_ICON_INITIAL_MAX = 2;
export const TEAM_BIO_MAX = 4000;
export const TEAM_GALLERY_CAPTION_MAX = 80;
export const TEAM_PALETTES = ['pine', 'sky', 'terracotta', 'indigo'] as const;
export const TEAM_BANNER_MOTIFS = ['comiket', 'comitia', 'vocalo', 'music', 'shrine', 'grid'] as const;
const MAX_BYTES = 10 * 1024 * 1024;

export type TeamPalette = typeof TEAM_PALETTES[number];
export type TeamBannerMotif = typeof TEAM_BANNER_MOTIFS[number];
export type TeamAssetKind = 'icon' | 'banner' | 'gallery';
export type TeamGalleryItem = { path: string; caption: string };
export type TeamGalleryDraftItem = ({ kind: 'remote'; path: string } | { kind: 'local'; file: File }) & { caption?: string };

interface Branding {
  shortCode: string;
  summary: string;
  palette: TeamPalette;
  bannerMotif: TeamBannerMotif;
  iconInitial: string;
  iconPath: string | null;
  bannerPath: string | null;
  bannerCrop: DualAspectBannerCrop | null;
}
interface Counts { memberCount: number; totalEventCount: number; activeEventCount: number }
export interface TeamProfileSummary extends Branding, Counts { slug?: string | null; galleryCount: number; profileRevision: number }
export interface TeamProfile extends Branding, Counts {
  teamId: string;
  teamName: string;
  slug?: string | null;
  teamRole: TeamRole;
  canEdit: boolean;
  bioMarkdown: string;
  gallery: TeamGalleryItem[];
  revision: number;
  updatedAt: string | null;
}
export interface SaveTeamProfileInput extends Branding {
  teamId: string;
  expectedRevision: number;
  name?: string | null;
  bioMarkdown: string;
  iconFile?: File | null;
  bannerFile?: File | null;
  gallery: readonly TeamGalleryDraftItem[];
}
export interface SaveTeamProfileResult { profile: TeamProfile; discardedPaths: string[] }

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const pathPattern = new RegExp('^(' + uuid + ')/(icon|banner|gallery)/' + uuid + '\\.(jpg|png|webp)$');
function invalid(): never { throw new Error('团队档案资料无效，请核对后重试。'); }
function id(value: unknown) { return isAccountId(value) ? value.toLowerCase() : invalid(); }
function record(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function count(value: unknown, max = 2147483647): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}
function fits(value: unknown, max: number): value is string {
  return typeof value === 'string' && !value.includes('\0') && [...value].length <= max;
}
function validName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && fits(value.trim(), 120) && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}

export function isValidTeamAssetPath(teamId: string, kind: TeamAssetKind, path: unknown): path is string {
  const match = typeof path === 'string' && pathPattern.exec(path);
  return !!match && match[1] === teamId.toLowerCase() && match[2] === kind;
}

export function buildTeamAssetPath(teamId: string, kind: TeamAssetKind, ext: 'webp' | 'jpg' | 'png' = 'webp') {
  const path = [id(teamId), kind, crypto.randomUUID() + '.' + ext].join('/');
  return isValidTeamAssetPath(teamId, kind, path) ? path : invalid();
}

function branding(teamId: string, row: Record<string, unknown>, localBanner = false): Partial<Branding> {
  const { shortCode, summary, palette, bannerMotif, iconInitial, iconPath, bannerPath, bannerCrop } = row;
  const result: Partial<Branding> = {};
  if (shortCode !== undefined) result.shortCode = fits(shortCode, TEAM_SHORT_CODE_MAX) ? shortCode : invalid();
  if (summary !== undefined) result.summary = fits(summary, TEAM_SUMMARY_MAX) ? summary : invalid();
  if (iconInitial !== undefined) result.iconInitial = fits(iconInitial, TEAM_ICON_INITIAL_MAX) ? iconInitial : invalid();
  if (palette !== undefined) result.palette = TEAM_PALETTES.find(v => v === palette) ?? invalid();
  if (bannerMotif !== undefined) result.bannerMotif = TEAM_BANNER_MOTIFS.find(v => v === bannerMotif) ?? invalid();
  if (iconPath !== undefined) result.iconPath = iconPath === null || isValidTeamAssetPath(teamId, 'icon', iconPath) ? iconPath : invalid();
  if (bannerPath !== undefined) result.bannerPath = bannerPath === null || isValidTeamAssetPath(teamId, 'banner', bannerPath) ? bannerPath : invalid();
  if (bannerCrop !== undefined) result.bannerCrop = bannerCrop === null ? null
    : (bannerPath || localBanner) && isValidDualAspectBannerCrop(bannerCrop) ? cloneDualAspectBannerCrop(bannerCrop) : invalid();
  return result;
}

export function parseTeamProfileSummary(value: unknown, teamId?: string): Partial<TeamProfileSummary> {
  const row = record(value);
  const result: Partial<TeamProfileSummary> = branding(id(teamId ?? row.teamId ?? row.id), row);
  if (row.slug !== undefined) result.slug = row.slug === null || isValidPersistedRouteSlug(row.slug) ? row.slug : invalid();
  for (const key of ['memberCount','totalEventCount','activeEventCount','profileRevision','galleryCount'] as const) {
    const n = row[key];
    if (n !== undefined) result[key] = count(n, key === 'galleryCount' ? TEAM_GALLERY_MAX_ITEMS : undefined) ? n : invalid();
  }
  if (result.activeEventCount !== undefined && result.totalEventCount !== undefined &&
    result.activeEventCount > result.totalEventCount) invalid();
  return result;
}

function requiredBranding(teamId: string, row: Record<string, unknown>, localBanner = false): Branding {
  const { shortCode, summary, palette, bannerMotif, iconInitial, iconPath, bannerPath, bannerCrop } =
    branding(teamId, row, localBanner);
  if (shortCode === undefined || summary === undefined || palette === undefined || bannerMotif === undefined ||
    iconInitial === undefined || iconPath === undefined || bannerPath === undefined || bannerCrop === undefined) invalid();
  return { shortCode, summary, palette, bannerMotif, iconInitial, iconPath, bannerPath, bannerCrop };
}

export function validateTeamProfileDraft(input: SaveTeamProfileInput) {
  try {
    const teamId = id(input.teamId);
    requiredBranding(teamId, record(input), !!input.bannerFile);
    if (!count(input.expectedRevision) || (input.name != null && !validName(input.name)) ||
      !fits(input.bioMarkdown, TEAM_BIO_MAX) || !Array.isArray(input.gallery) || input.gallery.length > TEAM_GALLERY_MAX_ITEMS) invalid();
    for (const file of [input.iconFile, input.bannerFile]) if (file != null && !(file instanceof File)) invalid();
    const seen = new Set<string>();
    for (const item of input.gallery) {
      if (item.caption !== undefined && !fits(item.caption, TEAM_GALLERY_CAPTION_MAX)) invalid();
      if (item.kind === 'local' && item.file instanceof File) continue;
      if (item.kind !== 'remote' || !isValidTeamAssetPath(teamId, 'gallery', item.path) || seen.has(item.path)) invalid();
      seen.add(item.path);
    }
    return { ok: true } as const;
  } catch {
    return { ok: false, error: 'invalid_profile' } as const;
  }
}

export function parseTeamProfile(value: unknown, expectedTeamId?: string): TeamProfile {
  const row = record(value);
  const { teamName, teamRole, canEdit, bioMarkdown, revision, updatedAt, memberCount, totalEventCount, activeEventCount } = row;
  const teamId = id(row.teamId);
  if ((expectedTeamId !== undefined && teamId !== id(expectedTeamId)) || !validName(teamName) ||
    (teamRole !== 'owner' && teamRole !== 'admin' && teamRole !== 'member' && teamRole !== 'guest') ||
    canEdit !== (teamRole === 'owner' || teamRole === 'admin') || !fits(bioMarkdown, TEAM_BIO_MAX) || !count(revision) ||
    !count(memberCount) || !count(totalEventCount) || !count(activeEventCount) || activeEventCount > totalEventCount ||
    (updatedAt !== null && (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt)))) ||
    (updatedAt === null) !== (revision === 0) ||
    !Array.isArray(row.gallery) || row.gallery.length > TEAM_GALLERY_MAX_ITEMS) invalid();
  const seen = new Set<string>();
  const gallery = row.gallery.map(item => {
    const image = record(item);
    const { path, caption = '' } = image;
    if (Object.keys(image).some(key => key !== 'path' && key !== 'caption') ||
      !isValidTeamAssetPath(teamId, 'gallery', path) || seen.has(path) || !fits(caption, TEAM_GALLERY_CAPTION_MAX)) invalid();
    seen.add(path);
    return { path, caption };
  });
  const slug = row.slug;
  if (slug !== undefined && slug !== null && !isValidPersistedRouteSlug(slug)) invalid();
  return { teamId, teamName, ...(slug !== undefined ? { slug } : {}), teamRole, canEdit, ...requiredBranding(teamId, row), bioMarkdown, gallery,
    revision, memberCount, totalEventCount, activeEventCount, updatedAt };
}

// A single in-memory signing cache per client. The hook also observes invalidation during saves.
interface Signature { url: string; renewAt: number }
type Cache = { userId: string; urls: FieldMediaCache<Signature> };
let caches = new WeakMap<SupabaseClient, Cache>();
const listeners = new Set<() => void>();
export function subscribeTeamAssetCache(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function notify() { for (const listener of listeners) listener(); }
function current(client: SupabaseClient, userId: string) {
  const cache = caches.get(client);
  return cache?.userId === userId.toLowerCase() ? cache.urls : undefined;
}
export function clearTeamAssetCache(client?: SupabaseClient, userId?: string) {
  if (!client) caches = new WeakMap();
  else {
    if (userId && !current(client, userId)) return;
    caches.get(client)?.urls.clear();
    caches.delete(client);
  }
  notify();
}
export function forgetTeamAssetUrls(client: SupabaseClient, userId: string, paths: readonly string[]) {
  current(client, userId)?.forget(paths);
  notify();
}
export function peekTeamAssetSignature(client: SupabaseClient, userId: string, path: string) {
  return current(client, userId)?.peek(path);
}
export function peekSignedTeamAssetUrl(client: SupabaseClient, userId: string, path: string) {
  return peekTeamAssetSignature(client, userId, path)?.url;
}

async function bearer(client: SupabaseClient, userId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { data: { session }, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  if (error || session?.user.id !== userId || session.user.is_anonymous || !session.access_token?.trim()) {
    clearTeamAssetCache(client, userId);
    throw new MemberRpcFailure('登录账号已变化，请重新登录。', 'SESSION_CHANGED', 401);
  }
  if (caches.has(client) && !current(client, userId)) clearTeamAssetCache(client);
  return 'Bearer ' + session.access_token;
}

export async function signTeamAssetPaths(client: SupabaseClient, userId: string, paths: readonly string[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  const valid = paths.filter(path => pathPattern.test(path));
  const result = new Map<string, string>();
  if (!valid.length) return result;
  userId = id(userId);
  const token = await bearer(client, userId, signal);
  let urls = current(client, userId);
  if (!urls) {
    urls = new FieldMediaCache<Signature>(240_000, 512, value => value.renewAt);
    caches.set(client, { userId, urls });
  }
  try {
    const signed = await urls.read(valid, async (missing, active) => {
      const batch = await signManagedMediaPaths(client, TEAM_ASSETS_BUCKET, missing, 300, active, token);
      await bearer(client, userId, active);
      const now = Date.now();
      return new Map([...batch].map(([path, url]) => {
        const renewAt = Math.min(now + 235_000, (mediaUrlExpiresAt(url) ?? now + 300_000) - 30_000);
        return [path, { url, renewAt }];
      }));
    });
    await bearer(client, userId, signal);
    for (const [path, entry] of signed) {
      if (peekTeamAssetSignature(client, userId, path) === entry) result.set(path, entry.url);
    }
    return result;
  } catch (error) {
    if (isExplicitMediaAuthDenial(error)) clearTeamAssetCache(client, userId);
    throw error;
  }
}

async function rpc(client: SupabaseClient, userId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  try {
    const result = await rpcAsMember(client, userId, name, args, signal);
    signal?.throwIfAborted();
    if (result.error) {
      const code = result.error.code;
      const message = code === 'PT409' ? '团队档案已更新，请刷新后重试。'
        : code === '42501' ? '没有权限访问该团队档案。' : '团队档案操作未确认，请刷新后核对。';
      throw new MemberRpcFailure(message, code, result.status);
    }
    await bearer(client, userId, signal);
    return record(result.data);
  } catch (error) {
    if (isExplicitMediaAuthDenial(error)) clearTeamAssetCache(client, userId);
    throw error;
  }
}

export async function loadTeamProfile(client: SupabaseClient, userId: string, teamId: string, signal?: AbortSignal) {
  return parseTeamProfile(await rpc(client, id(userId), 'get_team_profile', { p_team_id: id(teamId) }, signal), teamId);
}

function teamPath(teamId: string, path: unknown): path is string {
  return typeof path === 'string' && pathPattern.exec(path)?.[1] === teamId;
}
export async function discardUnattachedTeamAssets(
  client: SupabaseClient, userId: string, teamId: string, paths: readonly string[], signal?: AbortSignal,
) {
  teamId = id(teamId);
  if (!paths.every(path => teamPath(teamId, path))) invalid();
  const { discardedCount } = await rpc(client, id(userId), 'discard_unattached_team_assets',
    { p_team_id: teamId, p_paths: [...new Set(paths)] }, signal);
  if (!count(discardedCount, paths.length)) invalid();
  return { discardedCount };
}

function prepareImage(file: File, signal: AbortSignal, kind: TeamAssetKind) {
  const profile = kind === 'icon' ? 'avatar' : kind === 'banner' ? 'catalog-hd' : 'product';
  return prepareUploadImage(file, { profile, maxBytes: MAX_BYTES, allowHeic: false }, signal);
}
interface SaveDependencies {
  prepareImage?: typeof prepareImage;
  uploadBatch?: typeof uploadManagedMediaBatch;
}

export async function saveTeamProfile(
  client: SupabaseClient, userId: string, input: SaveTeamProfileInput,
  signal: AbortSignal = new AbortController().signal, deps: SaveDependencies = {},
): Promise<SaveTeamProfileResult> {
  signal.throwIfAborted();
  userId = id(userId);
  if (!validateTeamProfileDraft(input).ok) invalid();
  const teamId = id(input.teamId);
  const jobs: { file: File; kind: TeamAssetKind }[] = [];
  function enqueue(kind: TeamAssetKind, file: File) { return jobs.push({ file, kind }) - 1; }
  const icon = input.iconFile ? enqueue('icon', input.iconFile) : input.iconPath;
  const banner = input.bannerFile ? enqueue('banner', input.bannerFile) : input.bannerPath;
  const items = input.gallery.map(item => ({
    path: item.kind === 'local' ? enqueue('gallery', item.file) : item.path, caption: item.caption ?? '',
  }));
  const uploads: MediaUpload[] = await mapWithConcurrency(jobs, UPLOAD_IMAGE_CONCURRENCY, async job => {
    const file = await (deps.prepareImage ?? prepareImage)(job.file, signal, job.kind);
    const ext = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : null;
    if (!ext || !file.size || file.size > MAX_BYTES) throw new Error('团队图片须为 10 MiB 以内的 JPG、PNG 或 WebP。');
    return { file, path: buildTeamAssetPath(teamId, job.kind, ext) };
  }, signal);
  const resolve = <T extends string | null>(value: T | number) => typeof value === 'number' ? uploads[value].path : value;
  const gallery = items.map(item => ({ ...item, path: resolve(item.path) }));
  const iconPath = resolve(icon), bannerPath = resolve(banner);
  let started = false;
  try {
    if (uploads.length) {
      const token = await bearer(client, userId, signal);
      const confirmed = new Set<string>();
      started = true;
      await (deps.uploadBatch ?? uploadManagedMediaBatch)(client, TEAM_ASSETS_BUCKET, uploads, signal, token, p => confirmed.add(p));
      signal.throwIfAborted();
      if (uploads.some(item => !confirmed.has(item.path))) throw new Error('团队图片上传未确认。');
    }
    const data = await rpc(client, userId, 'save_team_profile', {
      p_team_id: teamId, p_expected_revision: input.expectedRevision, p_name: input.name?.trim() ?? null,
      p_short_code: input.shortCode, p_summary: input.summary, p_palette: input.palette, p_banner_motif: input.bannerMotif,
      p_icon_initial: input.iconInitial, p_icon_path: iconPath, p_banner_path: bannerPath,
      p_banner_crop: input.bannerCrop, p_bio_markdown: input.bioMarkdown, p_gallery: gallery,
    }, signal);
    const profile = parseTeamProfile(data, teamId);
    const { discardedPaths } = data;
    if (!profile.canEdit || profile.revision !== input.expectedRevision + 1 || profile.iconPath !== iconPath || profile.bannerPath !== bannerPath ||
      profile.gallery.length !== gallery.length || profile.gallery.some((item, i) =>
        item.path !== gallery[i].path || item.caption !== gallery[i].caption) ||
      !Array.isArray(discardedPaths) || !discardedPaths.every(path => teamPath(teamId, path))) invalid();
    forgetTeamAssetUrls(client, userId, discardedPaths);
    return { profile, discardedPaths };
  } catch (error) {
    // Include ambiguous uploads too. The server rechecks ownership and current references under the save lock.
    if (started) await discardUnattachedTeamAssets(client, userId, teamId, uploads.map(item => item.path),
      AbortSignal.timeout(5_000)).catch(() => {});
    throw error;
  }
}
