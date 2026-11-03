export type AppEnvironment = 'staging' | 'production';

export interface CloudEnvironmentInput {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  readonly VITE_APP_ENVIRONMENT?: string;
}

export type CloudConfig =
  | { readonly status: 'unconfigured' | 'invalid'; readonly environment: AppEnvironment; readonly message: string }
  | { readonly status: 'configured'; readonly environment: AppEnvironment; readonly url: string; readonly publishableKey: string; readonly projectRef: string };

/** Validate only public browser configuration. Invalid values never leave this parser. */
export function parseCloudConfig(input: CloudEnvironmentInput): CloudConfig {
  const environment = input.VITE_APP_ENVIRONMENT === 'production' ? 'production' : 'staging';
  const urlText = input.VITE_SUPABASE_URL?.trim() ?? '';
  const key = input.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
  if (!urlText || !key) {
    return { status: 'unconfigured', environment, message: '云数据库待接通。' };
  }
  if (input.VITE_APP_ENVIRONMENT && !['staging', 'production'].includes(input.VITE_APP_ENVIRONMENT)) {
    return { status: 'invalid', environment, message: '云端环境配置需要检查。' };
  }
  let url: URL;
  try {
    url = new URL(urlText);
  } catch {
    return { status: 'invalid', environment, message: '云端环境配置需要检查。' };
  }
  const project = /^([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname);
  if (!project || url.protocol !== 'https:' || url.port || url.username || url.password ||
    url.pathname !== '/' || url.search || url.hash || !/^sb_publishable_[A-Za-z0-9_-]{16,256}$/.test(key)) {
    return { status: 'invalid', environment, message: '云端环境配置需要检查。' };
  }
  return { status: 'configured', environment, url: url.origin, publishableKey: key, projectRef: project[1] };
}
