-- Roll back fixtures after verifying team owner/admin activity join role mapping,
-- optional lead sync on team promotion, and roster memberTeamRole scoping.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.role_sync_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_admin uuid:=gen_random_uuid();
  v_admin_phrase uuid:=gen_random_uuid();
  v_admin_day_revoked uuid:=gen_random_uuid();
  v_admin_day_only uuid:=gen_random_uuid();
  v_owner_other uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_guest_member uuid:=gen_random_uuid();
  v_promote_sync uuid:=gen_random_uuid();
  v_promote_nosync uuid:=gen_random_uuid();
  v_outsider uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event_join uuid;
  v_event_phrase uuid;
  v_event_unmanaged uuid;
  v_event_archived uuid:=gen_random_uuid();
  v_event_unjoined uuid;
  v_event_revoked uuid;
  v_event_settling uuid;
  v_day date:=date '2099-11-28';
  v_phrase text:='sync-event-'||gen_random_uuid();
  v_day_code text;
  v_settling_day_code text;
  v_op_sync uuid:=gen_random_uuid();
  v_op_nosync uuid:=gen_random_uuid();
  v_revision bigint:=0;
  v_result jsonb;
  v_roster jsonb;
  v_item jsonb;
  v_dir_entry jsonb;
begin
  -- 1. Privilege checks on updated 8-arg RPCs
  if has_function_privilege('anon','public.update_team_member(uuid,uuid,uuid,text,bigint,text,text,boolean)','EXECUTE')
    or has_function_privilege('anon','private.update_team_member(uuid,uuid,uuid,text,bigint,text,text,boolean)','EXECUTE')
    or not has_function_privilege('authenticated','public.update_team_member(uuid,uuid,uuid,text,bigint,text,text,boolean)','EXECUTE')
    or has_function_privilege('anon','public.join_team_activity(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.join_by_passphrase(text,text,text,uuid)','EXECUTE') then
    raise exception 'Team admin role sync function privileges are incorrect.';
  end if;

  insert into auth.users(id,is_anonymous) values
    (v_owner,false),(v_admin,false),(v_admin_phrase,false),(v_admin_day_revoked,false),(v_admin_day_only,false),(v_owner_other,false),
    (v_member,false),(v_guest_member,false),(v_promote_sync,false),(v_promote_nosync,false),(v_outsider,false);
  insert into public.teams(id,name,created_by) values(v_team,'Role sync team',v_owner);
  insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind) values
    (v_team,v_owner,'owner','active','Owner','member'),
    (v_team,v_admin,'admin','active','Admin self-join','member'),
    (v_team,v_admin_phrase,'admin','active','Admin phrase-join','member'),
    (v_team,v_admin_day_revoked,'admin','active','Admin revoked day','member'),
    (v_team,v_admin_day_only,'admin','active','Admin day-only','member'),
    (v_team,v_member,'member','active','Member self-join','member'),
    (v_team,v_guest_member,'guest','active','Legacy guest','member'),
    (v_team,v_promote_sync,'member','active','Promoted with sync','member'),
    (v_team,v_promote_nosync,'member','active','Promoted without sync','member');

  set local role authenticated;
  -- Admin creates an event without selecting the team owner so we can test owner self-join too.
  perform pg_temp.role_sync_actor(v_admin);
  v_event_join:=(public.create_team_event_with_members(gen_random_uuid(),v_team,'Self-join event',array[v_day],'[null]'::jsonb,array[]::uuid[])->>'eventId')::uuid;
  v_event_unmanaged:=(public.create_team_event_with_members(gen_random_uuid(),v_team,'Admin-only event',array[v_day],'[null]'::jsonb,array[v_promote_sync])->>'eventId')::uuid;

  perform pg_temp.role_sync_actor(v_owner);
  v_event_phrase:=(public.create_team_event_with_members(gen_random_uuid(),v_team,'Passphrase event',array[v_day],'[null]'::jsonb,array[v_promote_sync,v_promote_nosync])->>'eventId')::uuid;
  v_event_unjoined:=(public.create_team_event_with_members(gen_random_uuid(),v_team,'Unjoined event',array[v_day],'[null]'::jsonb,array[]::uuid[])->>'eventId')::uuid;
  v_event_revoked:=(public.create_team_event_with_members(gen_random_uuid(),v_team,'Revoked member event',array[v_day],'[null]'::jsonb,array[v_promote_sync])->>'eventId')::uuid;
  v_event_settling:=(public.create_team_event_with_members(gen_random_uuid(),v_team,'Settling day-only event',array[v_day],'[null]'::jsonb,array[]::uuid[])->>'eventId')::uuid;
  perform public.save_access_role_settings(v_team,v_event_phrase,0,true,v_phrase,'member',gen_random_uuid());
  v_day_code:=public.set_event_day_invite(v_team,v_event_phrase,v_day,true)#>>'{invites,0,code}';
  v_settling_day_code:=public.set_event_day_invite(v_team,v_event_settling,v_day,true)#>>'{invites,0,code}';
  perform public.update_event_member(gen_random_uuid(),v_team,v_event_revoked,v_promote_sync,'runner','active','runner','revoked');

  -- Set up revoked day member and settling day-only member.
  perform pg_temp.role_sync_actor(v_admin_day_revoked);
  perform public.join_event_day(v_day_code,'Admin revoked day');
  perform pg_temp.role_sync_actor(v_admin_day_only);
  perform public.join_event_day(v_settling_day_code,'Admin day-only');
  perform pg_temp.role_sync_actor(v_owner);
  perform public.set_event_day_member_active(v_team,v_event_phrase,v_admin_day_revoked,v_day,false);

  reset role;
  update public.events set status='settling' where id=v_event_settling;
  insert into public.events(team_id,id,name,status,membership_mode) values
    (v_team,v_event_archived,'Archived event','archived','selected');
  insert into public.event_members(team_id,event_id,user_id,role,status) values
    (v_team,v_event_archived,v_owner,'owner','active'),
    (v_team,v_event_archived,v_promote_sync,'runner','active');

  set local role authenticated;

  -- 1b. Directory advertises joinRole and distinguishes hasFullAccess from day-only access.
  perform pg_temp.role_sync_actor(v_owner);
  select item into v_dir_entry from jsonb_array_elements(public.list_team_activity_directory(v_team)->'events') item
    where item->>'id'=v_event_join::text;
  if v_dir_entry->>'canJoin' is distinct from 'true' or v_dir_entry->>'joinRole' is distinct from 'owner'
    or v_dir_entry->>'hasFullAccess' is distinct from 'false' then
    raise exception 'Team directory did not advertise owner joinRole/hasFullAccess: %',v_dir_entry;
  end if;

  perform pg_temp.role_sync_actor(v_admin_day_only);
  select item into v_dir_entry from jsonb_array_elements(public.list_team_activity_directory(v_team)->'events') item
    where item->>'id'=v_event_settling::text;
  if v_dir_entry->>'canEnter' is distinct from 'true' or v_dir_entry->>'hasFullAccess' is distinct from 'false'
    or v_dir_entry->>'canJoin' is distinct from 'false' or v_dir_entry ? 'joinRole' then
    raise exception 'Settling day-only directory entry failed to distinguish partial access: %',v_dir_entry;
  end if;
  select item into v_dir_entry from jsonb_array_elements(public.list_team_activity_directory(v_team)->'events') item
    where item->>'id'=v_event_join::text;
  if v_dir_entry->>'joinRole' is distinct from 'lead' then
    raise exception 'Team directory did not advertise lead joinRole for admin: %',v_dir_entry;
  end if;

  -- 2. Formal team owner self-joins selected event -> 'owner'
  perform pg_temp.role_sync_actor(v_owner);
  perform public.join_team_activity(v_team,v_event_join);
  if not private.can_manage_event(v_team,v_event_join) then
    raise exception 'Team owner did not receive activity management on self-join.';
  end if;
  select item into v_item from jsonb_array_elements(public.get_event_members(v_team,v_event_join)->'members') item
    where item->>'userId'=v_owner::text;
  if v_item->>'role' is distinct from 'lead' or v_item->>'activityRole' is distinct from 'owner'
    or v_item->>'teamRole' is not null or v_item->>'memberTeamRole' is distinct from 'owner' then
    raise exception 'Team owner self-join role projection failed: %',v_item;
  end if;

  -- 3. Formal team admin self-joins selected event -> 'lead'
  perform pg_temp.role_sync_actor(v_admin_phrase);
  perform public.join_team_activity(v_team,v_event_join);
  if not private.can_manage_event(v_team,v_event_join) then
    raise exception 'Team admin did not receive activity management on self-join.';
  end if;
  select item into v_item from jsonb_array_elements(public.get_event_members(v_team,v_event_join)->'members') item
    where item->>'userId'=v_admin_phrase::text;
  if v_item->>'role' is distinct from 'lead' or v_item ? 'activityRole'
    or v_item->>'memberTeamRole' is distinct from 'admin' then
    raise exception 'Team admin self-join role projection failed: %',v_item;
  end if;

  -- 4. Ordinary formal member & legacy guest self-join -> 'runner' / 'viewer'
  perform pg_temp.role_sync_actor(v_member);
  perform public.join_team_activity(v_team,v_event_join);
  if private.can_manage_event(v_team,v_event_join) then
    raise exception 'Ordinary team member escalated on self-join.';
  end if;
  perform pg_temp.role_sync_actor(v_guest_member);
  perform public.join_team_activity(v_team,v_event_join);
  select item into v_item from jsonb_array_elements(public.get_event_members(v_team,v_event_join)->'members') item
    where item->>'userId'=v_guest_member::text;
  if v_item->>'role' is distinct from 'viewer' or private.can_manage_event(v_team,v_event_join) then
    raise exception 'Legacy team guest did not self-join as viewer: %',v_item;
  end if;

  -- 5. Formal team admin joins selected event via member-level event passphrase -> 'lead'
  perform pg_temp.role_sync_actor(v_admin_phrase);
  v_result:=public.join_by_passphrase('event',v_phrase,'Admin phrase-join',gen_random_uuid());
  if v_result->>'ok' is distinct from 'true' or not private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Formal team admin did not receive lead via event passphrase: %',v_result;
  end if;
  -- Explicitly demoted formal admin re-entering passphrase must NOT re-escalate.
  perform pg_temp.role_sync_actor(v_owner);
  perform public.update_event_member(gen_random_uuid(),v_team,v_event_phrase,v_admin_phrase,'lead','active','runner','active');
  perform pg_temp.role_sync_actor(v_admin_phrase);
  perform public.join_by_passphrase('event',v_phrase,'Admin phrase-join',gen_random_uuid());
  if private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Re-entering event passphrase overrode an explicit demotion to runner.';
  end if;
  -- Formal team owner joins selected event via member-level event passphrase -> 'owner'
  reset role;
  insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
    values(v_team,v_owner_other,'owner','active','Co-owner','member');
  set local role authenticated;
  perform pg_temp.role_sync_actor(v_owner_other);
  v_result:=public.join_by_passphrase('event',v_phrase,'Co-owner',gen_random_uuid());
  if v_result->>'ok' is distinct from 'true' or not private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Formal team owner did not receive owner via event passphrase.';
  end if;
  select item into v_item from jsonb_array_elements(public.get_event_members(v_team,v_event_phrase)->'members') item
    where item->>'userId'=v_owner_other::text;
  if v_item->>'activityRole' is distinct from 'owner' then
    raise exception 'Formal team owner passphrase join did not record owner role: %',v_item;
  end if;

  -- Formal team admin with a revoked day grant must NOT inherit lead via event passphrase.
  perform pg_temp.role_sync_actor(v_admin_day_revoked);
  v_result:=public.join_by_passphrase('event',v_phrase,'Admin revoked day',gen_random_uuid());
  if v_result->>'ok' is distinct from 'true' or private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Formal team admin with revoked day membership inherited management via event passphrase: %',v_result;
  end if;

  -- 6. Outsider joining via event passphrase stays event_guest runner and cannot see memberTeamRole.
  perform pg_temp.role_sync_actor(v_outsider);
  v_result:=public.join_by_passphrase('event',v_phrase,'Event outsider',gen_random_uuid());
  if v_result->>'ok' is distinct from 'true' or private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Outsider passphrase join escalated.';
  end if;
  v_roster:=public.get_event_members(v_team,v_event_phrase);
  if exists(select 1 from jsonb_array_elements(v_roster->'members') m where m ? 'memberTeamRole') then
    raise exception 'Event outsider leaked formal team roles via get_event_members: %',v_roster;
  end if;

  -- 7. Parameter validation on update_team_member p_sync_event_lead
  perform pg_temp.role_sync_actor(v_owner);
  begin
    perform public.update_team_member(v_team,v_promote_sync,gen_random_uuid(),'set_role',v_revision,'member',null,true);
    raise exception 'p_sync_event_lead=true was accepted for member role.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.update_team_member(v_team,v_promote_sync,gen_random_uuid(),'remove',v_revision,null,null,true);
    raise exception 'p_sync_event_lead=true was accepted for remove.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.update_team_member(v_team,v_promote_sync,gen_random_uuid(),'set_role',v_revision,'admin',null,null);
    raise exception 'p_sync_event_lead=null was accepted.';
  exception when invalid_parameter_value then null; end;

  -- 8. Team promotion WITHOUT sync preserves exact isolation & exact legacy response shape
  v_result:=public.update_team_member(v_team,v_promote_nosync,v_op_nosync,'set_role',v_revision,'admin');
  if v_result is distinct from jsonb_build_object('teamId',v_team,'revision',(v_revision+1)::text,'duplicate',false) then
    raise exception 'Default non-sync promotion response changed: %',v_result;
  end if;
  v_revision:=v_revision+1;
  perform pg_temp.role_sync_actor(v_promote_nosync);
  if private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Default team promotion without sync overwrote runner activity role.';
  end if;

  -- 9. Team promotion WITH sync upgrades only active non-archived selected events managed by actor
  perform pg_temp.role_sync_actor(v_owner);
  v_result:=public.update_team_member(v_team,v_promote_sync,v_op_sync,'set_role',v_revision,'admin',null,true);
  if v_result is distinct from jsonb_build_object('teamId',v_team,'revision',(v_revision+1)::text,'duplicate',false,'syncedEventCount',1) then
    raise exception 'Sync promotion returned unexpected result: %',v_result;
  end if;
  -- Exact replay matches and returns duplicate=true with syncedEventCount; mismatched sync flag rejects.
  if public.update_team_member(v_team,v_promote_sync,v_op_sync,'set_role',v_revision,'admin',null,true)
    is distinct from jsonb_build_object('teamId',v_team,'revision',(v_revision+1)::text,'duplicate',true,'syncedEventCount',1) then
    raise exception 'Sync promotion replay did not preserve result.';
  end if;
  begin
    perform public.update_team_member(v_team,v_promote_sync,v_op_sync,'set_role',v_revision,'admin',null,false);
    raise exception 'Operation ID replayed with mismatched p_sync_event_lead.';
  exception when invalid_parameter_value then null; end;

  perform pg_temp.role_sync_actor(v_promote_sync);
  if not private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Sync promotion did not upgrade runner in actor-managed active event.';
  end if;
  if private.can_manage_event(v_team,v_event_unmanaged) then
    raise exception 'Sync promotion escalated member in an event the actor does not manage.';
  end if;
  if private.can_read_event(v_team,v_event_unjoined) then
    raise exception 'Sync promotion force-added member to an unjoined event.';
  end if;
  if private.can_read_event(v_team,v_event_revoked) then
    raise exception 'Sync promotion revived a revoked event membership.';
  end if;
  if private.can_manage_event(v_team,v_event_archived) then
    raise exception 'Sync promotion mutated an archived event membership.';
  end if;

  -- 10. Demotion, ownership transfer, self-sync, and idempotent self-join isolation
  v_revision:=v_revision+1;
  -- Legacy guest who self-joined as viewer upgrades to lead when promoted with sync.
  perform pg_temp.role_sync_actor(v_owner);
  v_result:=public.update_team_member(v_team,v_guest_member,gen_random_uuid(),'set_role',v_revision,'admin',null,true);
  if (v_result->>'syncedEventCount')::int is distinct from 1 then
    raise exception 'Sync promotion did not upgrade legacy viewer in actor-managed event: %',v_result;
  end if;
  v_revision:=v_revision+1;
  perform pg_temp.role_sync_actor(v_guest_member);
  if not private.can_manage_event(v_team,v_event_join) then
    raise exception 'Legacy viewer promoted with sync did not gain event management.';
  end if;

  -- Team demotion preserves independently assigned activity lead role.
  perform pg_temp.role_sync_actor(v_owner);
  perform public.update_team_member(v_team,v_promote_sync,gen_random_uuid(),'set_role',v_revision,'member');
  v_revision:=v_revision+1;
  perform pg_temp.role_sync_actor(v_promote_sync);
  if not private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Team demotion stripped independently assigned activity lead role.';
  end if;

  -- Demoted activity runner who is team admin cannot self-escalate via join_team_activity or self sync.
  perform pg_temp.role_sync_actor(v_admin_phrase);
  perform public.join_team_activity(v_team,v_event_phrase);
  if private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Repeating join_team_activity overrode an explicit runner demotion.';
  end if;
  perform public.update_team_member(v_team,v_admin_phrase,gen_random_uuid(),'set_role',v_revision,'admin',null,true);
  v_revision:=v_revision+1;
  if private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Team admin self-sync escalated an activity they do not manage.';
  end if;

  -- Re-saving an existing team admin with sync enabled must not overwrite explicit runner grants.
  perform pg_temp.role_sync_actor(v_owner);
  v_result:=public.update_team_member(v_team,v_admin_phrase,gen_random_uuid(),'set_role',v_revision,'admin',null,true);
  v_revision:=v_revision+1;
  if (v_result->>'syncedEventCount')::int is distinct from 0 then
    raise exception 'No-op admin set_role with sync mutated existing activity roles: %',v_result;
  end if;
  perform pg_temp.role_sync_actor(v_admin_phrase);
  if private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'No-op admin set_role overwrote an explicit runner demotion.';
  end if;

  -- Team ownership transfer does not elevate an existing runner grant in selected activities.
  perform pg_temp.role_sync_actor(v_owner);
  perform public.update_team_member(v_team,v_promote_nosync,gen_random_uuid(),'transfer_ownership',v_revision);
  perform pg_temp.role_sync_actor(v_promote_nosync);
  if private.can_manage_event(v_team,v_event_phrase) then
    raise exception 'Team ownership transfer elevated an existing activity runner grant.';
  end if;

  reset role;
end $$;

select 'Team admin activity role sync, passphrase alignment, optional promotion sync, and roster scoping passed.' as verification;
rollback;
