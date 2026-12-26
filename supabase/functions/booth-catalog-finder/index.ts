import { createClient } from 'npm:@supabase/supabase-js@2.118.0';
import { createBoothCatalogFinderHandler } from './handler.ts';

export { createBoothCatalogFinderHandler } from './handler.ts';

const denoRuntime = (globalThis as {
  Deno?: {
    serve: (h: (r: Request) => Promise<Response>) => void;
    env: { get(n: string): string | undefined };
  };
}).Deno;

if (denoRuntime) {
  const supabaseUrl = denoRuntime.env.get('SUPABASE_URL') ?? '';
  const serviceKey = denoRuntime.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const anonKey = denoRuntime.env.get('SUPABASE_ANON_KEY') ?? '';
  const service = supabaseUrl && serviceKey
    ? createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
    : null;
  const handler = createBoothCatalogFinderHandler({
    service,
    caller: (jwt: string) => createClient(supabaseUrl, anonKey || serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    }),
    env: denoRuntime.env,
  });
  denoRuntime.serve(handler);
}
