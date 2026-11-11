-- Run after demand-day-order.sql. All fixtures roll back.
begin;
set local lock_timeout='5s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid(); v_single uuid:=gen_random_uuid(); v_legacy uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_first constant date:='2026-11-13'; v_second constant date:='2026-11-16';
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_document jsonb:='{
    "format":"stallrun.demand-import.v2","sourceSystem":"verify-day-order","currency":"JPY",
    "customers":[{"customerRef":"buyer","displayName":"Buyer"}],
    "booths":[{"boothRef":"first","venueName":"Tokyo","hallName":"East 123","boothCode":"A-01","day":1},
      {"boothRef":"second","venueName":"Tokyo","hallName":"East 123","boothCode":"A-01","day":2}],
    "requests":[{"externalRequestId":"first","customerRef":"buyer","boothRef":"first","itemName":"Item","quantityRequested":1,"unitLabel":"件","maxUnitPriceMinor":10},
      {"externalRequestId":"second","customerRef":"buyer","boothRef":"second","itemName":"Item","quantityRequested":1,"unitLabel":"件","maxUnitPriceMinor":20}]
  }';
  v_map_one uuid; v_map_two uuid; v_booth_one uuid; v_booth_two uuid;
  v_preview jsonb; v_before_change jsonb; v_import jsonb; v_old_file jsonb;
begin
  insert into auth.users(id) values(v_owner);
  insert into public.teams(id,name,created_by) values(v_team,'Temporary day import team',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values(v_team,v_owner,'owner','Creator');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Multiple days'),(v_single,v_team,'One day'),(v_legacy,v_team,'Undated');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East 123');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);

  perform public.set_event_days(v_team,v_event,array[v_second,v_first],0);
  perform public.set_event_days(v_team,v_single,array[v_first],0);
  v_map_one:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'East 123','First date',v_cells,v_rules,v_first)->>'id')::uuid;
  v_map_two:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'East 123','Second date',v_cells,v_rules,v_second)->>'id')::uuid;
  perform public.publish_event_map_for_day(v_team,v_single,gen_random_uuid(),v_venue,v_hall,'East 123','Only date',v_cells,v_rules,v_first);
  perform public.publish_event_map(v_team,v_legacy,gen_random_uuid(),v_venue,v_hall,'East 123','Legacy map',v_cells,v_rules);
  select id into strict v_booth_one from public.event_booths where event_map_id=v_map_one and normalized_booth_code='A-01';
  select id into strict v_booth_two from public.event_booths where event_map_id=v_map_two and normalized_booth_code='A-01';

  v_old_file:=jsonb_set(jsonb_set(v_document #- '{booths,0,day}' #- '{booths,1,day}',
    '{booths,0,eventDay}',to_jsonb(v_first)),'{booths,1,eventDay}',to_jsonb(v_second));
  begin
    perform public.preview_demand_import(v_team,v_event,v_document #- '{booths,1,day}');
    raise exception 'The multi-day import accepted an unlabelled booth.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.preview_demand_import(v_team,v_event,jsonb_set(v_document,'{booths,1,day}','3'));
    raise exception 'The multi-day import accepted an out-of-range day number.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.preview_demand_import(v_team,v_event,jsonb_set(v_document,'{booths,1,day}','1.1'));
    raise exception 'The multi-day import accepted a fractional day number.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.preview_demand_import(v_team,v_event,jsonb_set(v_document,'{booths,1,eventDay}',to_jsonb(v_second)));
    raise exception 'The multi-day import accepted conflicting date and day fields.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.preview_demand_import(v_team,v_event,v_document,jsonb_build_object('second',v_booth_one));
    raise exception 'The multi-day import accepted a cross-day manual override.';
  exception when invalid_parameter_value then null; end;

  v_before_change:=public.preview_demand_import(v_team,v_event,v_document);
  if v_before_change->'canCommit' is distinct from 'true'::jsonb or not (v_before_change->'rows' @> jsonb_build_array(
    jsonb_build_object('day',1,'eventDay',v_first,'eventBoothId',v_booth_one),
    jsonb_build_object('day',2,'eventDay',v_second,'eventBoothId',v_booth_two))) then
    raise exception 'Ordinal demand import did not match the two non-consecutive dates: %',v_before_change;
  end if;

  perform public.set_event_days(v_team,v_event,array[v_first-1,v_first,v_second],1);
  begin
    perform public.commit_demand_import(v_team,v_event,(v_before_change->>'batchId')::uuid);
    raise exception 'The old preview changed dates at confirmation.';
  exception when serialization_failure then null; end;
  perform public.set_event_days(v_team,v_event,array[v_first,v_second],2);

  v_preview:=public.preview_demand_import(v_team,v_event,v_document);
  v_import:=public.commit_demand_import(v_team,v_event,(v_preview->>'batchId')::uuid);
  if v_import->'added' is distinct from '2'::jsonb or
    public.commit_demand_import(v_team,v_event,(v_preview->>'batchId')::uuid) is distinct from v_import then
    raise exception 'Ordinal confirmation did not preserve import retry identity: %',v_import;
  end if;
  v_preview:=public.preview_demand_import(v_team,v_event,v_old_file);
  if v_preview->'canCommit' is distinct from 'true'::jsonb or
    exists(select 1 from jsonb_array_elements(v_preview->'rows') r where r->>'status' is distinct from 'duplicate') then
    raise exception 'Legacy calendar import did not deduplicate against ordinal import: %',v_preview;
  end if;

  v_preview:=public.preview_demand_import(v_team,v_single,v_document #- '{booths,1}' #- '{requests,1}' #- '{booths,0,day}');
  if v_preview->'canCommit' is distinct from 'true'::jsonb or not (v_preview->'rows' @>
    jsonb_build_array(jsonb_build_object('day',1,'eventDay',v_first))) then
    raise exception 'A single dated activity did not default to day one: %',v_preview;
  end if;
  v_preview:=public.preview_demand_import(v_team,v_legacy,v_document #- '{booths,1}' #- '{requests,1}');
  if v_preview->'canCommit' is distinct from 'true'::jsonb or not (v_preview->'rows' @>
    jsonb_build_array(jsonb_build_object('day',1,'eventDay',null))) then
    raise exception 'An undated legacy activity did not accept day one: %',v_preview;
  end if;
end;
$$;
rollback;
select 'Demand day order: non-consecutive dates, date-safe confirmation, legacy files, deduplication and day validation passed.' as verification;
