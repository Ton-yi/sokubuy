import { readFile } from 'node:fs/promises';
import { after, afterEach, before, beforeEach, test } from 'node:test';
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
beforeEach(async () => { await db.exec('savepoint sep; set constraints all immediate'); });
afterEach(async () => { await db.exec('rollback to sep; release savepoint sep'); });
after(async () => { if (db) await db.close(); });

test('relocated tasks keep the physical destination across both formats and can subsequently move', async () => {
  await db.exec(`
    do $relocation$
    declare f fixture; origin hall_maps; dest hall_maps; requested boolean;
    begin
      select * into strict f from fixture;
      select * into strict origin from hall_maps where hall=f.west and day=f.day1;
      select * into strict dest from hall_maps where hall=f.east and day=f.day2;
      update public.booth_tasks set field_location_code='A01a',field_location_hall_id=dest.hall,field_location_day=dest.day
        where id=origin.task;
      foreach requested in array array[true,false] loop
        set local role authenticated;
        perform public.update_event_preferences(f.team,f.ev,jsonb_build_object('mapBoothHyphenated',requested));
        reset role;
        assert (select map_booth_hyphenated=requested from public.events where id=f.ev);
        assert (select mapped_booth_id=dest.booth and booth_code='A01a'
          from private.field_task_locations where task_id=origin.task) is true, 'relocated task lost its mapped destination or rewrote stored booth code';
      end loop;
      update public.booth_tasks set field_location_code='Replacement' where id=origin.task;
      assert (select mapped_booth_id is null and booth_code='Replacement' from private.field_task_locations where task_id=origin.task);
    end $relocation$;
  `);
});

test('detaching a legacy team-backed map keeps the current activity separator', async () => {
  await db.exec(`do $$ declare f fixture; source hall_maps; restored jsonb; begin
    select * into strict f from fixture;
    select * into strict source from hall_maps where hall=f.west and day=f.day1;
    update private.event_map_halls set draft_id=null,published_draft_revision=null,
      applied_template_id=source.template,applied_template_revision=1,applied_template_at=now() where draft_id=source.draft;
    set local role authenticated;
    perform public.update_event_preferences(f.team,f.ev,'{"mapBoothHyphenated":true}');
    restored:=public.ensure_activity_map_template(f.team,f.ev,source.hall,source.day,gen_random_uuid());
    reset role;
    assert (select map_booth_hyphenated from public.events where id=f.ev) is true;
    assert restored#>>'{draft,file,numbering,format}'='compact';
    assert (select file#>>'{numbering,format}'='compact' from private.map_draft_versions where draft_id=source.template and revision=1);
  end $$`);
});

test('upgrading historical unnumbered, hyphenated and mixed events preserves their published booths', async () => {
  const migration = new URL('../supabase/migrations/20261216020000_v060_per_day_halls_and_map_separator.sql', import.meta.url);
  const backfill = (await readFile(migration, 'utf8')).match(/do \$existing\$[\s\S]*?end \$existing\$;/)?.[0];
  if (!backfill) throw new Error('Historical separator backfill missing');
  await db.exec(`
    set constraints all deferred;
    create temporary table historical_maps(kind text, hall uuid, ev uuid, booth uuid);
    do $$ declare
      f fixture; scenario text; fmt text; target uuid; template_id uuid; version_id uuid; map_id uuid;
      booth_id uuid; counter integer; hall_id uuid; cells jsonb; rules jsonb; units jsonb;
    begin
      select * into strict f from fixture;
      foreach scenario in array array['unnumbered','hyphenated','compact','mixed'] loop
        target:=gen_random_uuid();
        insert into public.events(team_id,id,name) values(f.team,target,scenario);
        for counter in 1..(case when scenario='mixed' then 2 else 1 end) loop
          hall_id:=case counter when 1 then f.east else f.west end;
          fmt:=case when scenario='mixed' then case counter when 1 then 'hyphenated' else 'compact' end else scenario end;
          cells:='[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0,"y":0,"width":0.1,"height":0.1}}]';
          rules:=jsonb_build_object('format',case fmt when 'unnumbered' then 'compact' else fmt end,'numberWidth',2);
          units:=private.derive_event_map_units(cells,rules);
          if fmt='unnumbered' then rules:='{}'; end if;
          insert into public.map_templates(team_id,hall_id,name) values(f.team,hall_id,'Legacy map') returning id into template_id;
          insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
            values(f.team,template_id,1,'published',cells,units,rules,repeat('a',64),now()) returning id into version_id;
          insert into public.event_maps(team_id,event_id,hall_id,template_version_id,name)
            values(f.team,target,hall_id,version_id,'Legacy map') returning id into map_id;
          insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
            values(f.team,target,map_id,'a','',units->0->>'code',units->0->'hitArea') returning id into booth_id;
          insert into historical_maps values(scenario,hall_id,target,booth_id);
        end loop;
      end loop;
    end $$;
    set constraints all immediate;
  `);
  await db.exec(backfill);
  await db.exec(`do $$ begin
    assert not exists(select from historical_maps h join public.events e on e.id=h.ev
      where e.map_booth_hyphenated is distinct from (h.kind='hyphenated'));
    assert (select count(*)=5 from historical_maps h join public.event_booths b on b.id=h.booth
      join public.event_maps m on (m.id,m.event_id,m.hall_id)=(b.event_map_id,h.ev,h.hall)
      where (h.kind='unnumbered' and m.numbering_rules='{}' and b.normalized_booth_code='A01')
        or (h.kind='hyphenated' and m.numbering_rules->>'format'='hyphenated' and b.normalized_booth_code='A-01')
        or (h.kind='compact' and m.numbering_rules->>'format'='compact' and b.normalized_booth_code='A01')
        or (h.kind='mixed' and b.normalized_booth_code in ('A-01','A01')));
    assert exists(select from historical_maps h join public.event_maps m on m.event_id=h.ev
      where h.kind='unnumbered' and m.numbering_rules='{}');
  end $$`);
});
