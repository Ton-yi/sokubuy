import type { SupabaseClient } from '@supabase/supabase-js';
import { isValidBoothPrefix } from '../domain/booths.ts';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import { normalizeMapPrefix } from '../domain/map-order.ts';

export type DrawPreset = { prefix: string; shape: CellShape; width: number; height: number };
export type SavedDrawPreset = { id: string; name: string; value: DrawPreset; updatedAt?: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const columns = 'user_id,id,name,preset,updated_at';
const maxPresetPrefixLength = 40;

export function validDrawPreset(value: unknown): value is DrawPreset {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(key => !['prefix', 'shape', 'width', 'height'].includes(key))) return false;
  const preset = value as DrawPreset;
  if (typeof preset.prefix !== 'string' || [...preset.prefix.trim()].length > maxPresetPrefixLength || typeof preset.shape !== 'string' || !Object.hasOwn(cellShapes, preset.shape) ||
    ![preset.width, preset.height].every(number => typeof number === 'number' && Number.isFinite(number) && number >= .001 && number <= 1)) return false;
  // Legacy prefixes are bounded in their input spelling. NFKC can expand one kana symbol into several.
  return isValidBoothPrefix(preset.prefix, Infinity);
}

function validName(name: unknown): name is string {
  return typeof name === 'string' && Boolean(name.trim()) && [...name].length <= 40 && !/[\u0000-\u001f\u007f]/u.test(name);
}

function decodeProfile(value: unknown, userId: string): SavedDrawPreset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无法核对云端预设，请重新读取。');
  const row = value as Record<string, unknown>;
  if (row.user_id !== userId || typeof row.id !== 'string' || !uuid.test(row.id) || !validName(row.name) ||
    !validDrawPreset(row.preset) || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) {
    throw new Error('无法核对云端预设，请重新读取。');
  }
  return { id: row.id, name: row.name, value: { ...row.preset }, updatedAt: row.updated_at };
}

async function profileBearer(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<string> {
  if (!uuid.test(userId)) throw new Error('请选择有效的登录账号。');
  signal?.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  const session = data.session;
  if (error || session?.user?.id !== userId || session.user.is_anonymous === true ||
    typeof session.access_token !== 'string' || !session.access_token.trim()) {
    throw new Error('登录账号已变化，请重新确认登录后读取预设。');
  }
  // The SDK may resolve its default bearer later. Pin this request to its owner.
  return `Bearer ${session.access_token}`;
}

export async function loadMapDrawPresets(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<SavedDrawPreset[]> {
  const bearer = await profileBearer(client, userId, signal);
  const request = client.from('map_draw_presets').select(columns, { count: 'exact' }).eq('user_id', userId)
    .order('updated_at', { ascending: false }).order('id').range(0, 19).setHeader('Authorization', bearer);
  const { data, error, count } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  if (error || !Array.isArray(data) || count === null || count > 20 || count !== data.length) {
    throw new Error('暂时无法完整读取云端预设，请重试。');
  }
  const profiles = data.map(row => decodeProfile(row, userId));
  if (new Set(profiles.map(row => row.id)).size !== profiles.length || new Set(profiles.map(row => row.name)).size !== profiles.length) {
    throw new Error('云端预设清单不一致，请重新读取。');
  }
  return profiles;
}

export async function saveMapDrawPreset(client: SupabaseClient, userId: string, input: SavedDrawPreset, signal?: AbortSignal): Promise<SavedDrawPreset> {
  const id = input.id;
  const name = input.name.trim();
  if (!uuid.test(id) || !validName(name) || !validDrawPreset(input.value)) throw new Error('请填写有效的预设名称、前缀和尺寸。');
  const normalized = normalizeMapPrefix(input.value.prefix);
  const prefix = [...normalized].length <= maxPresetPrefixLength ? normalized : input.value.prefix.trim();
  const snapshot = { ...input.value, prefix };
  const bearer = await profileBearer(client, userId, signal);
  const request = client.from('map_draw_presets').upsert({ user_id: userId, id, name, preset: snapshot }, { onConflict: 'user_id,id' })
    .select(columns).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request).single();
  signal?.throwIfAborted();
  if (error?.code === '23505') throw new Error('另一页面已保存同名预设，请重新读取后再次保存。');
  if (error?.code === '23514') throw new Error('最多保存 20 个预设，请删除不需要的预设后重试。');
  if (error) throw new Error('预设尚未确认保存到云端，请重新读取并重试。');
  const profile = decodeProfile(data, userId);
  if (profile.id !== id || profile.name !== name || (['prefix', 'shape', 'width', 'height'] as const).some(key => profile.value[key] !== snapshot[key])) {
    throw new Error('无法确认这次云端保存，请重新读取预设。');
  }
  return profile;
}

export async function deleteMapDrawPreset(client: SupabaseClient, userId: string, id: string, signal?: AbortSignal): Promise<void> {
  if (!uuid.test(id)) throw new Error('预设编号无效。');
  const bearer = await profileBearer(client, userId, signal);
  const request = client.from('map_draw_presets').delete().eq('user_id', userId).eq('id', id).select('user_id,id').setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  if (error || !Array.isArray(data) || data.length > 1 || data.some(row => row.user_id !== userId || row.id !== id)) {
    throw new Error('预设尚未确认删除，请重新读取后重试。');
  }
}
