-- Hosted/local regression. All randomly isolated Auth and business fixtures roll back.
begin;
set local statement_timeout='30s';
set local lock_timeout='3s';
do $$
declare
  owner_user uuid:=gen_random_uuid(); guest_user uuid:=gen_random_uuid(); another_user uuid:=gen_random_uuid();
  team_key uuid:=gen_random_uuid(); other_team uuid:=gen_random_uuid();
  event_key uuid:=gen_random_uuid(); other_event uuid:=gen_random_uuid();
  legacy_event uuid:=gen_random_uuid(); legacy_join_operation uuid:=gen_random_uuid();
  settings_operation uuid:=gen_random_uuid(); collision_operation uuid:=gen_random_uuid(); error_message text; error_detail text;
  result jsonb; original_settings jsonb; legacy_settings jsonb; legacy_verifier text; legacy_lookup text;
begin
  -- Byte checks use normalized UTF-8 values, not the number of visible characters.
  if not private.access_phrase_valid('abc123') or private.access_phrase_valid('abc12')
    or not private.access_phrase_valid('東京') or private.access_phrase_valid('東')
    or not private.access_phrase_valid('😀ab') or private.access_phrase_valid('😀a')
    or not private.access_phrase_valid(private.normalize_access_passphrase('ＡＢＣ１２３'))
    or private.access_phrase_valid(private.normalize_access_passphrase('ＡＢＣ１２'))
    or private.access_phrase_valid(private.normalize_access_passphrase('  abc12  '))
    or not private.access_phrase_valid(repeat('a',64)) or private.access_phrase_valid(repeat('a',65))
    or not private.access_phrase_valid(repeat('あ',42)) or private.access_phrase_valid(repeat('あ',43))
    or not private.access_phrase_valid(repeat('😀',32)) or private.access_phrase_valid(repeat('😀',33))
    or private.access_phrase_valid(E'abc12\n') or private.access_phrase_valid(null) then
    raise exception 'Six-byte input boundaries are inconsistent.';
  end if;
  if has_function_privilege('anon','private.access_phrase_valid(text)','execute')
    or has_function_privilege('authenticated','private.access_phrase_valid(text)','execute') then
    raise exception 'Internal passphrase validator became directly executable.';
  end if;
  insert into auth.users(id) values(owner_user),(guest_user),(another_user);
  insert into public.teams(id,name,created_by) values
    (team_key,'Six-byte verification team',owner_user),(other_team,'Six-byte other verification team',owner_user);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (team_key,owner_user,'owner','Owner'),(other_team,owner_user,'owner','Owner');
  insert into public.events(id,team_id,name) values
    (event_key,team_key,'Six-byte event'),(other_event,team_key,'Six-byte other event'),(legacy_event,team_key,'Legacy phrase event');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  original_settings:=public.save_access_settings(team_key,null,0,true,'ＡＢＣ１２３',null,settings_operation);
  if original_settings->>'revision'<>'1' or original_settings->>'enabled'<>'true'
    or public.save_access_settings(team_key,null,0,true,'ABC123',null,settings_operation)<>original_settings then
    raise exception 'Six-byte normalized save or replay failed.';
  end if;
  begin
    perform public.save_access_settings(other_team,null,0,true,'abc12',null,gen_random_uuid());
    raise exception 'Five ASCII bytes were accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_access_settings(team_key,other_event,0,true,'東','high',gen_random_uuid());
    raise exception 'Three Japanese UTF-8 bytes were accepted.';
  exception when invalid_parameter_value then null; end;
  perform public.save_access_settings(team_key,event_key,0,true,'東京','high',gen_random_uuid());
  legacy_settings:=public.save_access_settings(team_key,legacy_event,0,true,'Legacy-phrase-2026','high',gen_random_uuid());

  -- A conflicting setting cannot overwrite another scope or advance this scope.
  begin
    perform public.save_access_settings(other_team,null,0,true,'ABC123',null,collision_operation);
    raise exception 'Occupied team phrase was accepted.';
  exception when unique_violation then
    get stacked diagnostics error_message=message_text,error_detail=pg_exception_detail;
    if error_message<>'The passphrase is already in use for this joining type. Choose another.'
      or error_detail<>'The current settings were not changed.' then raise exception 'Occupied response exposed a private key or scope.'; end if;
  end;
  if public.get_access_settings(other_team,null)->>'revision'<>'0' then
    raise exception 'Occupied save changed target settings.';
  end if;
  begin
    perform public.save_access_settings(team_key,other_event,0,true,'東京','high',gen_random_uuid());
    raise exception 'Occupied event phrase was accepted.';
  exception when unique_violation then null; end;
  perform public.save_access_settings(other_team,null,0,true,'DEF456',null,gen_random_uuid());
  perform public.save_access_settings(team_key,other_event,0,true,'大阪','high',gen_random_uuid());
  begin
    perform public.save_access_settings(team_key,null,0,true,'UVW789',null,gen_random_uuid());
    raise exception 'Stale revision overwrote a six-byte phrase.';
  exception when serialization_failure then null; end;

  reset role;
  select p.verifier,p.lookup_digest into strict legacy_verifier,legacy_lookup from private.access_passphrases p
    where p.scope_kind='event' and p.scope_id=legacy_event;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',guest_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',guest_user::text,true);
  set local role authenticated;
  result:=public.join_by_passphrase('event','東京','Guest',gen_random_uuid());
  if result->>'ok'<>'true' or result->>'membershipKind'<>'event_guest' or result->>'eventId'<>event_key::text
    or private.is_team_member(team_key) then raise exception 'Six-byte Japanese event join scope failed.'; end if;
  result:=public.join_by_passphrase('event','Legacy-phrase-2026','Guest',legacy_join_operation);
  if result->>'ok'<>'true' or public.join_by_passphrase('event','Legacy-phrase-2026','Guest',legacy_join_operation)->>'duplicate'<>'true' then
    raise exception 'Existing long phrase or receipt stopped working.'; end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  -- Team and event phrases have separate namespaces; the selected join kind decides the scope.
  perform public.save_access_settings(team_key,event_key,1,true,'ABC123',null,gen_random_uuid());
  perform set_config('request.jwt.claims',jsonb_build_object('sub',another_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',another_user::text,true);
  if public.join_by_passphrase('team','ABC12','Another',gen_random_uuid())->>'ok'<>'false' then
    raise exception 'Short join value was accepted.'; end if;
  result:=public.join_by_passphrase('event','ABC123','Another',gen_random_uuid());
  if result->>'ok'<>'true' or result->>'membershipKind'<>'event_guest' or private.is_team_member(team_key) then
    raise exception 'Cross-kind same phrase granted team membership through event joining.'; end if;
  result:=public.join_by_passphrase('team','ABC123','Another',gen_random_uuid());
  if result->>'ok'<>'true' or result->>'membershipKind'<>'member' or not private.is_team_member(team_key) then
    raise exception 'Six-byte ASCII team join failed.'; end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  perform public.save_access_settings(team_key,null,1,true,'UVW789',null,gen_random_uuid());
  -- Rotating releases the old phrase for a different team and keeps CAS/replay behavior.
  perform public.save_access_settings(other_team,null,1,true,'ABC123',null,collision_operation);
  perform public.save_access_settings(team_key,event_key,2,false,null,null,gen_random_uuid());
  perform set_config('request.jwt.claims',jsonb_build_object('sub',guest_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',guest_user::text,true);
  result:=public.join_by_passphrase('team','ABC123','Guest',gen_random_uuid());
  if result->>'ok'<>'true' or result->>'teamId'<>other_team::text then raise exception 'Released phrase was not reusable in its new team.'; end if;
  if public.join_by_passphrase('event','ABC123','Guest',gen_random_uuid())->>'ok'<>'false' then
    raise exception 'Disabled six-byte phrase remains joinable.'; end if;
  if public.join_by_passphrase('event','Legacy-phrase-2026','Guest',legacy_join_operation)->>'duplicate'<>'true' then
    raise exception 'Unrelated settings changes broke a legacy receipt.'; end if;
  reset role;
  if not exists(select 1 from private.access_passphrases p where p.scope_kind='event' and p.scope_id=legacy_event
    and p.verifier=legacy_verifier and p.lookup_digest=legacy_lookup and p.revision=(legacy_settings->>'revision')::integer) then
    raise exception 'Unrelated short phrase operations rewrote a legacy verifier or revision.';
  end if;
  set constraints all immediate;
end $$;
select 'Six-byte passphrases: UTF-8/NFKC limits, occupied phrases, unchanged legacy verifiers/retries, CAS, scoped joins, rotation and disabling passed. All fixtures rolled back.' as verification;
rollback;
