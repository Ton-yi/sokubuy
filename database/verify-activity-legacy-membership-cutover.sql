-- The integration runner injects the exact legacy cutover between setup and
-- assertions. The whole fixture rolls back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.legacy_activity_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create temporary table legacy_activity_fixture(
  team_id uuid,event_id uuid,owner_id uuid,operation_id uuid,new_member_id uuid,team_phrase text
) on commit drop;
create temporary table legacy_activity_expected_members(
  user_id uuid,role text
) on commit drop;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_admin uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_team_guest uuid:=gen_random_uuid();
  v_event_guest uuid:=gen_random_uuid();
  v_revoked_guest uuid:=gen_random_uuid();
  v_revoked_team uuid:=gen_random_uuid();
  v_new_member uuid:=gen_random_uuid();
  v_operation uuid:=gen_random_uuid();
  v_team_phrase text:='team-'||gen_random_uuid();
  v_created jsonb;
  v_team uuid;
  v_event uuid;
begin
  insert into auth.users(id) values(v_owner),(v_admin),(v_member),(v_team_guest),(v_event_guest),(v_revoked_guest),
    (v_revoked_team),(v_new_member);
  set local role authenticated;
  perform pg_temp.legacy_activity_actor(v_owner);
  v_created:=public.create_team_and_event(v_operation,'Legacy confirmation fixture','Legacy activity','Owner');
  v_team:=(v_created->>'teamId')::uuid;
  v_event:=(v_created->>'eventId')::uuid;
  perform public.save_access_role_settings(v_team,null,0,true,v_team_phrase,'member',gen_random_uuid());
  reset role;

  insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind) values
    (v_team,v_admin,'admin','active','Admin','member'),
    (v_team,v_member,'member','active','Member','member'),
    (v_team,v_team_guest,'guest','active','Formal guest','member'),
    (v_team,v_event_guest,'member','active','Scoped viewer','event_guest'),
    (v_team,v_revoked_guest,'member','active','Revoked activity guest','event_guest'),
    (v_team,v_revoked_team,'member','revoked','Revoked team member','member');
  update public.event_members set absorbed_at=clock_timestamp()
    where (team_id,event_id,user_id)=(v_team,v_event,v_owner);
  insert into public.event_members(team_id,event_id,user_id,role,status,absorbed_at) values
    (v_team,v_event,v_member,'viewer','active',clock_timestamp()),
    (v_team,v_event,v_event_guest,'viewer','active',null),
    (v_team,v_event,v_revoked_guest,'viewer','revoked',null),
    (v_team,v_event,v_revoked_team,'runner','active',null);

  if (select membership_mode from public.events where id=v_event)<>'legacy' then
    raise exception 'Legacy creation was not used by the fixture.';
  end if;
  insert into pg_temp.legacy_activity_fixture values(v_team,v_event,v_owner,v_operation,v_new_member,v_team_phrase);
  insert into pg_temp.legacy_activity_expected_members
    select p.user_id,case when p.team_role='owner' then 'owner' else p.role end
    from private.event_participants(v_team,v_event) p;
end $$;

-- APPLY_ACTIVITY_LEGACY_MEMBERSHIP_CUTOVER

do $$
declare v_fixture pg_temp.legacy_activity_fixture%rowtype; v_preview jsonb;
begin
  select * into strict v_fixture from pg_temp.legacy_activity_fixture;
  if (select membership_mode from public.events where id=v_fixture.event_id)<>'selected' then
    raise exception 'Legacy activity did not begin using explicit membership.';
  end if;
  if (select jsonb_agg(to_jsonb(p) order by p.user_id) from pg_temp.legacy_activity_expected_members p)
    is distinct from (select jsonb_agg(jsonb_build_object('user_id',p.user_id,'role',p.role) order by p.user_id)
      from private.event_participants(v_fixture.team_id,v_fixture.event_id) p) then
    raise exception 'Legacy cutover changed an existing effective role or activity reach.';
  end if;

  set local role authenticated;
  perform pg_temp.legacy_activity_actor(v_fixture.owner_id);
  if public.create_team_and_event(v_fixture.operation_id,'Legacy confirmation fixture','Legacy activity','Owner')->>'duplicate'
    is distinct from 'true' or not private.can_manage_event(v_fixture.team_id,v_fixture.event_id) then
    raise exception 'Legacy owner lost management or exact creation replay.';
  end if;
  perform pg_temp.legacy_activity_actor(v_fixture.new_member_id);
  if public.join_by_passphrase('team',v_fixture.team_phrase,'New teammate',gen_random_uuid())->>'ok'
    is distinct from 'true' then
    raise exception 'Team admission failed after legacy cutover.';
  end if;
  select item into v_preview from jsonb_array_elements(public.list_team_activity_directory(v_fixture.team_id)->'events') item
    where item->>'id'=v_fixture.event_id::text;
  if v_preview->>'canEnter' is distinct from 'false' or v_preview->>'canJoin' is distinct from 'true'
    or private.can_read_event(v_fixture.team_id,v_fixture.event_id) then
    raise exception 'A new teammate inherited workspace access to a migrated activity.';
  end if;
  perform public.join_team_activity(v_fixture.team_id,v_fixture.event_id);
  if not private.can_read_event(v_fixture.team_id,v_fixture.event_id) then
    raise exception 'Explicit membership could not be granted for a migrated activity.';
  end if;
  reset role;
end $$;

select 'StallRun verification: legacy activity access preserved and new teammate confirmation passed' as verification;
rollback;
