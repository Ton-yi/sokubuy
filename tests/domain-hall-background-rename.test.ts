import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { renameHallMapBackground, validateHallBackgroundName } from '../src/lib/cloud-map-drafts.ts';
import { buildHallMapBackgroundDraft, resolveHallMapBackgroundFilename } from '../src/lib/hall-map-background-download.ts';

const scope = { teamId: crypto.randomUUID(), userId: crypto.randomUUID(), localScope: 'team' };
const hallId = crypto.randomUUID();
const imageHash = 'a'.repeat(64);
const operationId = crypto.randomUUID();

test('background names trim surrounding whitespace, count Unicode code points and reject control characters', () => {
  assert.equal(validateHallBackgroundName('　北館 🙂　'), '北館 🙂');
  assert.equal(validateHallBackgroundName('🙂'.repeat(200)), '🙂'.repeat(200));
  for (const name of ['', '　 ', '🙂'.repeat(201), 'bad\nname', '\tname', 'name\u007f', 'n\u0085m']) {
    assert.throws(() => validateHallBackgroundName(name));
  }
});

test('rename uses the current team and hall and the returned name feeds both template and download', async () => {
  const signal = new AbortController().signal;
  const canonical = '東館/入口';
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'session' } } }) },
    rpc(rpc: string, args: Record<string, unknown>) {
      assert.equal(rpc, 'rename_hall_map_background');
      assert.deepEqual(args, { p_team_id: scope.teamId, p_hall_id: hallId, p_image_hash: imageHash,
        p_name: canonical, p_operation_id: operationId });
      return { setHeader(header: string, value: string) {
        assert.deepEqual([header, value], ['Authorization', 'Bearer session']);
        return { abortSignal(sent: AbortSignal) {
          assert.equal(sent, signal);
          return { data: { teamId: scope.teamId, hallId, imageHash, name: canonical } };
        } };
      } };
    },
  } as unknown as SupabaseClient;
  const name = await renameHallMapBackground(client, scope, { hallId, imageHash, operationId, name: ' ' + canonical + ' ' }, signal);
  const row = { background: { name, width: 2, height: 2, opacity: 1 }, imageHash, imagePath: 'original' };
  assert.equal(buildHallMapBackgroundDraft(row).file.background?.name, canonical);
  assert.equal(resolveHallMapBackgroundFilename(row.background.name, 'image/png'), '東館-入口.png');
});
