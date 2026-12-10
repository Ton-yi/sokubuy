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
    build: {
      outDir: 'dist',
      sourcemap: false,
      rolldownOptions: {
        output: {
          // Stable vendor chunks (Vite 8 / Rolldown). Groups capture their dependencies recursively,
          // so React gets the highest priority: it is claimed first and never duplicated into, or
          // made circular with, the libraries that depend on it (Base UI, lucide-react).
          codeSplitting: {
            groups: [
              { name: 'vendor-react', test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/, priority: 50 },
              { name: 'vendor-supabase', test: /[\\/]node_modules[\\/]@supabase[\\/]/, priority: 40 },
              { name: 'vendor-base-ui', test: /[\\/]node_modules[\\/]@base-ui[\\/]/, priority: 30 },
              { name: 'vendor-icons', test: /[\\/]node_modules[\\/]lucide-react[\\/]/, priority: 20 },
              { name: 'vendor-dexie', test: /[\\/]node_modules[\\/]dexie[\\/]/, priority: 10 },
            ],
          },
        },
      },
    },
    server: { host: '0.0.0.0', allowedHosts: true },
  };
});
