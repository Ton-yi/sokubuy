import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { accountAvatarPath, accountDisplayName, checkAccountAvatar, saveAccountProfile, uploadAccountAvatar } from '../src/lib/account-profile.ts';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const path = `${owner}/20000000-0000-4000-8000-000000000001.png`;
const user = (metadata: Record<string, unknown>, id = owner) => ({ id, user_metadata: metadata } as User);
const service = { url: 'https://project.supabase.co', publishableKey: 'test-publishable' };
function sessionClient(current: () => string) {
  return { auth: { getSession: async () => ({ data: { session: { user: { id: current() }, access_token: `token-${current()}` } }, error: null }) } } as unknown as SupabaseClient;
}

test('profile names prefer normalized personal name and avatar paths stay with their owner', () => {
  assert.equal(accountDisplayName(user({ display_name: '  Ａlice  ', full_name: 'Provider' })), 'Alice');
  assert.equal(accountDisplayName(user({ display_name: '\n', full_name: 'Provider' })), 'Provider');
  assert.equal(accountDisplayName(user({ display_name: 123, name: 'Legacy' })), 'Legacy');
  assert.equal(accountAvatarPath(user({ avatar_storage_path: path })), path);
  assert.equal(accountAvatarPath(user({ avatar_storage_path: path }, other)), undefined);
  assert.equal(accountAvatarPath(user({ avatar_storage_path: 'https://external.test/avatar.png' })), undefined);
});

test('profile upload accepts only bounded supported images', () => {
  assert.equal(checkAccountAvatar({ type: 'image/png', size: 5 * 1024 * 1024 }), 'png');
  for (const value of [{ type: 'image/svg+xml', size: 100 }, { type: 'image/png', size: 0 }, { type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 }]) {
    assert.throws(() => checkAccountAvatar(value), /5 MB/);
  }
});

test('profile save pins original bearer and changes only requested metadata', async () => {
  const previousFetch = globalThis.fetch;
  let sent: unknown;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://project.supabase.co/auth/v1/user');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer token-${owner}`);
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify(user({ display_name: 'Alice', avatar_storage_path: path, full_name: 'Provider' })), { status: 200 });
  };
  try {
    const saved = await saveAccountProfile(sessionClient(() => owner), service, owner, { displayName: ' Ａlice ', avatarPath: path });
    assert.equal(saved.id, owner);
    assert.deepEqual(sent, { data: { display_name: 'Alice', avatar_storage_path: path } });
  } finally { globalThis.fetch = previousFetch; }
});

test('account switch rejects profile response and cannot retarget the metadata write', async () => {
  const previousFetch = globalThis.fetch;
  let current = owner;
  globalThis.fetch = async (_url, init) => {
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer token-${owner}`);
    current = other;
    return new Response(JSON.stringify(user({ display_name: 'Alice' })), { status: 200 });
  };
  try {
    await assert.rejects(saveAccountProfile(sessionClient(() => current), service, owner, { displayName: 'Alice' }), /登录账号已变化/);
  } finally { globalThis.fetch = previousFetch; }
});

test('invalid names, foreign image paths and changed accounts fail before a profile write', async () => {
  await assert.rejects(saveAccountProfile(sessionClient(() => owner), service, owner, { displayName: '' }), /显示名/);
  await assert.rejects(saveAccountProfile(sessionClient(() => owner), service, owner, { displayName: 'Alice', avatarPath: path.replace(owner, other) }), /头像归属/);
  await assert.rejects(saveAccountProfile(sessionClient(() => other), service, owner, { displayName: 'Alice' }), /登录账号已变化/);
});

test('avatar upload stays pinned and fails closed if the account changes during upload', async () => {
  let current = owner;
  const client = sessionClient(() => current);
  Object.assign(client, { storage: { from: () => ({ setHeader: (_name: string, value: string) => ({ upload: async (target: string, _file: File, options: { upsert: boolean }) => {
    assert.equal(value, `Bearer token-${owner}`);
    assert.equal(target, path);
    assert.equal(options.upsert, false);
    current = other;
    return { error: null };
  } }) }) } });
  await assert.rejects(uploadAccountAvatar(client, owner, new File(['image'], 'avatar.png', { type: 'image/png' }), path), /登录账号已变化/);
});
