/** Apply the additive migration to a disposable pre-group schema with saved data. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function checkMapGroupsUpgrade(db, migration) {
  const eventMaps = await readFile(new URL('../database/event-maps.sql', import.meta.url), 'utf8');
  const drafts = await readFile(new URL('../database/map-drafts.sql', import.meta.url), 'utf8');
  const schema = await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8');
  // Rebuild only the previous publication and draft-validation contracts in this
  // disposable database. This intentionally removes the new column and RPC.
  const optionalGroups = "\n    || case when p_groups='[]'::jsonb then '{}'::jsonb else jsonb_build_object('groups',p_groups) end";
  let legacyPublication = eventMaps.slice(eventMaps.indexOf('create function private.publish_event_map('), eventMaps.indexOf("notify pgrst,'reload schema';"));
  assert.equal(legacyPublication.split(optionalGroups).length - 1, 2);
  legacyPublication = legacyPublication
    .replaceAll(',p_groups jsonb', '')
    .replaceAll(" default '[]'::jsonb", '')
    .replaceAll(',p_groups);', ');')
    .replaceAll(optionalGroups, '')
    .replaceAll('convert_to((jsonb_build_object', 'convert_to(jsonb_build_object')
    .replaceAll('p_background))::text', 'p_background)::text')
    .replace('  perform private.validate_event_map_groups(p_cells);\n', '')
    .replace('rules,background,groups,content_hash', 'rules,background,content_hash')
    .replace('p_rules,p_background,p_groups,v_content_hash', 'p_rules,p_background,v_content_hash')
    .replaceAll('uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb)', 'uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb)');
  const legacySnapshot = schema.slice(schema.indexOf('create function private.copy_map_snapshot()'), schema.indexOf('create trigger event_map_copy'))
    .replace('create function', 'create or replace function');
  const legacyDraft = drafts.slice(drafts.indexOf('create function private.validate_map_draft_file('), drafts.indexOf('create function private.map_draft_row('))
    .replace('create function', 'create or replace function')
    .replace("'background','groups'", "'background'")
    .replace("  if p_file ? 'groups' then\n    perform private.validate_event_map_groups(p_file->'cells',p_file->'groups');\n  end if;\n\n", '');
  assert.equal(/\bp_groups\b/u.test(legacyPublication), false);
  await db.exec(`begin;
    drop function public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb);
    drop function private.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb);
    alter table public.template_versions drop column groups;
    ${legacySnapshot}
    ${legacyPublication}
    ${legacyDraft}
    commit;`);
  assert.equal((await db.query("select to_regprocedure('public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb)') is null as removed")).rows[0].removed, true);
  await db.exec(String.raw`
    create temporary table map_group_upgrade_fixture (
      actor uuid,team_id uuid,event_id uuid,venue_id uuid,hall_id uuid,operation_id uuid,draft_id uuid,
      cells jsonb,rules jsonb,file jsonb,published jsonb,snapshot jsonb,content_hash text
    );
    do $$
    declare
      actor uuid := gen_random_uuid(); team_key uuid := gen_random_uuid(); event_key uuid := gen_random_uuid();
      venue_key uuid := gen_random_uuid(); hall_key uuid := gen_random_uuid(); operation_key uuid := gen_random_uuid(); draft_key uuid := gen_random_uuid();
      cells jsonb := '[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0,"y":0,"width":0.5,"height":1}},
        {"id":"b","prefix":"A","number":2,"split":"single","geometry":{"x":0.5,"y":0,"width":0.5,"height":1}}]';
      rules jsonb := '{"format":"hyphenated","numberWidth":2}';
      draft_file jsonb; published jsonb; saved jsonb;
    begin
      insert into auth.users(id) values(actor);
      insert into public.teams(id,name,created_by) values(team_key,'Migration fixture',actor);
      insert into public.team_members(team_id,user_id,role,display_name) values(team_key,actor,'owner','Owner');
      insert into public.events(id,team_id,name) values(event_key,team_key,'Migration event');
      insert into public.venues(id,team_id,name) values(venue_key,team_key,'Migration venue');
      draft_file := jsonb_build_object('format','stallrun.map-template.v1','name','Legacy map','cells',cells,'numbering',rules);
      perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
      perform set_config('request.jwt.claim.sub',actor::text,true);
      set local role authenticated;
      published := public.publish_event_map(team_key,event_key,operation_key,venue_key,hall_key,'Hall','Legacy map',cells,rules);
      saved := public.save_map_draft(team_key,event_key,draft_key,0,draft_file,null,null,gen_random_uuid());
      reset role;
      insert into map_group_upgrade_fixture
        select actor,team_key,event_key,venue_key,hall_key,operation_key,draft_key,cells,rules,draft_file,published,
          m.template_snapshot,m.template_content_hash from public.event_maps m where m.id=(published->>'id')::uuid;
    end;
    $$;
  `);
  await db.exec(migration);
  await db.exec(String.raw`
    do $$
    declare f map_group_upgrade_fixture%rowtype; grouped_file jsonb; saved jsonb;
    begin
      select * into strict f from map_group_upgrade_fixture;
      if not exists(select 1 from public.event_maps m join public.template_versions t on t.id=m.template_version_id
        where m.id=(f.published->>'id')::uuid and m.template_snapshot=f.snapshot and m.template_content_hash=f.content_hash and t.groups='[]'::jsonb) then
        raise exception 'Migration changed an old frozen snapshot, hash or template version.';
      end if;
      perform set_config('request.jwt.claims',jsonb_build_object('sub',f.actor,'role','authenticated','is_anonymous',false)::text,true);
      perform set_config('request.jwt.claim.sub',f.actor::text,true);
      set local role authenticated;
      if public.publish_event_map(f.team_id,f.event_id,f.operation_id,f.venue_id,f.hall_id,'Hall','Legacy map',f.cells,f.rules) is distinct from f.published
        or public.publish_event_map(f.team_id,f.event_id,f.operation_id,f.venue_id,f.hall_id,'Hall','Legacy map',f.cells,f.rules,'{}','[]') is distinct from f.published then
        raise exception 'Migration broke pre-existing publication receipt replay.';
      end if;
      if not exists(select 1 from public.list_map_draft_versions(f.team_id,f.event_id,f.draft_id) d where d.revision=1 and d.file=f.file) then
        raise exception 'Migration changed a pre-existing draft version.';
      end if;
      grouped_file := f.file || '{"groups":[{"id":"row","name":"New group","cellIds":["a","b"]}]}'::jsonb;
      saved := public.save_map_draft(f.team_id,f.event_id,f.draft_id,1,grouped_file,null,null,gen_random_uuid());
      if saved->'file' is distinct from grouped_file then raise exception 'An upgraded draft could not save group metadata.'; end if;
      reset role;
    end;
    $$;
    set constraints all immediate;
  `);
  console.log('Additive group migration preserved pre-existing drafts, published snapshots, hashes and lost-response receipt replay.');
}
