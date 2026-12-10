import { type SupabaseClient, createClient } from '@supabase/supabase-js';
import { parseCloudConfig } from '../cloud-config.ts';

export const portalCloudConfig = parseCloudConfig({
  VITE_SUPABASE_URL: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_SUPABASE_URL
    : undefined,
  VITE_SUPABASE_PUBLISHABLE_KEY: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
    : undefined,
  VITE_APP_ENVIRONMENT: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_APP_ENVIRONMENT
    : undefined,
});

export let anonClient: SupabaseClient | null = null;

/**
 * Lazily constructs an anonymous-only Supabase client that never persists, reads, or attaches
 * any staff authentication session when opening `#portal=<token>` in a shared browser.
 */
export function getCustomerPortalAnonClient(override?: SupabaseClient): SupabaseClient | null {
  if (override) return override;
  if (portalCloudConfig.status !== 'configured') return null;
  anonClient ??= createClient(portalCloudConfig.url, portalCloudConfig.publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return anonClient;
}
