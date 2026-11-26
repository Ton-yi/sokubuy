import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';
import { isAccountId } from './team-members.ts';

export const FIELD_ROUTE_ARROW_PATTERNS = ['solid', 'dashed'] as const;
export type FieldRouteArrowPattern = typeof FIELD_ROUTE_ARROW_PATTERNS[number];

export const FIELD_ROUTE_ARROW_HEADS = ['standard', 'wide', 'none'] as const;
export type FieldRouteArrowHead = typeof FIELD_ROUTE_ARROW_HEADS[number];

export const FIELD_ROUTE_START_CAPS = ['none', 'circle', 'square'] as const;
export type FieldRouteStartCap = typeof FIELD_ROUTE_START_CAPS[number];

export const FIELD_ROUTE_ARROW_COLOR_PRESETS = [
  { hex: '#e52521', label: '朱红' },
  { hex: '#ea580c', label: '亮橙' },
  { hex: '#ca8a04', label: '琥珀' },
  { hex: '#16a34a', label: '翠绿' },
  { hex: '#0d9488', label: '青绿' },
  { hex: '#2563eb', label: '钴蓝' },
  { hex: '#7c3aed', label: '紫罗兰' },
  { hex: '#db2777', label: '洋红' },
  { hex: '#1f2937', label: '墨黑' },
] as const;

export const FIELD_ROUTE_FOLLOW_LINE_COLOR = 'inherit' as const;
export type FieldRouteOptionalColorOverride = string | typeof FIELD_ROUTE_FOLLOW_LINE_COLOR;

export type FieldRouteArrowStyle = {
  color: string;
  opacity: number;
  width: number;
  pattern: FieldRouteArrowPattern;
  arrowHead: FieldRouteArrowHead;
  startCap: FieldRouteStartCap;
  startCapSize: number;
  startCapColor?: string;
  arrowHeadColor?: string;
  startOffset: number;
  endOffset: number;
};

export type FieldRouteArrowStyleOverride = Omit<Partial<FieldRouteArrowStyle>, 'startCapColor' | 'arrowHeadColor'> & {
  startCapColor?: FieldRouteOptionalColorOverride;
  arrowHeadColor?: FieldRouteOptionalColorOverride;
};

export const FIELD_ROUTE_ARROW_STYLE_KEYS = [
  'color', 'opacity', 'width', 'pattern', 'arrowHead', 'startCap',
  'startCapSize', 'startCapColor', 'arrowHeadColor',
  'startOffset', 'endOffset',
] as const satisfies readonly (keyof FieldRouteArrowStyle)[];

export const fieldRouteArrowBounds = {
  opacity: { min: 0, max: 100, step: 1 },
  width: { min: 1, max: 6, step: .5 },
  startCapSize: { min: 4, max: 20, step: 1 },
  startOffset: { min: 0, max: 30, step: 1 },
  endOffset: { min: 0, max: 30, step: 1 },
} as const;

export const defaultFieldRouteArrowStyle: Readonly<FieldRouteArrowStyle> = {
  color: '#e52521',
  opacity: 40,
  width: 2,
  pattern: 'solid',
  arrowHead: 'standard',
  startCap: 'none',
  startCapSize: 7,
  startOffset: 4,
  endOffset: 9,
};

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeFieldRouteArrowColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  return undefined;
}

export function fieldRouteArrowColorLabel(color: string): string {
  const normalized = normalizeFieldRouteArrowColor(color) ?? defaultFieldRouteArrowStyle.color;
  return FIELD_ROUTE_ARROW_COLOR_PRESETS.find(preset => preset.hex === normalized)?.label ?? normalized.toUpperCase();
}

function readBoundedNumber(value: unknown, key: keyof typeof fieldRouteArrowBounds): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const { min, max, step } = fieldRouteArrowBounds[key];
  const clamped = Math.min(max, Math.max(min, value));
  return step === 1 ? Math.round(clamped) : Math.round(clamped / step) * step;
}

function readChoice<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : undefined;
}

export function legacyStartCapSizeForWidth(
  width: number,
  startCap: Exclude<FieldRouteStartCap, 'none'> = 'circle',
): number {
  const { min, max } = fieldRouteArrowBounds.startCapSize;
  const shapeFactor = startCap === 'square' ? 0.84 : 0.9;
  return Math.min(max, Math.max(min, Math.round((3 + width * 1.8) * shapeFactor)));
}

function normalizeOptionalColorOverride(value: unknown): FieldRouteOptionalColorOverride | undefined {
  if (value === FIELD_ROUTE_FOLLOW_LINE_COLOR) return FIELD_ROUTE_FOLLOW_LINE_COLOR;
  return normalizeFieldRouteArrowColor(value);
}

export function parseFieldRouteArrowStyle(source: unknown): FieldRouteArrowStyle {
  if (!isObject(source)) return { ...defaultFieldRouteArrowStyle };
  const width = readBoundedNumber(source.width, 'width') ?? defaultFieldRouteArrowStyle.width;
  const startCap = readChoice(source.startCap, FIELD_ROUTE_START_CAPS) ?? defaultFieldRouteArrowStyle.startCap;
  const startCapSize = readBoundedNumber(source.startCapSize, 'startCapSize')
    ?? (startCap !== 'none' ? legacyStartCapSizeForWidth(width, startCap) : defaultFieldRouteArrowStyle.startCapSize);
  const startCapColor = normalizeFieldRouteArrowColor(source.startCapColor);
  const arrowHeadColor = normalizeFieldRouteArrowColor(source.arrowHeadColor);
  return {
    color: normalizeFieldRouteArrowColor(source.color) ?? defaultFieldRouteArrowStyle.color,
    opacity: readBoundedNumber(source.opacity, 'opacity') ?? defaultFieldRouteArrowStyle.opacity,
    width,
    pattern: readChoice(source.pattern, FIELD_ROUTE_ARROW_PATTERNS) ?? defaultFieldRouteArrowStyle.pattern,
    arrowHead: readChoice(source.arrowHead, FIELD_ROUTE_ARROW_HEADS) ?? defaultFieldRouteArrowStyle.arrowHead,
    startCap,
    startCapSize,
    ...(startCapColor !== undefined ? { startCapColor } : {}),
    ...(arrowHeadColor !== undefined ? { arrowHeadColor } : {}),
    startOffset: readBoundedNumber(source.startOffset, 'startOffset') ?? defaultFieldRouteArrowStyle.startOffset,
    endOffset: readBoundedNumber(source.endOffset, 'endOffset') ?? defaultFieldRouteArrowStyle.endOffset,
  };
}

export function parseFieldRouteArrowStyleOverride(source: unknown): FieldRouteArrowStyleOverride | undefined {
  if (!isObject(source)) return undefined;
  const result: FieldRouteArrowStyleOverride = {};
  const color = normalizeFieldRouteArrowColor(source.color);
  if (color !== undefined) result.color = color;
  const opacity = readBoundedNumber(source.opacity, 'opacity');
  if (opacity !== undefined) result.opacity = opacity;
  const width = readBoundedNumber(source.width, 'width');
  if (width !== undefined) result.width = width;
  const pattern = readChoice(source.pattern, FIELD_ROUTE_ARROW_PATTERNS);
  if (pattern !== undefined) result.pattern = pattern;
  const arrowHead = readChoice(source.arrowHead, FIELD_ROUTE_ARROW_HEADS);
  if (arrowHead !== undefined) result.arrowHead = arrowHead;
  const startCap = readChoice(source.startCap, FIELD_ROUTE_START_CAPS);
  if (startCap !== undefined) result.startCap = startCap;
  const startCapSize = readBoundedNumber(source.startCapSize, 'startCapSize');
  if (startCapSize !== undefined) result.startCapSize = startCapSize;
  const startCapColor = normalizeOptionalColorOverride(source.startCapColor);
  if (startCapColor !== undefined) result.startCapColor = startCapColor;
  const arrowHeadColor = normalizeOptionalColorOverride(source.arrowHeadColor);
  if (arrowHeadColor !== undefined) result.arrowHeadColor = arrowHeadColor;
  const startOffset = readBoundedNumber(source.startOffset, 'startOffset');
  if (startOffset !== undefined) result.startOffset = startOffset;
  const endOffset = readBoundedNumber(source.endOffset, 'endOffset');
  if (endOffset !== undefined) result.endOffset = endOffset;
  return Object.keys(result).length > 0 ? result : undefined;
}

export function resolveFieldRouteArrowStyle(
  base: FieldRouteArrowStyle,
  override?: FieldRouteArrowStyleOverride,
): FieldRouteArrowStyle {
  const parsed = parseFieldRouteArrowStyleOverride(override);
  if (!parsed) return base;
  const resolved: FieldRouteArrowStyle = { ...base };
  if (parsed.color !== undefined) resolved.color = parsed.color;
  if (parsed.opacity !== undefined) resolved.opacity = parsed.opacity;
  if (parsed.width !== undefined) resolved.width = parsed.width;
  if (parsed.pattern !== undefined) resolved.pattern = parsed.pattern;
  if (parsed.arrowHead !== undefined) resolved.arrowHead = parsed.arrowHead;
  if (parsed.startCap !== undefined) resolved.startCap = parsed.startCap;
  if (parsed.startCapSize !== undefined) resolved.startCapSize = parsed.startCapSize;
  if (parsed.startCapColor === FIELD_ROUTE_FOLLOW_LINE_COLOR) delete resolved.startCapColor;
  else if (parsed.startCapColor !== undefined) resolved.startCapColor = parsed.startCapColor;
  if (parsed.arrowHeadColor === FIELD_ROUTE_FOLLOW_LINE_COLOR) delete resolved.arrowHeadColor;
  else if (parsed.arrowHeadColor !== undefined) resolved.arrowHeadColor = parsed.arrowHeadColor;
  if (parsed.startOffset !== undefined) resolved.startOffset = parsed.startOffset;
  if (parsed.endOffset !== undefined) resolved.endOffset = parsed.endOffset;
  return resolved;
}

export function hasFieldRouteArrowStyleOverride(override?: FieldRouteArrowStyleOverride): boolean {
  return Boolean(override && Object.keys(override).length > 0);
}

export function isFieldRouteArrowStyleEqual(a: FieldRouteArrowStyle, b: FieldRouteArrowStyle): boolean {
  return FIELD_ROUTE_ARROW_STYLE_KEYS.every(key => a[key] === b[key]);
}

export function updateFieldRouteArrowStyleOverride(
  base: FieldRouteArrowStyle,
  currentOverride: FieldRouteArrowStyleOverride | undefined,
  patch: Partial<FieldRouteArrowStyle>,
): FieldRouteArrowStyleOverride | undefined {
  const next: FieldRouteArrowStyleOverride = { ...(parseFieldRouteArrowStyleOverride(currentOverride) ?? {}) };
  const parsedPatch = parseFieldRouteArrowStyleOverride(patch);
  for (const key of FIELD_ROUTE_ARROW_STYLE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    if (key === 'startCapColor' || key === 'arrowHeadColor') {
      const raw = patch[key];
      if (raw === undefined) {
        if (base[key] === undefined) delete next[key];
        else next[key] = FIELD_ROUTE_FOLLOW_LINE_COLOR;
      } else {
        const value = parsedPatch?.[key];
        if (value === undefined) {
          delete next[key];
        } else if (value === FIELD_ROUTE_FOLLOW_LINE_COLOR) {
          if (base[key] === undefined) delete next[key];
          else next[key] = FIELD_ROUTE_FOLLOW_LINE_COLOR;
        } else if (value === base[key]) {
          delete next[key];
        } else {
          next[key] = value;
        }
      }
      continue;
    }
    const value = parsedPatch?.[key];
    if (value === undefined || value === base[key]) {
      delete next[key];
    } else {
      (next as Record<string, unknown>)[key] = value;
    }
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function readArrowStyle(key: string): FieldRouteArrowStyle {
  try {
    return parseFieldRouteArrowStyle(JSON.parse(window.localStorage.getItem(key) ?? '{}'));
  } catch {
    return { ...defaultFieldRouteArrowStyle };
  }
}

export function serializeFieldRouteArrowStyle(style: FieldRouteArrowStyle): FieldRouteArrowStyle {
  return parseFieldRouteArrowStyle(style);
}

export function resolveEffectiveFieldRouteStyle(routeStyle: FieldRouteArrowStyle, personalDefaultStyle: FieldRouteArrowStyle,
  usePersonalStyle: boolean): FieldRouteArrowStyle {
  return usePersonalStyle ? personalDefaultStyle : routeStyle;
}

// Route RPCs pin their bearer and discard responses received after an account change.
export function requestFieldRouteRpc(client: SupabaseClient, userId: string, life: AbortSignal,
  name: string, args: Record<string, unknown>) {
  return withFieldRequestDeadline(life, async signal => {
    async function verifiedBearer() {
      signal.throwIfAborted();
      if (isAccountId(userId)) {
        const { data, error } = await client.auth.getSession().catch(cause => ({ data: { session: null }, error: cause }));
        signal.throwIfAborted();
        if (error) throw new Error('暂时无法确认当前登录状态，请检查网络后重试。', { cause: error });
        const session = data.session;
        if (session?.user.id === userId && session.user.is_anonymous !== true && session.access_token?.trim()) {
          return `Bearer ${session.access_token}`;
        }
      }
      throw Object.assign(new Error('无法确认当前登录账号，请重新登录。'), { code: 'SESSION_CHANGED' });
    }
    const bearer = await verifiedBearer();
    const { data, error } = await client.rpc(name, { ...args, p_expected_user_id: userId })
      .setHeader('Authorization', bearer).abortSignal(signal);
    await verifiedBearer();
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return data;
  });
}

export function useFieldRouteArrowStyle(userId: string, client?: SupabaseClient) {
  const key = `stallrun.field-route-arrow-style:${userId}`;
  const [stored, setStored] = useState(() => ({ key, value: readArrowStyle(key) }));
  if (stored.key !== key) setStored({ key, value: readArrowStyle(key) });
  const cloud = useRef<{ key: string; queue(style: FieldRouteArrowStyle): void; hasPending(): boolean } | null>(null);

  useEffect(() => {
    function refresh(event: StorageEvent) {
      if (event.key === null || event.key === key) {
        setStored({ key, value: readArrowStyle(key) });
      }
    }
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [key]);

  useEffect(() => {
    if (!client || !isAccountId(userId)) return;
    const accountClient = client;
    const pendingKey = key + ':pending';
    const reads = new AbortController();
    let pending: FieldRouteArrowStyle | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let writing = false;
    let revision = 0;
    try {
      const raw = window.localStorage.getItem(pendingKey);
      if (raw) pending = parseFieldRouteArrowStyle(JSON.parse(raw));
    } catch { /* The in-memory queue also works with storage disabled. */ }

    async function flush() {
      clearTimeout(timer);
      if (writing || !pending) return;
      writing = true;
      const value = pending;
      let saved = false;
      try {
        // A scheduled write can outlive the view. The expected actor still pins it to this account.
        await requestFieldRouteRpc(accountClient, userId, new AbortController().signal, 'set_user_field_route_style_default', { p_style: value });
        saved = true;
        if (pending === value) pending = undefined;
        try {
          if (window.localStorage.getItem(pendingKey) === JSON.stringify(value)) window.localStorage.removeItem(pendingKey);
        } catch { /* Storage is optional. */ }
      } catch { /* Retry the pending value on reconnect, foreground or next mount. */ }
      finally {
        writing = false;
        if (pending && (saved || pending !== value)) void flush();
      }
    }
    function queue(style: FieldRouteArrowStyle) {
      revision++;
      pending = style;
      try { window.localStorage.setItem(pendingKey, JSON.stringify(style)); } catch { /* Keep pending in memory. */ }
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), 250);
    }
    async function refresh() {
      if (pending) { await flush(); return; }
      const sequence = ++revision;
      try {
        const data = await requestFieldRouteRpc(accountClient, userId, reads.signal, 'get_user_field_route_style_default', {});
        if (reads.signal.aborted || sequence !== revision) return;
        if (data?.style === null) {
          if (window.localStorage.getItem(key) !== null) { queue(readArrowStyle(key)); await flush(); }
        } else if (data?.style && typeof data.style === 'object') {
          const value = parseFieldRouteArrowStyle(data.style);
          setStored({ key, value });
          window.localStorage.setItem(key, JSON.stringify(value));
        }
      } catch { /* The local cache remains available offline. */ }
    }
    const visibility = () => { if (document.hidden) void flush(); else void refresh(); };
    cloud.current = { key, queue, hasPending: () => pending !== undefined || writing };
    void refresh();
    window.addEventListener('online', refresh);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      reads.abort();
      cloud.current = null;
      window.removeEventListener('online', refresh);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', visibility);
      void flush();
    };
  }, [key, userId, client]);

  const change = useCallback((value: FieldRouteArrowStyle) => {
    const normalized = parseFieldRouteArrowStyle(value);
    setStored({ key, value: normalized });
    try { window.localStorage.setItem(key, JSON.stringify(normalized)); }
    catch { /* Retain the current session's settings when browser storage is unavailable. */ }
    if (cloud.current?.key === key) cloud.current.queue(normalized);
  }, [key]);

  const applyRemote = useCallback((value: FieldRouteArrowStyle) => {
    if (cloud.current?.key === key && cloud.current.hasPending()) return;
    const normalized = parseFieldRouteArrowStyle(value);
    setStored(prev => prev.key === key && isFieldRouteArrowStyleEqual(prev.value, normalized) ? prev : { key, value: normalized });
    try { window.localStorage.setItem(key, JSON.stringify(normalized)); }
    catch { /* The remote style is still available in this session. */ }
  }, [key]);

  return [stored.value, change, applyRemote] as const;
}
