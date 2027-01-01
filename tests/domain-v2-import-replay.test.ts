import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
// @ts-expect-error -- shared JavaScript PGlite fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';
import type { CloudDemandFile } from '../src/lib/cloud-demand-file.ts';
import {
  applyAllOccupiedHalfAlignments, buildCloudDemandPreviewDocument, buildOccupiedHalfAlignmentPlan,
  serializeCloudDemandOverrides, type CloudDemandPreview, type CloudDemandTask,
} from '../src/lib/cloud-demand.ts';

const images = (alt: string) => [{ url: `https://example.test/${alt}.png`, alt }];

function documentFor(codes: string[], seed = false): CloudDemandFile {
  const customerRef = seed ? 'owner' : 'buyer';
  const booths = codes.map((boothCode, i) => ({
    boothCode, boothRef: `stand-${i}`, day: 1, venueName: 'Tokyo', hallName: 'East',
    boothImage: seed ? [] : images(`catalog-${i}`), boothURL: null,
  }));
  return {
    format: 'stallrun.demand-import.v2', currency: 'JPY', sourceSystem: 'replay-test',
    customers: [{ customerRef, displayName: customerRef }], booths,
    boothCustomerNotes: seed ? [] : booths.map(({ boothRef }) => ({
      boothRef, customerRef, note: boothRef, images: images(boothRef),
    })),
    requests: booths.flatMap(({ boothRef }) => (seed ? ['seed'] : ['book', 'disc']).map(itemName => ({
      externalRequestId: boothRef + itemName, boothRef, customerRef, itemName,
      quantityRequested: 1, unitLabel: '件', maxUnitPriceMinor: null, priority: 'normal' as const,
      requestImage: seed ? [] : images(itemName), note: itemName,
    }))),
  };
}

test('v2 RPC: aligned ab → a and a/b → ab retain every request and attachment on unchanged source replay', async () => {
  const db: PGlite = await openFullMigratedDatabase();
  try {
    await db.exec(`begin;
      do $$
      declare
        u uuid := gen_random_uuid(); t uuid := gen_random_uuid(); e uuid := gen_random_uuid();
        v uuid := gen_random_uuid(); h uuid := gen_random_uuid(); draft uuid := gen_random_uuid();
        cells jsonb;
      begin
        insert into auth.users(id) values(u);
        insert into public.teams(id,name,created_by) values(t,'Replay',u);
        insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values(t,u,'owner','member','Owner');
        insert into public.events(id,team_id,name) values(e,t,'Replay');
        insert into public.venues(id,team_id,name) values(v,t,'Tokyo');
        insert into public.halls(id,team_id,venue_id,name) values(h,t,v,'East');
        perform set_config('request.jwt.claim.sub',u::text,true);
        perform set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated','is_anonymous',false)::text,true);
        perform set_config('test.team',t::text,true);
        perform set_config('test.event',e::text,true);
        set local role authenticated;
        perform public.set_event_days(t,e,array[date '2099-01-01'],0);
        select jsonb_agg(jsonb_build_object('id','q'||i,'prefix','Q','number',10+i,'split','double',
          'splitDirection','vertical','geometry',jsonb_build_object('x',i*0.2,'y',0,'width',0.1,'height',0.1)))
          into cells from generate_series(0,2) i;
        perform public.save_map_draft(t,null,draft,0,jsonb_build_object('format','stallrun.map-template.v1',
          'name','Replay','numbering','{"format":"hyphenated","numberWidth":2}'::jsonb,'cells',cells),
          jsonb_build_object('venueId',v,'venueName','Tokyo','hallId',h,'hallName','East'),null,gen_random_uuid());
        perform public.apply_activity_map_for_day(t,e,h,draft,1,0,gen_random_uuid(),date '2099-01-01');
      end $$;`);
    const scope = "current_setting('test.team')::uuid,current_setting('test.event')::uuid";
    const preview = async (doc: CloudDemandFile, overrides: object = {}) =>
      (await db.query<{ result: CloudDemandPreview }>(`select public.preview_demand_import(${scope},$1,$2) as result`,
        [doc, overrides])).rows[0].result;
    const commit = async (batch: CloudDemandPreview) => {
      assert.equal(batch.canCommit, true, JSON.stringify(batch.rows));
      return (await db.query<{ result: { added: number; duplicates: number } }>(
        `select public.commit_demand_import(${scope},$1) as result`, [batch.batchId])).rows[0].result;
    };
    const tasks = async () => (await db.query<{ item: CloudDemandTask }>(
      `select item from public.list_demand_tasks(${scope}) item`)).rows.map(r => r.item);
    const targets = ['Q-10a', 'Q-11ab', 'Q-12ab'];
    assert.equal((await commit(await preview(documentFor(targets, true)))).added, 3);
    const source = documentFor(['Q-10ab', 'Q-11a', 'Q-12b']);
    const pristine = structuredClone(source);
    const first = await preview(source);
    const plan = buildOccupiedHalfAlignmentPlan(first.rows, await tasks());
    assert.equal(plan.alignableBoothCount, 3, JSON.stringify(first.rows));
    const { rewrites, overrides } = applyAllOccupiedHalfAlignments(plan, new Map(), new Map());
    const aligned = buildCloudDemandPreviewDocument(source, { rewrites });
    assert.equal((await commit(await preview(aligned, serializeCloudDemandOverrides(overrides)))).added, 6);
    assert.deepEqual(source, pristine);
    const stored = (await tasks()).filter(task => task.customerRef === 'buyer');
    assert.equal(stored.length, 6);
    for (const [i, code] of targets.entries()) {
      const matched = stored.filter(task => task.boothCode === code);
      assert.deepEqual(matched.map(task => task.itemName).sort(), ['book', 'disc']);
      for (const task of matched) {
        assert.equal(task.boothCustomerNote, 'stand-' + i);
        assert.deepEqual(task.importedOrderNote?.images, images('stand-' + i));
        assert.deepEqual(task.boothImage, images('catalog-' + i));
        assert.deepEqual(task.catalogImages?.[0], images('catalog-' + i)[0]);
        assert.deepEqual(task.requestImage, images(task.itemName));
        assert.equal(task.note, task.itemName);
      }
    }
    const second = await preview(pristine);
    assert.deepEqual(second.rows.map(r => r.status), Array(6).fill('duplicate'));
    const replayed = await commit(second);
    assert.equal(replayed.added, 0);
    assert.equal(replayed.duplicates, 6);
    assert.equal((await tasks()).length, 9);
    const extended = structuredClone(pristine);
    extended.requests.push({ ...extended.requests[2], externalRequestId: 'new-item' });
    const mixed = await preview(extended);
    assert.deepEqual(mixed.rows.slice(0, 6).map(r => r.status), Array(6).fill('duplicate'));
    assert.equal(mixed.canCommit, false);
    assert.equal(mixed.rows[6].conflictReason, 'occupied_half');
    // The seed was imported as ab, without a source-half alignment. Changing
    // it to one of its halves is a real edit even though the IDs overlap.
    const changedSeed = await preview(documentFor(['Q-10a', 'Q-11b', 'Q-12ab'], true));
    assert.equal(changedSeed.rows[1].status, 'conflict');
    for (const change of [
      (doc: CloudDemandFile) => { doc.requests[2].quantityRequested++; },
      (doc: CloudDemandFile) => { doc.booths[1].boothCode = 'Q-11b'; },
      (doc: CloudDemandFile) => { doc.booths[1].boothImage = images('changed'); },
      (doc: CloudDemandFile) => { doc.boothCustomerNotes[1].note = 'changed'; },
      (doc: CloudDemandFile) => { doc.boothCustomerNotes[1].images = images('changed'); },
      (doc: CloudDemandFile) => { doc.requests[2].requestImage = images('changed'); },
    ]) {
      const changed = structuredClone(pristine);
      change(changed);
      const rejected = await preview(changed);
      assert.equal(rejected.canCommit, false);
      assert.equal(rejected.rows[2].status, 'conflict');
    }
  } finally {
    await db.close();
  }
});
