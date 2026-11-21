import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { parseCloudConfig } from './src/lib/cloud-config.ts';

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), 'VITE_');
  const config = parseCloudConfig({
    VITE_APP_ENVIRONMENT: environment.VITE_APP_ENVIRONMENT,
    VITE_SUPABASE_URL: environment.VITE_SUPABASE_URL,
    VITE_SUPABASE_PUBLISHABLE_KEY: environment.VITE_SUPABASE_PUBLISHABLE_KEY,
  });
  const hasCloudValues = Boolean(environment.VITE_SUPABASE_URL?.trim() || environment.VITE_SUPABASE_PUBLISHABLE_KEY?.trim());
  if (mode === 'rehearsal' && hasCloudValues) {
    throw new Error('本机演练仅使用浏览器数据。请移除 .env.local 或当前终端中的 Supabase URL 和 publishable key 后重试。');
  }
  const invalidEnvironment = environment.VITE_APP_ENVIRONMENT && !['staging', 'production'].includes(environment.VITE_APP_ENVIRONMENT);
  // Vite embeds public configuration in the bundle. Reject mistakes before bundling.
  if (invalidEnvironment || (hasCloudValues && config.status !== 'configured')) {
    throw new Error('ソクバイ云环境配置无效。请核对独立项目 URL、publishable key 与环境名。');
  }
  return {
    plugins: [tailwindcss(), react()],
    build: { outDir: 'dist', sourcemap: false },
    server: { host: '0.0.0.0', allowedHosts: true },
  };
});
