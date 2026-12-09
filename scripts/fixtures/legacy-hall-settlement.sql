-- PGlite-only upgrade fixture. Populate the old ledger while its write API is still valid.
begin;
create temporary table legacy_hall_settlement as
select gen_random_uuid() actor, gen_random_uuid() team, gen_random_uuid() event,
  gen_random_uuid() venue, gen_random_uuid() hall, gen_random_uuid() request, gen_random_uuid() task,
  gen_random_uuid() purchase, gen_random_uuid() version, date '2099-06-01' as event_day;

do $seed$
declare
  s pg_temp.legacy_hall_settlement;
  published jsonb;
  booth uuid;
begin
  select * into strict s from pg_temp.legacy_hall_settlement;
  insert into auth.users(id) values(s.actor);
  insert into public.teams(id,name,created_by) values(s.team,'Legacy settlement',s.actor);
  insert into public.team_members(team_id,user_id,role,display_name) values(s.team,s.actor,'owner','Owner');
  insert into public.events(id,team_id,name) values(s.event,s.team,'Legacy activity');
  insert into public.venues(id,team_id,name) values(s.venue,s.team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(s.hall,s.team,s.venue,'Hall');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',s.actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',s.actor,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(s.team,s.event,array[s.event_day],0);
  published := public.publish_event_map_for_day(s.team,s.event,gen_random_uuid(),s.venue,s.hall,'Hall','Historical',
    '[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0,"y":0,"width":0.1,"height":0.1}}]',
    '{"format":"compact","numberWidth":2}',s.event_day);
  reset role;
  select b.id into strict booth from public.event_booths b where b.event_map_id=(published->>'id')::uuid;
  insert into public.source_requests(id,team_id,event_id,event_booth_id,payload_hash,requested_booth_code,item_name,quantity_requested)
    values(s.request,s.team,s.event,booth,repeat('b',64),'A01','Book',1);
  insert into public.booth_tasks(id,team_id,event_id,event_booth_id,source_request_id) values(s.task,s.team,s.event,booth,s.request);
  insert into public.purchase_records(id,team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
    values(s.purchase,s.team,s.event,s.task,s.request,1,100,'purchased',s.actor);
  insert into public.settlement_versions(id,team_id,event_id,version,based_on_revision) values(s.version,s.team,s.event,1,0);
  insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
    values(s.team,s.event,s.version,s.purchase,s.request);
  update public.settlement_versions set status='finalized',finalized_by=s.actor,finalized_at=now(),snapshot_hash=repeat('f',64)
    where id=s.version;
end;
$seed$;

create function pg_temp.verify_legacy_hall_settlement() returns void language plpgsql as $verify$
declare
  s pg_temp.legacy_hall_settlement;
  result jsonb;
begin
  select * into strict s from pg_temp.legacy_hall_settlement;
  assert not exists(select from private.field_settlement_versions where event_id=s.event), 'use legacy accounts only';
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',s.actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',s.actor,'role','authenticated','is_anonymous',false)::text,true);
  result := public.detach_activity_map_location(s.team,s.event,'hall',s.hall,gen_random_uuid(),true);
  assert result @> '{"removed":false,"reason":"settled_tasks"}','legacy finalized line must veto removal';
  reset role;
  assert exists(select from public.settlement_versions where id=s.version and status='finalized' and total_minor=100);
  assert exists(select from public.settlement_lines where settlement_version_id=s.version and purchase_record_id=s.purchase);
  assert exists(select from public.booth_tasks where id=s.task and archived_at is null);
  assert exists(select from public.event_maps where event_id=s.event and hall_id=s.hall);
end;
$verify$;
commit;
