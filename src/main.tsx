import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { getSupabaseClient } from './lib/supabase.ts';
import { syncFieldPushActor } from './lib/field-notifications.ts';
import './styles.css';

const gestureListener: AddEventListenerOptions = { capture: true, passive: false };
const preventPageZoom = (event: Event) => event.preventDefault();
// Safari emits gesture events and Chromium/Firefox send trackpad pinch as a Ctrl-wheel event.
document.addEventListener('gesturestart', preventPageZoom, gestureListener);
document.addEventListener('gesturechange', preventPageZoom, gestureListener);
document.addEventListener('wheel', event => {
  if (event.ctrlKey) preventPageZoom(event);
}, gestureListener);

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);

if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {
    // The app can still load online if the browser declines service workers.
  });
}

getSupabaseClient()?.auth.onAuthStateChange((event, session) => {
  if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
    void syncFieldPushActor(session?.user.id ?? null).catch(() => {});
  }
});
