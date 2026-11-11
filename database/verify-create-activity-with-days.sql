-- Verify activity creation, exact replay and authorization on deployed or test databases.
begin;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_first_operation uuid:=gen_random_uuid();
  v_second_operation uuid:=gen_random_uuid();
  v_legacy_operation uuid:=gen_random_uuid();
  v_team uuid;
  v_first uuid;
  v_second uuid;
  v_legacy uuid;
  v_result jsonb;
  v_original_days date[]:=array[date '2099-05-03',date '2099-05-07'];
  v_updated_days date[]:=array[date '2099-05-03',date '2099-05-09'];
begin
  if has_function_privilege('anon','public.create_team_event_with_days(uuid,uuid,text,date[])','EXECUTE')
    or has_function_privilege('anon','public.create_team_and_event_with_days(uuid,text,text,text,date[])','EXECUTE')
    or has_table_privilege('authenticated','private.activity_initial_days','SELECT') then
    raise exception 'Dated creation permissions are too broad.';
  end if;
  insert into auth.users(id) values(v_owner),(v_runner);
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'is_anonymous',false,'role','authenticated')::text,true);
  set local role authenticated;

  begin
    perform public.create_team_and_event_with_days(v_first_operation,'Dated team','First activity','Calendar owner',array[]::date[]);
    raise exception 'Empty calendar was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_and_event_with_days(v_first_operation,'Dated team','First activity','Calendar owner',array[date '2099-05-07',date '2099-05-03']);
    raise exception 'Unordered calendar was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_and_event_with_days(v_first_operation,'Dated team','First activity','Calendar owner',array[date '2099-05-03',date '2099-05-03']);
    raise exception 'Repeated date was accepted.';
  exception when invalid_parameter_value then null; end;

  v_result:=public.create_team_and_event_with_days(v_first_operation,'Dated team','First activity','Calendar owner',v_original_days);
  v_team:=(v_result->>'teamId')::uuid;
  v_first:=(v_result->>'eventId')::uuid;
  if v_team is null or v_first is null or (v_result->>'duplicate')::boolean is distinct from false
    or public.get_event_days(v_team,v_first) is distinct from jsonb_build_object('days',to_jsonb(v_original_days),'revision','1') then
    raise exception 'Team bootstrap did not create its complete first calendar.';
  end if;

  perform public.set_event_days(v_team,v_first,v_updated_days,1);
  v_result:=public.create_team_and_event_with_days(v_first_operation,'Dated team','First activity','Calendar owner',v_original_days);
  if v_result is distinct from jsonb_build_object('teamId',v_team,'eventId',v_first,'duplicate',true)
    or public.get_event_days(v_team,v_first)->'days' is distinct from to_jsonb(v_updated_days) then
    raise exception 'Replay duplicated an activity or restored its old dates.';
  end if;
  begin
    perform public.create_team_and_event_with_days(v_first_operation,'Dated team','First activity','Calendar owner',v_updated_days);
    raise exception 'Bootstrap replay accepted changed dates.';
  exception when invalid_parameter_value then null; end;

  v_result:=public.create_team_event_with_days(v_second_operation,v_team,'Second activity',array[date '2099-05-05']);
  v_second:=(v_result->>'eventId')::uuid;
  if v_second is null or v_second=v_first or (v_result->>'duplicate')::boolean is distinct from false
    or public.get_event_days(v_team,v_second)->'days' is distinct from '["2099-05-05"]'::jsonb then
    raise exception 'A one-day activity was not created under the existing team.';
  end if;
  v_result:=public.create_team_event_with_days(v_second_operation,v_team,'Second activity',array[date '2099-05-05']);
  if v_result is distinct from jsonb_build_object('teamId',v_team,'eventId',v_second,'duplicate',true) then
    raise exception 'Activity creation replay did not reuse its receipt.';
  end if;
  begin
    perform public.create_team_event_with_days(v_second_operation,v_team,'Second activity',array[date '2099-05-10']);
    raise exception 'Activity creation replay accepted changed dates.';
  exception when invalid_parameter_value then null; end;

  v_legacy:=(public.create_team_event(v_legacy_operation,v_team,'Legacy activity')->>'eventId')::uuid;
  if public.get_event_days(v_team,v_legacy)->'days' is distinct from '[]'::jsonb then
    raise exception 'The existing creation RPC changed its calendar behavior.';
  end if;
  begin
    perform public.create_team_event_with_days(v_legacy_operation,v_team,'Legacy activity',v_original_days);
    raise exception 'A dated request reused a different legacy payload.';
  exception when invalid_parameter_value then null; end;
  if public.get_event_days(v_team,v_legacy)->'days' is distinct from '[]'::jsonb then
    raise exception 'A legacy replay changed its activity dates.';
  end if;

  reset role;
  if (select count(*) from public.events where team_id=v_team)<>3 then
    raise exception 'An invalid or repeated command created extra activities.';
  end if;
  insert into public.team_members(team_id,user_id,role,status,display_name) values(v_team,v_runner,'member','active','Calendar runner');
  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'is_anonymous',false,'role','authenticated')::text,true);
  set local role authenticated;
  begin
    perform public.create_team_event_with_days(gen_random_uuid(),v_team,'Denied activity',v_original_days);
    raise exception 'A non-manager could create an activity in the existing team.';
  exception when insufficient_privilege then null; end;
  reset role;
end;
$$;

set constraints all immediate;
rollback;
select 'Activity creation with days: atomic calendars, one-day default path, validation, exact replay, legacy compatibility and authorization passed.' as verification;
