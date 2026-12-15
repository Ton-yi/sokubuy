import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, after, beforeEach, afterEach, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
// @ts-expect-error -- shared JavaScript PGlite fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';

const fixture = new URL('../database/verify-v060-per-day-halls-and-separator.sql', import.meta.url);
let db: PGlite;
before(async () => {
  db = await openFullMigratedDatabase();
  const [setup] = (await readFile(fixture, 'utf8')).split(/^-- case: /m);
  await db.exec(setup);
});
beforeEach(async () => { await db.exec('savepoint guard'); });
afterEach(async () => { await db.exec('rollback to guard; release savepoint guard'); });
after(async () => { if (db) await db.close(); });

for (const daily of [true, false]) {
  test(`${daily ? 'daily' : 'whole-event'} hall removal records its event change and receipt together`, async () => {
    await db.exec('set constraints all immediate');
    await db.exec(`do $$ declare f fixture; op uuid:=gen_random_uuid(); result jsonb; begin
      select * into strict f from fixture;
      set local role authenticated;
      result:=public.detach_activity_map_location(f.team,f.ev,'hall',f.west,op,true,1${daily ? ',f.day1' : ''});
      assert result @> '{"removed":true,"activeTaskCount":1}', result::text;
      reset role;
      assert exists(select from public.event_changes c join public.operation_receipts r
        using(team_id,event_id,revision,op_id) where (c.team_id,c.event_id,c.op_id)=(f.team,f.ev,op)
          and c.command_type='detach_activity_map_location' and r.outcome='accepted' and r.response=result);
    end $$`);
    await db.exec('set constraints all immediate');
  });
}

test('map RPCs leave protected tables unwritable by application roles', async () => {
  const grants = await db.query(`
    select grantee, relation, privilege from unnest(array['authenticated','anon']) grantee
    cross join unnest(array['private.event_map_halls','private.map_drafts','private.map_draft_versions',
      'public.event_maps','public.event_booths']) relation
    cross join unnest(array['INSERT','UPDATE','DELETE']) privilege
    where has_table_privilege(grantee,relation,privilege)`);
  assert.deepEqual(grants.rows, []);
});

test('all-days supports an undated event and daily commands reject a removed date', async () => {
  await db.exec(`do $$ declare f fixture; target uuid:=gen_random_uuid(); d date; result jsonb; begin
    select * into strict f from fixture;
    d:=f.day2+1;
    insert into public.events(team_id,id,name) values(f.team,target,'Undated event');
    set local role authenticated;
    result:=public.attach_event_map_hall_all_days(f.team,target,f.east,gen_random_uuid());
    assert jsonb_array_length(result)=1 and result->0->>'event_day' is null;
    perform public.set_event_days(f.team,f.ev,array[f.day1,f.day2,d],1);
    perform public.set_event_days(f.team,f.ev,array[f.day1,f.day2],2);
    begin
      perform public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,1,d);
      assert false, 'detached a cancelled date';
    exception when invalid_parameter_value then null; end;
    begin
      perform public.attach_event_map_hall_for_day(f.team,f.ev,f.east,gen_random_uuid(),d);
      assert false, 'attached a cancelled date';
    exception when invalid_parameter_value then null; end;
    reset role;
    assert exists(select from private.event_map_halls where event_id=target and event_day is null);
  end $$`);
});

test('whole-event removal also protects maps and drafts on a frozen day without tasks', async () => {
  await db.exec(`do $$ declare f fixture; source hall_maps; result jsonb; begin
    select * into strict f from fixture;
    select * into strict source from hall_maps where hall=f.west and day=f.day1;
    set local role authenticated;
    perform public.copy_activity_draft_to_day(f.team,f.ev,f.west,source.draft,1,f.day2,gen_random_uuid(),0);
    reset role;
    insert into private.field_settlement_versions(
      team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor
    ) values(f.team,f.ev,f.day2,1,'freeze',f.owner_id,'Owner','C109','[]','[]',0);
    set local role authenticated;
    result:=public.detach_activity_map_location(f.team,f.ev,'hall',f.west,gen_random_uuid(),true,1);
    assert result @> '{"reason":"settled_tasks","removed":false}', result::text;
    reset role;
    assert exists(select from public.event_maps where event_id=f.ev and hall_id=f.west and event_day=f.day2);
    assert exists(select from private.map_drafts where event_id=f.ev and hall_id=f.west and event_day=f.day2 and archived_at is null);
  end $$`);
});

test('stale or conflicting cross-day publication rolls back staged draft versions and receipts', async () => {
  await db.exec(`do $$ declare f fixture; source hall_maps; target hall_maps; config_before jsonb;
    versions_before jsonb; receipts_before integer; revision_before integer; op uuid:=gen_random_uuid();
  begin
    select * into strict f from fixture;
    select * into strict source from hall_maps where hall=f.east and day=f.day1;
    select * into strict target from hall_maps where hall=f.east and day=f.day2;
    select to_jsonb(c),c.revision into strict config_before,revision_before from private.event_map_halls c where c.draft_id=target.draft;
    select jsonb_agg(to_jsonb(v) order by v.revision) into versions_before from private.map_draft_versions v where v.draft_id=target.draft;
    select count(*) into receipts_before from private.map_asset_command_receipts where event_id=f.ev;
    set local role authenticated;
    begin
      perform public.copy_activity_draft_to_day(f.team,f.ev,f.east,source.draft,1,f.day2,op,0);
      assert false, 'accepted a stale target revision';
    exception when sqlstate 'PT409' then null; end;
    begin
      perform public.copy_activity_draft_to_day(f.team,f.ev,f.east,source.draft,1,f.day2,op,revision_before);
      assert false, 'published over a live map';
    exception when unique_violation then null; end;
    reset role;
    assert config_before=(select to_jsonb(c) from private.event_map_halls c where c.draft_id=target.draft);
    assert versions_before=(select jsonb_agg(to_jsonb(v) order by v.revision) from private.map_draft_versions v where v.draft_id=target.draft);
    assert receipts_before=(select count(*) from private.map_asset_command_receipts where event_id=f.ev);
  end $$`);
});
