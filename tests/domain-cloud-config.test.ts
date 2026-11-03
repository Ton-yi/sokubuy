import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCloudConfig } from '../src/lib/cloud-config.ts';

const valid = {
  VITE_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_fixture_public_key',
};

test('cloud configuration remains unconfigured until both public connection values exist', () => {
  for (const input of [{}, { VITE_SUPABASE_URL: valid.VITE_SUPABASE_URL }, { VITE_SUPABASE_PUBLISHABLE_KEY: valid.VITE_SUPABASE_PUBLISHABLE_KEY }]) {
    assert.equal(parseCloudConfig(input).status, 'unconfigured');
  }
});

test('only hosted HTTPS project origins and public publishable keys are accepted', () => {
  for (const url of [
    'http://abcdefghijklmnopqrst.supabase.co', 'https://abcdefghijklmnopqrst.supabase.co.attacker.test',
    'https://supabase.co', 'https://user:password@abcdefghijklmnopqrst.supabase.co',
    'https://abcdefghijklmnopqrst.supabase.co/rest/v1', 'https://abcdefghijklmnopqrst.supabase.co?key=value',
    'https://abcdefghijklmnopqrst.supabase.co#token', 'https://abcdefghijklmnopqrst.supabase.co:8443',
    'https://127.0.0.1', 'invalid',
  ]) assert.equal(parseCloudConfig({ ...valid, VITE_SUPABASE_URL: url }).status, 'invalid');
  for (const key of ['sb_secret_test_fixture_secret_key', 'eyJhbGciOiJIUzI1NiJ9.fixture', 'sb_publishable_', 'sb_publishable_key with spaces']) {
    const result = parseCloudConfig({ ...valid, VITE_SUPABASE_PUBLISHABLE_KEY: key });
    assert.equal(result.status, 'invalid');
    assert.ok(!JSON.stringify(result).includes(key));
  }
});

test('a configured environment is explicit and the project origin is canonical', () => {
  const staging = parseCloudConfig({ ...valid, VITE_SUPABASE_URL: valid.VITE_SUPABASE_URL + '/' });
  assert.equal(staging.status, 'configured');
  assert.equal(staging.environment, 'staging');
  if (staging.status === 'configured') {
    assert.equal(staging.url, valid.VITE_SUPABASE_URL);
    assert.equal(staging.projectRef, 'abcdefghijklmnopqrst');
  }
  assert.equal(parseCloudConfig({ ...valid, VITE_APP_ENVIRONMENT: 'production' }).environment, 'production');
  assert.equal(parseCloudConfig({ ...valid, VITE_APP_ENVIRONMENT: 'development' }).status, 'invalid');
});
