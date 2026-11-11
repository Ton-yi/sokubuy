import type { SupabaseClient } from '@supabase/supabase-js';
import { mapRequestBearer } from './map-request-auth.ts';

export type FieldPushState = {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  ready: boolean;
};

type BrowserRegistration = {
  userId: string;
  registration: ServiceWorkerRegistration;
  subscription: PushSubscription | null;
  publicKey: string | null;
};
type PushAccount = { publicKey: string | null; subscribed: boolean; subscriptionId: string | null };
const prepared = new WeakMap<SupabaseClient, BrowserRegistration>();
const cacheName = 'stallrun-field-push-v1';
const actorPath = '/__stallrun-field-push-actor';
const enrollmentPath = '/__stallrun-field-push-enrollment';
let actorUpdate = Promise.resolve();

function supported(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator
    && typeof Notification !== 'undefined' && typeof PushManager !== 'undefined'
    && typeof caches !== 'undefined';
}

function cacheURL(path: string): string {
  return new URL(path, location.origin).href;
}

async function setEnrollment(value: { userId: string; subscriptionId: string } | null): Promise<void> {
  const cache = await caches.open(cacheName);
  if (value) await cache.put(cacheURL(enrollmentPath), Response.json(value));
  else await cache.delete(cacheURL(enrollmentPath));
}

/** Invoke on INITIAL_SESSION, SIGNED_IN, and SIGNED_OUT from the shared auth listener. */
export function syncFieldPushActor(userId: string | null): Promise<void> {
  if (!supported()) return Promise.resolve();
  actorUpdate = actorUpdate.catch(() => {}).then(async () => {
    const cache = await caches.open(cacheName);
    if (userId) await cache.put(cacheURL(actorPath), Response.json({ userId }));
    else await cache.delete(cacheURL(actorPath));
    const registration = await navigator.serviceWorker.getRegistration();
    for (const item of await registration?.getNotifications() ?? []) {
      if (item.data?.stallrunField && item.data.userId !== userId) item.close();
    }
  });
  return actorUpdate;
}

async function pushAccount(
  client: SupabaseClient, userId: string, action: 'state' | 'enable' | 'disable',
  subscription: Record<string, string> | null, signal?: AbortSignal,
): Promise<PushAccount> {
  const bearer = await mapRequestBearer(client, userId, signal);
  const request = client.rpc('field_push_browser', {
    p_expected_user_id: userId, p_action: action, p_subscription: subscription,
  }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  await mapRequestBearer(client, userId, signal);
  if (error || !data || typeof data.subscribed !== 'boolean') {
    throw new Error('暂时无法更新推送通知。请稍后重试。');
  }
  return data as PushAccount;
}

async function activeRegistration(signal?: AbortSignal): Promise<ServiceWorkerRegistration | undefined> {
  const current = await navigator.serviceWorker.getRegistration();
  if (current?.active) return current;
  let timer: number | undefined;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 3000); }),
    ]);
  } finally {
    window.clearTimeout(timer);
    signal?.throwIfAborted();
  }
}

/** Loads the server key before the opt-in tap so subscribing can start in the gesture. */
export async function loadFieldPushState(
  client: SupabaseClient, userId: string, signal?: AbortSignal,
): Promise<FieldPushState> {
  if (!supported()) return { supported: false, permission: 'unsupported', subscribed: false, ready: false };
  const registration = await activeRegistration(signal);
  if (!registration) return { supported: true, permission: Notification.permission, subscribed: false, ready: false };
  const subscription = await registration.pushManager.getSubscription();
  const state = await pushAccount(client, userId, 'state', subscription ? { endpoint: subscription.endpoint } : null, signal);
  prepared.set(client, { userId, registration, subscription, publicKey: state.publicKey });
  const cache = await caches.open(cacheName);
  const enrollment = await (await cache.match(cacheURL(enrollmentPath)))?.json();
  return { supported: true, permission: Notification.permission,
    subscribed: state.subscribed && enrollment?.userId === userId && enrollment?.subscriptionId === state.subscriptionId
      && Notification.permission === 'granted', ready: Boolean(state.publicKey) };
}

function fromBase64Url(key: string): Uint8Array<ArrayBuffer> {
  const padded = key.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(key.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

function toBase64Url(key: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(key))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Call directly from the opt-in button's click handler. */
export async function enableFieldPush(client: SupabaseClient, userId: string): Promise<FieldPushState> {
  const setup = prepared.get(client);
  if (!setup?.publicKey || setup.userId !== userId) throw new Error('推送服务正在准备，请刷新设置后重试。');
  if (Notification.permission === 'denied') throw new Error('通知已在系统或浏览器设置中关闭。');
  const applicationServerKey = fromBase64Url(setup.publicKey);
  let subscription: PushSubscription;
  try {
    subscription = setup.subscription ?? await setup.registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey,
    });
  } catch {
    throw new Error('系统未允许推送。iPhone 请从主屏幕打开 StallRun 后再启用。');
  }
  if (subscription.options.applicationServerKey &&
    toBase64Url(subscription.options.applicationServerKey) !== setup.publicKey) {
    await subscription.unsubscribe();
    prepared.set(client, { ...setup, subscription: null });
    throw new Error('旧推送订阅已重置，请再次启用。');
  }
  const keys = subscription.toJSON().keys;
  if (!keys?.p256dh || !keys.auth) throw new Error('无法读取设备推送密钥。');
  const account = await pushAccount(client, userId, 'enable', {
    endpoint: subscription.endpoint, p256dh: keys.p256dh, auth: keys.auth,
    applicationServerKey: setup.publicKey,
  });
  if (!account.subscribed || !account.subscriptionId) throw new Error('设备推送尚未登记，请重试。');
  await setEnrollment({ userId, subscriptionId: account.subscriptionId });
  prepared.set(client, { ...setup, subscription });
  return { supported: true, permission: Notification.permission, subscribed: true, ready: true };
}

export async function disableFieldPush(client: SupabaseClient, userId: string): Promise<FieldPushState> {
  if (!supported()) return { supported: false, permission: 'unsupported', subscribed: false, ready: false };
  await mapRequestBearer(client, userId);
  const setup = prepared.get(client);
  const registration = setup?.userId === userId ? setup.registration : await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  await setEnrollment(null);
  if (subscription) {
    // Local opt-out takes effect even if the network is temporarily unavailable.
    await Promise.allSettled([
      subscription.unsubscribe(),
      pushAccount(client, userId, 'disable', { endpoint: subscription.endpoint }),
    ]);
  }
  for (const item of await registration?.getNotifications() ?? []) {
    if (item.data?.stallrunField) item.close();
  }
  if (setup?.userId === userId) prepared.set(client, {
    ...setup, subscription: await setup.registration.pushManager.getSubscription(),
  });
  return { supported: true, permission: Notification.permission, subscribed: false, ready: Boolean(setup?.publicKey) };
}
