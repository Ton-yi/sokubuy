import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { parseCloudConfig } from './cloud-config.ts';

export const cloudConfig = parseCloudConfig({
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  VITE_APP_ENVIRONMENT: import.meta.env.VITE_APP_ENVIRONMENT,
});
let client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (cloudConfig.status !== 'configured') return null;
  client ??= createClient(cloudConfig.url, cloudConfig.publishableKey, {
    auth: {
      storageKey: `stallrun-${cloudConfig.environment}-${cloudConfig.projectRef}-auth`,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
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
