-- Run after activity-membership.sql and activity-membership-joins.sql.
-- Authenticated RPCs exercise explicit grants without retaining fixture data.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.activity_join_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_admin uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_invited uuid:=gen_random_uuid();
  v_scoped uuid:=gen_random_uuid();
  v_legacy_guest uuid:=gen_random_uuid();
  v_day_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_selected uuid:=gen_random_uuid();
  v_legacy uuid:=gen_random_uuid();
  v_other uuid:=gen_random_uuid();
  v_phrase text:='selected-'||gen_random_uuid();
  v_team_phrase text:='team-'||gen_random_uuid();
  v_legacy_phrase text:='legacy-'||gen_random_uuid();
  v_token text:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
  v_revoked_token text:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
  v_join uuid:=gen_random_uuid();
  v_promote uuid:=gen_random_uuid();
  v_result jsonb;
  v_replay jsonb;
  v_day1 date:=date '2027-01-02';
  v_day2 date:=date '2027-01-04';
  v_day_code text;
  v_main_room uuid;
  v_day_room uuid;
  v_rooms jsonb;
begin
  if has_function_privilege('anon','public.join_by_passphrase(text,text,text,uuid)','EXECUTE')
    or has_function_privilege('anon','public.accept_event_invitation(text,text)','EXECUTE')
    or has_function_privilege('anon','public.update_event_member(uuid,uuid,uuid,uuid,text,text,text,text)','EXECUTE') then
    raise exception 'Activity membership RPC grants became public.';
  end if;
  insert into auth.users(id) values(v_owner),(v_admin),(v_runner),(v_invited),(v_scoped),(v_legacy_guest),(v_day_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Explicit join fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Team owner','member'),
    (v_team,v_admin,'admin','Unselected team admin','member'),
    (v_team,v_runner,'member','Selected runner','member'),
    (v_team,v_invited,'member','Invited formal member','member'),
    (v_team,v_scoped,'member','Scoped activity lead','event_guest'),
    (v_team,v_legacy_guest,'member','Legacy activity guest','event_guest');
  insert into public.events(team_id,id,name,membership_mode) values
    (v_team,v_selected,'Selected activity','selected'),
    (v_team,v_other,'Another selected activity','selected'),
    (v_team,v_legacy,'Legacy activity','legacy');
  insert into public.event_members(team_id,event_id,user_id,role,status) values
    (v_team,v_selected,v_owner,'lead','active'),
    (v_team,v_other,v_owner,'lead','active'),
    (v_team,v_selected,v_runner,'runner','active'),
    (v_team,v_selected,v_scoped,'lead','active'),
    (v_team,v_legacy,v_scoped,'runner','active'),
    (v_team,v_legacy,v_legacy_guest,'runner','active');

  set local role authenticated;
  perform pg_temp.activity_join_actor(v_owner);
  perform public.save_access_role_settings(v_team,v_selected,0,true,v_phrase,'member',gen_random_uuid());
  perform public.save_access_role_settings(v_team,v_legacy,0,true,v_legacy_phrase,'member',gen_random_uuid());
  perform public.save_access_role_settings(v_team,null,0,true,v_team_phrase,'member',gen_random_uuid());
  perform public.create_event_invitation(gen_random_uuid(),v_team,v_selected,'runner',v_token);
  perform public.create_event_invitation(gen_random_uuid(),v_team,v_selected,'runner',v_revoked_token);
  perform public.set_event_days(v_team,v_other,array[v_day1,v_day2],0);
  v_day_code:=public.set_event_day_invite(v_team,v_other,v_day1,true)#>>'{invites,0,code}';
  select (r->>'id')::uuid into strict v_main_room
    from jsonb_array_elements(public.list_field_chat_rooms(v_team,v_other,v_day1)->'rooms') r where r->>'kind'='main';

  -- Knowing the team does not authorize the activity. The activity phrase
  -- creates a runner grant, rather than deriving this user's team-admin role.
  perform pg_temp.activity_join_actor(v_admin);
  begin
    perform public.update_event_member(gen_random_uuid(),v_team,v_selected,v_runner,'runner','active','lead','active');
    raise exception 'An unselected team admin changed activity membership.';
  exception when insufficient_privilege then null; end;
  v_result:=public.join_by_passphrase('event',v_phrase,'Unselected team admin',v_join);
  if v_result->>'ok' is distinct from 'true' or v_result->>'duplicate' is distinct from 'false'
    or not private.can_read_event(v_team,v_selected) or private.can_manage_event(v_team,v_selected)
    or private.can_read_event(v_team,v_other) then
    raise exception 'A formal team admin did not receive only the explicit runner grant.';
  end if;
  v_replay:=public.join_by_passphrase('event',v_phrase,'Unselected team admin',v_join);
  if v_replay->>'duplicate' is distinct from 'true' then
    raise exception 'Explicit phrase replay did not return its prior grant.';
  end if;
  -- Legacy joining remains a no-op for a formal member.
  if public.join_by_passphrase('event',v_legacy_phrase,'Unselected team admin',gen_random_uuid())->>'duplicate' is distinct from 'true' then
    raise exception 'Legacy formal membership no longer inherits activity access.';
  end if;
  reset role;
  if not exists(select 1 from public.event_members where (team_id,event_id,user_id)=(v_team,v_selected,v_admin)
    and role='runner' and status='active' and absorbed_at is null)
    or exists(select 1 from public.event_members where (team_id,event_id,user_id)=(v_team,v_legacy,v_admin)) then
    raise exception 'Phrase joining inserted the wrong explicit membership rows.';
  end if;

  set local role authenticated;
  perform pg_temp.activity_join_actor(v_owner);
  perform public.update_event_member(gen_random_uuid(),v_team,v_selected,v_admin,'runner','active','runner','revoked');
  perform pg_temp.activity_join_actor(v_admin);
  if public.join_by_passphrase('event',v_phrase,'Unselected team admin',gen_random_uuid())->>'ok' is distinct from 'false'
    or public.join_by_passphrase('event',v_phrase,'Unselected team admin',v_join)->>'ok' is distinct from 'false' then
    raise exception 'A phrase or its receipt revived revoked explicit membership.';
  end if;
  begin
    perform public.accept_event_invitation(v_revoked_token,'Unselected team admin');
    raise exception 'An invitation revived revoked explicit membership.';
  exception when insufficient_privilege then null; end;

  -- A reusable team row no longer makes an event invitation a false duplicate.
  perform pg_temp.activity_join_actor(v_invited);
  v_result:=public.accept_event_invitation(v_token,'Invited formal member');
  if v_result->>'duplicate' is distinct from 'false' or v_result->>'role' is distinct from 'runner'
    or not private.can_read_event(v_team,v_selected) or private.can_manage_event(v_team,v_selected) then
    raise exception 'An event invitation failed to create a grant for a formal team member.';
  end if;
  if public.accept_event_invitation(v_token,'Invited formal member')->>'duplicate' is distinct from 'true' then
    raise exception 'Accepted invitation replay lost its explicit activity grant.';
  end if;

  perform pg_temp.activity_join_actor(v_owner);
  v_result:=public.update_event_member(v_promote,v_team,v_selected,v_invited,'runner','active','lead','active');
  v_replay:=public.update_event_member(v_promote,v_team,v_selected,v_invited,'runner','active','lead','active');
  if v_result->>'role' is distinct from 'lead' or v_replay->>'duplicate' is distinct from 'true' then
    raise exception 'Formal activity member promotion or replay failed.';
  end if;
  begin
    perform public.update_event_member(gen_random_uuid(),v_team,v_selected,v_invited,'runner','active','runner','active');
    raise exception 'A stale activity role replaced a newer promotion.';
  exception when serialization_failure then null; end;

  -- An activity lead has activity-level member authority independent of team
  -- rank; changing the activity grant cannot change the backing team role.
  perform pg_temp.activity_join_actor(v_invited);
  perform public.update_event_member(gen_random_uuid(),v_team,v_selected,v_runner,'runner','active','lead','active');
  perform public.update_event_member(gen_random_uuid(),v_team,v_selected,v_owner,'lead','active','runner','active');
  begin
    perform public.update_event_member(gen_random_uuid(),v_team,v_selected,v_invited,'lead','active','runner','active');
    raise exception 'A lead changed their own activity role.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.activity_join_actor(v_owner);
  if private.can_manage_event(v_team,v_selected) then
    raise exception 'A team owner overrode their explicit runner role.';
  end if;
  begin
    perform public.update_event_member(gen_random_uuid(),v_team,v_selected,v_runner,'lead','active','runner','active');
    raise exception 'A demoted activity member retained team-derived member authority.';
  exception when insufficient_privilege then null; end;
  -- Legacy event administrators still cannot edit formal team-derived members.
  begin
    perform public.update_event_member(gen_random_uuid(),v_team,v_legacy,v_runner,'runner','active','lead','active');
    raise exception 'Legacy activity mutation started editing formal team grants.';
  exception when insufficient_privilege then null; end;
  perform public.update_event_member(gen_random_uuid(),v_team,v_legacy,v_legacy_guest,'runner','active','lead','active');
  reset role;
  if (select role from public.team_members where (team_id,user_id)=(v_team,v_owner))<>'owner'
    or (select role from public.team_members where (team_id,user_id)=(v_team,v_invited))<>'member'
    or (select role from public.team_members where (team_id,user_id)=(v_team,v_runner))<>'member' then
    raise exception 'Activity member edits changed a team role.';
  end if;

  -- Team joining absorbs only the legacy event grant. The selected activity's
  -- lead role survives, while unrelated selected activities stay unavailable.
  set local role authenticated;
  perform pg_temp.activity_join_actor(v_scoped);
  v_result:=public.join_by_passphrase('team',v_team_phrase,'Scoped activity lead',gen_random_uuid());
  if v_result->>'membershipKind' is distinct from 'member'
    or not private.can_manage_event(v_team,v_selected) or private.can_manage_event(v_team,v_legacy)
    or private.can_read_event(v_team,v_other) then
    raise exception 'Team joining changed explicit activity roles or scopes.';
  end if;
  reset role;
  if not exists(select 1 from public.event_members where (team_id,event_id,user_id)=(v_team,v_selected,v_scoped)
    and role='lead' and status='active' and absorbed_at is null)
    or not exists(select 1 from public.event_members where (team_id,event_id,user_id)=(v_team,v_legacy,v_scoped)
    and absorbed_at is not null) then
    raise exception 'Team joining absorbed a selected grant or missed a legacy grant.';
  end if;

  -- Revoking an invitation-created member also invalidates accepted-token replay.
  set local role authenticated;
  perform pg_temp.activity_join_actor(v_runner);
  perform public.update_event_member(gen_random_uuid(),v_team,v_selected,v_invited,'lead','active','lead','revoked');
  perform pg_temp.activity_join_actor(v_invited);
  begin
    perform public.accept_event_invitation(v_token,'Invited formal member');
    raise exception 'An accepted token revived revoked explicit membership.';
  exception when insufficient_privilege then null; end;
  reset role;

  -- A formal team admin can join one selected-activity date without acquiring
  -- its whole activity, other dates, full roster or main chat.
  set local role authenticated;
  perform pg_temp.activity_join_actor(v_admin);
  perform public.join_event_day(v_day_code,'Unselected team admin');
  if public.get_my_event_day_scope(v_team,v_other) is distinct from jsonb_build_object(
      'full',false,'days',array[v_day1],'visibleDays',array[v_day1])
    or not private.my_event_day_operation(v_team,v_other,v_day1)
    or private.my_event_day_operation(v_team,v_other,v_day2)
    or private.can_read_event(v_team,v_other) or private.can_manage_event(v_team,v_other)
    or jsonb_array_length(public.get_event_day_roster(v_team,v_other,v_day1))<>2 then
    raise exception 'A formal day-only member inherited whole selected-activity authority.';
  end if;
  v_rooms:=public.list_field_chat_rooms(v_team,v_other,v_day1);
  if v_rooms->>'canManage' is distinct from 'false' or jsonb_array_length(v_rooms->'rooms')<>1
    or v_rooms->'rooms'->0->>'kind' is distinct from 'day' then
    raise exception 'A day-only formal member received main-room or management access.';
  end if;
  v_day_room:=(v_rooms->'rooms'->0->>'id')::uuid;
  perform public.send_field_chat_room_message(v_team,v_other,v_day_room,gen_random_uuid(),v_admin,'message',
    'Day-only selected activity fixture',null,array[]::text[],array[]::uuid[],false,null);
  begin
    perform public.get_event_day_roster(v_team,v_other,v_day2);
    raise exception 'A formal day-only member viewed another date roster.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_field_chat_rooms(v_team,v_other,v_day2);
    raise exception 'A formal day-only member viewed another date chat.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_field_chat_room_messages(v_team,v_other,v_main_room);
    raise exception 'A formal day-only member viewed the main chat.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.get_event_members(v_team,v_other);
    raise exception 'A formal day-only member viewed the full activity roster.';
  exception when insufficient_privilege then null; end;

  -- Promoting a day-only outsider into the team still expands legacy scope,
  -- but cannot expand their dates or elevate their role in selected activities.
  perform pg_temp.activity_join_actor(v_day_guest);
  perform public.join_event_day(v_day_code,'Day-only outsider');
  v_result:=public.join_by_passphrase('team',v_team_phrase,'Day-only outsider',gen_random_uuid());
  if v_result->>'membershipKind' is distinct from 'member'
    or public.get_my_event_day_scope(v_team,v_other) is distinct from jsonb_build_object(
      'full',false,'days',array[v_day1],'visibleDays',array[v_day1])
    or private.can_read_event(v_team,v_other) or private.can_manage_event(v_team,v_other)
    or not private.can_read_event(v_team,v_legacy) or private.can_manage_event(v_team,v_legacy)
    or private.my_event_day_operation(v_team,v_other,v_day2) then
    raise exception 'Team promotion broadened selected day-only membership or lost legacy inheritance.';
  end if;
  v_rooms:=public.list_field_chat_rooms(v_team,v_other,v_day1);
  if jsonb_array_length(v_rooms->'rooms')<>1 or v_rooms->'rooms'->0->>'kind' is distinct from 'day' then
    raise exception 'Team promotion exposed the selected activity main chat.';
  end if;

  perform pg_temp.activity_join_actor(v_owner);
  perform public.set_event_day_member_active(v_team,v_other,v_admin,v_day1,false);
  perform pg_temp.activity_join_actor(v_admin);
  begin
    perform public.join_event_day(v_day_code,'Unselected team admin');
    raise exception 'The day invitation revived a revoked selected-day grant.';
  exception when insufficient_privilege then null; end;
  if private.my_event_day_operation(v_team,v_other,v_day1) or private.can_read_event(v_team,v_other)
    or private.can_manage_event(v_team,v_other) then
    raise exception 'A revoked day member retained team-derived access.';
  end if;
  begin
    perform public.list_field_chat_room_messages(v_team,v_other,v_day_room);
    raise exception 'A revoked selected-day member retained chat access.';
  exception when insufficient_privilege then null; end;
  reset role;
end $$;

select 'Explicit activity phrase/invitation joins, member authority, revocation, replay, day scope and legacy absorption passed.' as verification;
rollback;
