import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { parseCloudConfig } from './cloud-config.ts';

export const cloudConfig = parseCloudConfig({
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  VITE_APP_ENVIRONMENT: import.meta.env.VITE_APP_ENVIRONMENT,
});
let client: SupabaseClient | null = null;

export const AUTH_FETCH_TIMEOUT_MS = 7_500;

export function getSupabaseAuthStorageKey(): string | null {
  if (cloudConfig.status !== 'configured') return null;
  return `stallrun-${cloudConfig.environment}-${cloudConfig.projectRef}-auth`;
}

function isAuthRequestUrl(input: RequestInfo | URL): boolean {
  try {
    const raw = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
    return new URL(raw, cloudConfig.status === 'configured' ? cloudConfig.url : 'http://localhost').pathname.startsWith('/auth/v1/');
  } catch {
    return false;
  }
}

const supabaseFetch: typeof fetch = async (input, init) => {
  if (!isAuthRequestUrl(input) || typeof AbortController !== 'function') {
    return fetch(input, init);
  }
  const controller = new AbortController();
  const callerSignal = init?.signal;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(new Error('AUTH_FETCH_TIMEOUT')), AUTH_FETCH_TIMEOUT_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref();
  }
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
};

export function getSupabaseClient(): SupabaseClient | null {
  if (cloudConfig.status !== 'configured') return null;
  const storageKey = getSupabaseAuthStorageKey() ?? `stallrun-${cloudConfig.environment}-${cloudConfig.projectRef}-auth`;
  client ??= createClient(cloudConfig.url, cloudConfig.publishableKey, {
    auth: {
      storageKey,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
    },
    global: {
      fetch: supabaseFetch,
    },
  });
  return client;
}

export async function readGoogleProviderStatus(signal?: AbortSignal): Promise<boolean> {
  if (cloudConfig.status !== 'configured') return false;
  const response = await fetch(new URL('/auth/v1/settings', cloudConfig.url), {
    headers: { apikey: cloudConfig.publishableKey }, cache: 'no-store', signal,
  });
  if (!response.ok) throw new Error('暂时无法核对 Google 登录状态。');
  const settings = await response.json();
  if (typeof settings.external?.google !== 'boolean') throw new Error('无法识别 Google 登录配置。');
  return settings.external.google;
}
