-- Hosted/local acceptance under real PostgreSQL roles. Disposable fixtures all roll back.
begin;
do $$
declare
  owner_user uuid:=gen_random_uuid(); member_user uuid:=gen_random_uuid(); guest_user uuid:=gen_random_uuid();
  revoked_user uuid:=gen_random_uuid(); rate_user uuid:=gen_random_uuid(); another_user uuid:=gen_random_uuid(); invite_user uuid:=gen_random_uuid();
  team_key uuid:=gen_random_uuid(); event_key uuid:=gen_random_uuid(); other_event uuid:=gen_random_uuid();
  venue_key uuid:=gen_random_uuid(); hall_key uuid:=gen_random_uuid(); private_hall uuid:=gen_random_uuid();
  event_settings_op uuid:=gen_random_uuid(); team_settings_op uuid:=gen_random_uuid(); join_op uuid:=gen_random_uuid(); publication_op uuid:=gen_random_uuid();
  result jsonb; original_settings jsonb; roster jsonb; spaces jsonb; published jsonb;
  i integer; columns_before integer;
begin
  if has_function_privilege('anon','public.join_by_passphrase(text,text,text,uuid)','execute')
    or has_function_privilege('anon','public.save_access_settings(uuid,uuid,integer,boolean,text,text,uuid)','execute')
    or has_table_privilege('authenticated','private.access_passphrases','select')
    or has_table_privilege('authenticated','private.access_phrase_secret','select') then raise exception 'Private passphrase boundaries exposed.'; end if;
  insert into auth.users(id) values(owner_user),(member_user),(guest_user),(revoked_user),(rate_user),(another_user),(invite_user);
  insert into public.teams(id,name,created_by) values(team_key,'Passphrase verification team',owner_user);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (team_key,owner_user,'owner','Owner'),(team_key,member_user,'member','Member'),(team_key,revoked_user,'member','Revoked');
  update public.team_members set status='revoked' where user_id=revoked_user;
  insert into public.events(id,team_id,name) values(event_key,team_key,'Public joining fixture'),(other_event,team_key,'Private other event');
  insert into public.event_members(team_id,event_id,user_id,role) values(team_key,event_key,owner_user,'lead'),(team_key,event_key,member_user,'viewer');
  insert into public.venues(id,team_id,name) values(venue_key,team_key,'東京ビッグサイト');
  insert into public.halls(id,team_id,venue_id,name) values(hall_key,team_key,venue_key,'東１２３'),(private_hall,team_key,venue_key,'未公開展厅');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  result:=public.get_access_settings(team_key,event_key);
  if result->>'enabled'<>'false' or result->>'revision'<>'0' or result->>'privacy'<>'high' then raise exception 'Initial access defaults invalid.'; end if;
  original_settings:=public.save_access_settings(team_key,event_key,0,true,'ＧＵＥＳＴ－ＭＡＰ－１２３４','high',event_settings_op);
  result:=public.save_access_settings(team_key,null,0,true,'TeamSecret-東京1234',null,team_settings_op);
  if original_settings->>'revision'<>'1' or result->>'enabled'<>'true' or result?'passphrase' or result?'verifier' then raise exception 'Save settings projection invalid.'; end if;
  if public.save_access_settings(team_key,event_key,0,true,'GUEST-MAP-1234','high',event_settings_op)<>original_settings then raise exception 'Normalized settings retry not idempotent.'; end if;
  begin perform public.save_access_settings(team_key,event_key,0,true,null,'low',gen_random_uuid()); raise exception 'Stale settings accepted.';
    exception when serialization_failure then null; end;
  begin perform public.save_access_settings(team_key,event_key,1,true,'short','high',gen_random_uuid()); raise exception 'Short phrase accepted.';
    exception when invalid_parameter_value then null; end;
  begin perform public.save_access_settings(team_key,other_event,0,true,'GUEST-MAP-1234','high',gen_random_uuid()); raise exception 'Ambiguous global phrase accepted.';
    exception when unique_violation then null; end;
  perform public.save_access_settings(team_key,other_event,0,true,repeat('あ',30)||'が・か','high',gen_random_uuid());
  insert into storage.objects(bucket_id,name,owner_id,metadata) values('stallrun-event-maps',team_key::text||'/'||event_key::text||'/'||publication_op::text,
    owner_user::text,'{"size":1234,"mimetype":"image/png"}');
  published:=public.publish_event_map(team_key,event_key,publication_op,venue_key,hall_key,'東１２３','Published fixture',
    '[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]',
    '{"format":"hyphenated","numberWidth":2}',jsonb_build_object('name','test.png','width',100,'height',100,'opacity',1,
      'path',team_key::text||'/'||event_key::text||'/'||publication_op::text),'[]');
  perform public.create_event_invitation(gen_random_uuid(),team_key,event_key,'viewer',repeat('a',64));
  perform set_config('request.jwt.claims',jsonb_build_object('sub',invite_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',invite_user::text,true);
  result:=public.accept_event_invitation(repeat('a',64),'Invitation guest');
  if private.is_team_member(team_key) or not private.can_read_event(team_key,event_key)
    or public.list_my_access_spaces()#>>'{events,0,isGuest}'<>'true' then raise exception 'Legacy activity invitation granted team asset access.'; end if;
  if public.join_by_passphrase('event',repeat('あ',30)||'が・き','Invitation guest',gen_random_uuid())->>'ok'<>'false'
    or public.join_by_passphrase('event',repeat('あ',30)||'が・か','Invitation guest',gen_random_uuid())->>'ok'<>'true' then
    raise exception 'Japanese passphrase tail after 72 UTF-8 bytes was ignored.'; end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',member_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',member_user::text,true);
  begin perform public.get_access_settings(team_key,null); raise exception 'Ordinary member read settings.';
    exception when insufficient_privilege then null; end;
  begin perform public.save_access_settings(team_key,event_key,1,false,null,null,gen_random_uuid()); raise exception 'Ordinary member changed settings.';
    exception when insufficient_privilege then null; end;
  result:=public.join_by_passphrase('event','GUEST-MAP-1234','Member',gen_random_uuid());
  if result->>'ok'<>'true' or result->>'duplicate'<>'true' or result->>'membershipKind'<>'member' then raise exception 'Existing membership was not preserved.'; end if;
  if not exists(select 1 from public.event_members where user_id=member_user and role='viewer') then raise exception 'Existing event role was changed.'; end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',guest_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',guest_user::text,true);
  result:=public.join_by_passphrase('event','wrong-passphrase','Guest',gen_random_uuid());
  if result<>jsonb_build_object('ok',false,'reason','unavailable') then raise exception 'Invalid phrase leaked scope.'; end if;
  result:=public.join_by_passphrase('event','GUEST-MAP-1234','Guest',join_op);
  if result->>'ok'<>'true' or result->>'membershipKind'<>'event_guest' or result->>'eventId'<>event_key::text then raise exception 'Event joining failed.'; end if;
  if public.join_by_passphrase('event','GUEST-MAP-1234','Guest',join_op)->>'duplicate'<>'true' then raise exception 'Join receipt retry failed.'; end if;
  if private.is_team_member(team_key) or not private.can_read_event(team_key,event_key) or private.can_read_event(team_key,other_event)
    or private.can_manage_event(team_key,event_key) or private.can_view_event_member_profiles(team_key,event_key) then raise exception 'Guest event scope/privacy invalid.'; end if;
  if private.can_access_map_draft_image(team_key::text||'/'||team_key::text||'/template/'||repeat('a',64))
    or private.can_upload_map_draft_image(team_key::text||'/'||team_key::text||'/template/'||repeat('a',64))
    or not private.can_access_event_map_image(team_key::text||'/'||event_key::text||'/'||publication_op::text,false,false)
    or private.can_access_event_map_image(team_key::text||'/'||other_event::text||'/'||publication_op::text,false,false)
    or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-event-maps' and o.name=team_key::text||'/'||event_key::text||'/'||publication_op::text) then
    raise exception 'Guest image access crossed scope or lost the published image.'; end if;
  if exists(select 1 from public.teams where id=team_key) or exists(select 1 from public.halls where id=private_hall)
    or not exists(select 1 from public.halls where id=hall_key) or not exists(select 1 from public.venues where id=venue_key)
    or not exists(select 1 from public.event_maps where id=(published->>'id')::uuid)
    or not exists(select 1 from public.template_versions where id=(select template_version_id from public.event_maps where id=(published->>'id')::uuid)) then
    raise exception 'Guest published map metadata RLS scope failed.'; end if;
  roster:=public.get_event_members(team_key,event_key);
  if roster->>'canManage'<>'false' or jsonb_array_length(roster->'members')<>4 or roster->'invitations'<>'[]'::jsonb then raise exception 'Guest necessary member roster failed.'; end if;
  begin perform public.list_map_drafts(team_key,null); raise exception 'Guest read team templates.';
    exception when insufficient_privilege then null; end;
  begin perform public.list_map_halls(team_key,null); raise exception 'Guest read entire catalogue.';
    exception when insufficient_privilege then null; end;
  spaces:=public.list_my_access_spaces();
  if spaces->'teams'<>'[]'::jsonb or jsonb_array_length(spaces->'events')<>1 or spaces#>>'{events,0,isGuest}'<>'true'
    or spaces#>>'{events,0,canViewMemberProfiles}'<>'false' or spaces#>>'{events,0,canManage}'<>'false' then raise exception 'Guest personal listing leaked team/other events.'; end if;
  begin perform public.save_access_settings(team_key,event_key,1,false,null,null,gen_random_uuid()); raise exception 'Guest changed access settings.';
    exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  begin perform public.update_event_member(gen_random_uuid(),team_key,event_key,guest_user,'runner','active','lead','active');
    raise exception 'Event guest was promoted to activity lead without joining team.';
    exception when invalid_parameter_value then null; end;
  result:=public.update_event_member(gen_random_uuid(),team_key,event_key,member_user,'viewer','active','lead','active');
  if result->>'role'<>'lead' then raise exception 'Full team member lead promotion stopped working.'; end if;
  perform public.update_event_member(gen_random_uuid(),team_key,event_key,member_user,'lead','active','viewer','active');
  result:=public.save_access_settings(team_key,event_key,1,true,null,'low',gen_random_uuid());
  if result->>'revision'<>'2' or result->>'privacy'<>'low' then raise exception 'Privacy-only update did not keep phrase.'; end if;
  if public.save_access_settings(team_key,event_key,0,true,'GUEST-MAP-1234','high',event_settings_op)<>original_settings then raise exception 'Old save retry changed its immutable result.'; end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',guest_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',guest_user::text,true);
  if not private.can_view_event_member_profiles(team_key,event_key) or private.is_team_member(team_key) then raise exception 'Low privacy incorrectly escalated team access.'; end if;
  spaces:=public.list_my_access_spaces();
  if spaces#>>'{events,0,privacy}'<>'low' or spaces#>>'{events,0,canViewMemberProfiles}'<>'true' then raise exception 'Low privacy capability did not update.'; end if;
  result:=public.join_by_passphrase('team','TeamSecret-東京1234','Guest upgrade',gen_random_uuid());
  if result->>'ok'<>'true' or result->>'membershipKind'<>'member' or not private.is_team_member(team_key) then raise exception 'Explicit team joining did not promote guest to member.'; end if;
  if public.list_my_access_spaces()#>>'{teams,0,canManage}'<>'false' then raise exception 'Team joining granted management.'; end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',revoked_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',revoked_user::text,true);
  if public.join_by_passphrase('team','TeamSecret-東京1234','Revoked',gen_random_uuid())->>'ok'<>'false'
    or public.join_by_passphrase('event','GUEST-MAP-1234','Revoked',gen_random_uuid())->>'ok'<>'false' then raise exception 'Revoked team membership restored.'; end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',rate_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',rate_user::text,true);
  for i in 1..10 loop result:=public.join_by_passphrase('event','does-not-exist-123','Rate user',gen_random_uuid());
    if result->>'reason'<>'unavailable' then raise exception 'Unexpected rate window.'; end if; end loop;
  result:=public.join_by_passphrase('event','GUEST-MAP-1234','Rate user',gen_random_uuid());
  if result->>'reason'<>'rate_limited' or (result->>'retryAfterSeconds')::integer not between 1 and 900 then raise exception 'Failed attempts rolled back or limiter failed.'; end if;
  reset role;
  if not exists(select 1 from private.access_join_attempts where user_id=rate_user and attempts=10) then raise exception 'Rate counter was not persisted.'; end if;
  update private.access_join_attempts set window_started_at=clock_timestamp()-interval '16 minutes' where user_id=rate_user;
  set local role authenticated;
  result:=public.join_by_passphrase('event','GUEST-MAP-1234','Rate user',gen_random_uuid());
  if result->>'ok'<>'true' then raise exception 'Rate window did not reset.'; end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  result:=public.save_access_settings(team_key,event_key,2,true,'Rotated-Event-5678',null,gen_random_uuid());
  perform set_config('request.jwt.claims',jsonb_build_object('sub',another_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',another_user::text,true);
  if public.join_by_passphrase('event','GUEST-MAP-1234','Another',gen_random_uuid())->>'ok'<>'false' then raise exception 'Rotated old phrase remains valid.'; end if;
  result:=public.join_by_passphrase('event','Rotated-Event-5678','Another',gen_random_uuid());
  if result->>'ok'<>'true' then raise exception 'Rotated phrase failed.'; end if;
  reset role;
  update public.event_members set status='revoked' where team_id=team_key and event_id=event_key and user_id=another_user;
  set local role authenticated;
  if public.join_by_passphrase('event','Rotated-Event-5678','Another',gen_random_uuid())->>'ok'<>'false' then raise exception 'Revoked event membership restored.'; end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  result:=public.save_access_settings(team_key,event_key,3,false,null,'high',gen_random_uuid());
  if result->>'enabled'<>'false' then raise exception 'Passphrase disabling failed.'; end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',member_user,'is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',member_user::text,true);
  if public.join_by_passphrase('event','Rotated-Event-5678','Member',gen_random_uuid())->>'ok'<>'false' then raise exception 'Disabled phrase accepted a new attempt.'; end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',guest_user,'is_anonymous',true)::text,true);
  perform set_config('request.jwt.claim.sub',guest_user::text,true);
  begin perform public.list_my_access_spaces(); raise exception 'Anonymous account accessed private spaces.';
    exception when insufficient_privilege then null; end;
  reset role;
  if exists(select 1 from private.access_passphrases where scope_kind='event' and scope_id=event_key and (lookup_digest is not null or verifier is not null))
    or exists(select 1 from private.access_command_receipts r where r.result::text like '%GUEST-MAP%') then raise exception 'Disabled verifier or plaintext persisted.'; end if;
  set constraints all immediate;
end $$;
select 'Access passphrases: private hashing, normalization, CAS/retries, persistent rate limits, scoped guests, published map metadata, privacy capabilities, personal lists, rotation and revocation passed. All fixtures rolled back.' as verification;
rollback;
