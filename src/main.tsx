import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { getSupabaseClient } from './lib/supabase.ts';
import { discardOtherFieldMediaActors } from './lib/field-media-cache.ts';
import { syncFieldImageByteActor } from './lib/field-image-bytes.ts';
import { clearFieldOfflineReadCache } from './lib/field-offline-read-cache.ts';
import { syncFieldPushActor } from './lib/field-notifications.ts';
import { initAppearance } from './lib/appearance.ts';
import { captureInitialCleanRoute } from './lib/clean-routes.ts';
import { initLocale } from './i18n/index.ts';
import { installChunkLoadRecovery } from './lib/chunk-load-recovery.ts';
import './styles/ui-foundation.css';

initAppearance();
initLocale();
if (typeof performance !== 'undefined' && typeof performance.setResourceTimingBufferSize === 'function') {
  try { performance.setResourceTimingBufferSize(1000); } catch { /* ignore */ }
}
installChunkLoadRecovery();
// Synchronously capture and scrub `/join/...` credentials BEFORE any Supabase client is created so
// `detectSessionInUrl` never confuses an invitation `?code=` with an OAuth PKCE callback on `/`.
const initialCleanRoute = captureInitialCleanRoute();

const gestureListener: AddEventListenerOptions = { capture: true, passive: false };
const preventPageZoom = (event: Event) => event.preventDefault();
// Safari emits gesture events and Chromium/Firefox send trackpad pinch as a Ctrl-wheel event.
document.addEventListener('gesturestart', preventPageZoom, gestureListener);
document.addEventListener('gesturechange', preventPageZoom, gestureListener);
document.addEventListener('wheel', event => {
  if (event.ctrlKey) preventPageZoom(event);
}, gestureListener);

createRoot(document.getElementById('root')!).render(<React.StrictMode><App initialCleanRoute={initialCleanRoute} /></React.StrictMode>);

if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {
    // The app can still load online if the browser declines service workers.
  });
}

let staffSessionSyncStarted = false;

function startStaffSessionSync() {
  if (staffSessionSyncStarted) return;
  staffSessionSyncStarted = true;
  const client = getSupabaseClient();
  client?.auth.onAuthStateChange((event, session) => {
    if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
      discardOtherFieldMediaActors(client, session?.user.id ?? null);
      void syncFieldImageByteActor(client, session?.user.id ?? null);
      // Only wipe all offline read snapshots on explicit SIGNED_OUT; an offline cold start
      // with an expired access token emits INITIAL_SESSION with a null session and still needs
      // the persisted cache until online re-verification runs.
      if (event === 'SIGNED_OUT') {
        void clearFieldOfflineReadCache();
      } else if (session?.user.id) {
        void clearFieldOfflineReadCache({ keepUserId: session.user.id });
      }
      void syncFieldPushActor(session?.user.id ?? null).catch(() => {});
    }
  });
}

function isAnonymousPortalHash(hash: string): boolean {
  const base = hash.split('?')[0];
  return hash.startsWith('#p/') || hash.startsWith('#i/') || hash.startsWith('#portal=') || hash.startsWith('#intake=') || base === '#ux-lab';
}

// 客户免登录 #p/ / #i/（及旧版 #portal= / #intake=）页面只使用无持久会话的匿名客户端；直接打开时不唤醒员工登录态、缓存或推送同步。
if (!isAnonymousPortalHash(window.location.hash)) {
  startStaffSessionSync();
} else {
  const onLeavePortal = () => {
    if (isAnonymousPortalHash(window.location.hash)) return;
    window.removeEventListener('hashchange', onLeavePortal);
    startStaffSessionSync();
  };
  window.addEventListener('hashchange', onLeavePortal);
}
