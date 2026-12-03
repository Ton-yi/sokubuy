import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import {
  ACCOUNT_BIO_MAX_IMAGES,
  ACCOUNT_BIO_MAX_LENGTH,
  accountAvatarCleared,
  accountAvatarPath,
  accountDisplayName,
  accountGoogleAvatarUrl,
  checkAccountAvatar,
  isAccountAvatarSourcePath,
  isAccountBioImagePath,
  loadMemberAvatarEntries,
  loadMemberProfileCard,
  loadMyAccountProfile,
  normalizeAccountBio,
  resetGoogleAvatarSyncAttemptsForTests,
  saveAccountProfile,
  saveMyAccountProfile,
  syncGoogleAccountAvatar,
  uploadAccountAvatar,
  uploadAccountMedia,
} from '../src/lib/account-profile.ts';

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

test('avatar cleared marker, Google fallback URL and subpath validators enforce strict boundaries', () => {
  const sourcePath = `${owner}/source/20000000-0000-4000-8000-000000000002.webp`;
  const bioPath = `${owner}/bio/20000000-0000-4000-8000-000000000003.webp`;

  assert.equal(isAccountAvatarSourcePath(owner, sourcePath), true);
  assert.equal(isAccountAvatarSourcePath(other, sourcePath), false);
  assert.equal(isAccountAvatarSourcePath(owner, path), false);

  assert.equal(isAccountBioImagePath(owner, bioPath), true);
  assert.equal(isAccountBioImagePath(other, bioPath), false);
  assert.equal(isAccountBioImagePath(owner, sourcePath), false);

  // Google fallback URL applies only when no custom avatar and not actively cleared.
  assert.equal(
    accountGoogleAvatarUrl(user({ avatar_url: 'https://lh3.googleusercontent.com/a/photo' })),
    'https://lh3.googleusercontent.com/a/photo',
  );
  assert.equal(
    accountGoogleAvatarUrl(user({ picture: 'https://lh3.googleusercontent.com/a/pic' })),
    'https://lh3.googleusercontent.com/a/pic',
  );
  assert.equal(
    accountGoogleAvatarUrl(user({ avatar_url: 'http://insecure.example/a.png' })),
    undefined,
  );
  assert.equal(
    accountGoogleAvatarUrl(user({ avatar_storage_path: path, avatar_url: 'https://lh3.googleusercontent.com/a/photo' })),
    undefined,
  );
  const clearedUser = user({ avatar_storage_path: path, avatar_url: 'https://lh3.googleusercontent.com/a/photo', avatar_cleared: true });
  assert.equal(accountAvatarCleared(clearedUser), true);
  assert.equal(accountAvatarPath(clearedUser), undefined);
  assert.equal(accountGoogleAvatarUrl(clearedUser), undefined);

  assert.equal(normalizeAccountBio('  你好\r\n跑摊  '), '你好\n跑摊');
  assert.throws(() => normalizeAccountBio('a'.repeat(ACCOUNT_BIO_MAX_LENGTH + 1)), /2000/);
});

test('removing avatar writes avatar_storage_path null and avatar_cleared true', async () => {
  const previousFetch = globalThis.fetch;
  let sent: unknown;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(String(init?.body));
    return new Response(
      JSON.stringify(user({ display_name: 'Alice', avatar_storage_path: null, avatar_cleared: true })),
      { status: 200 },
    );
  };
  try {
    const saved = await saveAccountProfile(sessionClient(() => owner), service, owner, {
      displayName: 'Alice',
      avatarPath: null,
    });
    assert.deepEqual(sent, { data: { display_name: 'Alice', avatar_storage_path: null, avatar_cleared: true } });
    assert.equal(accountAvatarPath(saved), undefined);
    assert.equal(accountAvatarCleared(saved), true);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('uploadAccountMedia enforces source and bio subpaths and rejects mismatched folders', async () => {
  const uploaded: string[] = [];
  const client = sessionClient(() => owner);
  Object.assign(client, {
    storage: {
      from: () => ({
        setHeader: () => ({
          upload: async (target: string) => {
            uploaded.push(target);
            return { error: null };
          },
        }),
      }),
    },
  });
  const file = new File([new Uint8Array([137, 80, 78, 71])], 'sample.png', { type: 'image/png' });
  const sourcePath = `${owner}/source/20000000-0000-4000-8000-000000000010.png`;
  const bioPath = `${owner}/bio/20000000-0000-4000-8000-000000000011.png`;
  await uploadAccountMedia(client, owner, file, sourcePath, 'source');
  await uploadAccountMedia(client, owner, file, bioPath, 'bio');
  assert.deepEqual(uploaded, [sourcePath, bioPath]);
  await assert.rejects(uploadAccountMedia(client, owner, file, bioPath, 'source'), /头像归属/);
  await assert.rejects(uploadAccountMedia(client, owner, file, sourcePath, 'bio'), /简介图片归属/);
});

test('syncGoogleAccountAvatar fetches, uploads and persists avatar once while respecting cleared/CORS guards', async () => {
  resetGoogleAvatarSyncAttemptsForTests();
  const previousFetch = globalThis.fetch;
  const googleUrl = 'https://lh3.googleusercontent.com/a/new-user';
  // Minimal 1x1 valid PNG (67 bytes) so detectType + prepareUploadImage passes in Node without Canvas.
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
    'base64',
  );
  const uploadedPaths: string[] = [];
  let metadataPayload: unknown;
  const client = sessionClient(() => owner);
  Object.assign(client, {
    storage: {
      from: () => ({
        setHeader: () => ({
          upload: async (target: string) => {
            uploadedPaths.push(target);
            return { error: null };
          },
        }),
      }),
    },
  });
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href === googleUrl) {
      assert.equal(init?.referrerPolicy, 'no-referrer');
      assert.equal(init?.credentials, 'omit');
      return new Response(tinyPng, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    assert.equal(href, 'https://project.supabase.co/auth/v1/user');
    metadataPayload = JSON.parse(String(init?.body));
    const savedPath = (metadataPayload as { data: { avatar_storage_path: string } }).data.avatar_storage_path;
    return new Response(JSON.stringify(user({ display_name: 'Google User', avatar_url: googleUrl, avatar_storage_path: savedPath, avatar_cleared: false })), { status: 200 });
  };
  try {
    const googleUser = user({ display_name: 'Google User', avatar_url: googleUrl });
    const synced = await syncGoogleAccountAvatar(client, service, googleUser);
    assert.ok(synced);
    assert.equal(uploadedPaths.length, 1);
    assert.equal(synced.avatarPath, uploadedPaths[0]);
    assert.equal(accountAvatarPath(synced.user), uploadedPaths[0]);

    // Second call with the same user/url is deduplicated in-session.
    const duplicate = await syncGoogleAccountAvatar(client, service, googleUser);
    assert.equal(duplicate, undefined);
    assert.equal(uploadedPaths.length, 1);

    // Cleared users never auto-sync Google avatars.
    resetGoogleAvatarSyncAttemptsForTests();
    const skipped = await syncGoogleAccountAvatar(client, service, user({ avatar_url: googleUrl, avatar_cleared: true }));
    assert.equal(skipped, undefined);
  } finally {
    globalThis.fetch = previousFetch;
    resetGoogleAvatarSyncAttemptsForTests();
  }
});

test('account profile and member profile card RPC wrappers validate responses and enforce boundaries', async () => {
  const bioPath = `${owner}/bio/20000000-0000-4000-8000-000000000020.webp`;
  const sourcePath = `${owner}/source/20000000-0000-4000-8000-000000000021.webp`;
  let rpcResponse: { data: unknown; error: { code: string; message: string } | null } = { data: null, error: null };
  const calls: Array<{ name: string; args: unknown }> = [];
  const client = sessionClient(() => owner);
  Object.assign(client, {
    rpc: (name: string, args?: unknown) => {
      calls.push({ name, args });
      return {
        setHeader: () => ({
          abortSignal: () => Promise.resolve(rpcResponse),
          then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
            Promise.resolve(rpcResponse).then(resolve, reject),
        }),
      };
    },
  });

  // Pre-migration graceful fallback on loadMyAccountProfile.
  rpcResponse = { data: null, error: { code: 'PGRST202', message: 'Not found' } };
  const pending = await loadMyAccountProfile(client, owner);
  assert.equal(pending.migrationPending, true);
  assert.equal(pending.bio, '');

  // Save and load profile details.
  rpcResponse = {
    data: {
      userId: owner,
      bio: '东馆常驻',
      bioImages: [bioPath, `${other}/bio/20000000-0000-4000-8000-000000000099.webp`],
      avatarSourcePath: sourcePath,
      avatarCropState: { x: 10, y: 20, size: 100, imageWidth: 400, imageHeight: 300 },
      updatedAt: '2026-12-03T00:00:00Z',
    },
    error: null,
  };
  const saved = await saveMyAccountProfile(client, owner, {
    bio: '  东馆常驻  ',
    bioImages: [bioPath],
    avatarSourcePath: sourcePath,
    avatarCropState: { x: 10, y: 20, size: 100, imageWidth: 400, imageHeight: 300 },
    updateAvatarSource: true,
  });
  assert.equal(saved.bio, '东馆常驻');
  assert.deepEqual(saved.bioImages, [bioPath]);
  assert.equal(saved.avatarSourcePath, sourcePath);

  // Rejects too many bio images before calling RPC.
  const tooMany = Array.from({ length: ACCOUNT_BIO_MAX_IMAGES + 1 }, (_, i) =>
    `${owner}/bio/20000000-0000-4000-8000-0000000000${String(30 + i).padStart(2, '0')}.webp`);
  await assert.rejects(saveMyAccountProfile(client, owner, { bio: '', bioImages: tooMany }), /最多/);

  // Member profile card 42501 denial surfaces friendly access message.
  rpcResponse = { data: null, error: { code: '42501', message: 'denied' } };
  await assert.rejects(loadMemberProfileCard(client, owner, other), /内部成员/);

  // Member avatar entries filter out foreign/malformed paths while keeping valid fallback URLs.
  rpcResponse = {
    data: [
      { userId: other, path: null, fallbackUrl: 'https://lh3.googleusercontent.com/a/teammate' },
      { userId: owner, path: path, fallbackUrl: null },
    ],
    error: null,
  };
  const entries = await loadMemberAvatarEntries(client, owner, [other, owner]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].fallbackUrl, 'https://lh3.googleusercontent.com/a/teammate');
  assert.equal(entries[1].path, path);
  assert.ok(calls.length >= 4);
});
