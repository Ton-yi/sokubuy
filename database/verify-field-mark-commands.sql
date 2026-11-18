-- Roll back all synthetic accounts, activities and commands after verifying the real access helpers.
begin;
set local lock_timeout='5s';
set local statement_timeout='45s';

create function pg_temp.mark_command_actor(actor uuid) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  owner_id uuid:=gen_random_uuid(); runner uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
  team uuid:=gen_random_uuid(); activity uuid:=gen_random_uuid(); other_event uuid:=gen_random_uuid();
  day date:='2027-02-13'; first_op uuid:=gen_random_uuid(); second_op uuid:=gen_random_uuid(); snapshot jsonb;
  shared_items jsonb:='[{"id":"call","label":"集合","template":"在{q}集合"}]';
  my_items jsonb:='[{"id":"private","label":"小记","template":"我来处理"}]';
begin
  insert into auth.users(id) values(owner_id),(runner),(stranger);
  insert into public.teams(id,name,created_by) values(team,'Quick command QA',owner_id);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Owner','member'),(team,runner,'member','Day runner','event_guest'),(team,stranger,'member','Directory member','member');
  insert into public.events(id,team_id,name,membership_mode) values
    (activity,team,'Shared command day','selected'),(other_event,team,'Other activity','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (team,activity,owner_id,'owner'),(team,other_event,owner_id,'owner');
  insert into public.event_days(team_id,event_id,day) values(team,activity,day);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(team,activity,runner,day);
  set local role authenticated;
  perform pg_temp.mark_command_actor(owner_id);
  if public.list_field_mark_commands(team,activity,owner_id) <> '{"personal":null,"shared":null,"canManage":true}'::jsonb then
    raise exception 'A new activity should use defaults.'; end if;

  snapshot:=public.set_field_mark_commands(team,activity,owner_id,'shared',null,first_op,shared_items);
  if snapshot#>'{shared,items}'<>shared_items or snapshot#>>'{shared,revision}'<>'1'
    or public.set_field_mark_commands(team,activity,owner_id,'shared',null,first_op,shared_items)<>snapshot then
    raise exception 'Shared command creation or replay failed.'; end if;
  begin
    perform public.set_field_mark_commands(team,activity,owner_id,'shared',null,first_op,'[]');
    raise exception 'Reused operation changed content.';
  exception when serialization_failure then null; end;
  if public.set_field_mark_commands(team,activity,owner_id,'personal',null,gen_random_uuid(),my_items)#>'{personal,items}'<>my_items then
    raise exception 'Personal settings not saved.'; end if;
  snapshot:=public.list_field_mark_commands(team,other_event,owner_id);
  if snapshot#>'{personal,items}'<>my_items or snapshot->'shared'<>'null'::jsonb then
    raise exception 'Personal commands must follow the account while shared commands stay with their activity.'; end if;

  perform pg_temp.mark_command_actor(runner);
  snapshot:=public.list_field_mark_commands(team,activity,runner);
  if snapshot#>'{shared,items}'<>shared_items or snapshot->'personal'<>'null'::jsonb or (snapshot->>'canManage')::boolean then
    raise exception 'Day member saw another personal set or lost shared commands.'; end if;
  perform public.set_field_mark_commands(team,activity,runner,'personal',null,gen_random_uuid(),shared_items);
  begin
    perform public.set_field_mark_commands(team,activity,runner,'shared',1,gen_random_uuid(),'[]');
    raise exception 'Day member changed shared commands.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_field_mark_commands(team,activity,owner_id,'personal',1,gen_random_uuid(),'[]');
    raise exception 'Actor spoofing changed personal commands.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_field_mark_commands(team,other_event,runner);
    raise exception 'Day access leaked other activity commands.';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from private.personal_field_mark_commands;
    raise exception 'Direct table access exposed another user.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.mark_command_actor(stranger);
  begin
    perform public.list_field_mark_commands(team,activity,stranger);
    raise exception 'Directory-only user read field settings.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.mark_command_actor(owner_id);
  snapshot:=public.set_field_mark_commands(team,activity,owner_id,'shared',1,second_op,'[]');
  if snapshot#>>'{shared,revision}'<>'2' or snapshot#>'{shared,items}'<>'[]'::jsonb
    or public.set_field_mark_commands(team,activity,owner_id,'shared',1,second_op,'[]')<>snapshot then
    raise exception 'Intentional empty settings or update replay failed.'; end if;
  begin
    perform public.set_field_mark_commands(team,activity,owner_id,'shared',1,gen_random_uuid(),shared_items);
    raise exception 'Stale editor overwrote a newer revision.';
  exception when serialization_failure then null; end;
  begin
    perform public.set_field_mark_commands(team,activity,owner_id,'shared',2,gen_random_uuid(),shared_items||shared_items);
    raise exception 'Duplicate item IDs accepted.';
  exception when invalid_parameter_value then null; end;
  if public.list_field_mark_commands(team,activity,owner_id)<>snapshot then raise exception 'Rejected update changed state.'; end if;
  reset role;
end $$;

select 'Field mark commands passed: private accounts, shared defaults and empty sets, day access, admin authorization, atomic edits and retry.' as verification;
rollback;
