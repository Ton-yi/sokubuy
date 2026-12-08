-- Run as the migration administrator after the cutover. All fixtures roll back.
begin;

do $verify$
declare
  offenders text;
  actor uuid := gen_random_uuid();
  team uuid := gen_random_uuid();
  draft uuid := gen_random_uuid();
  file jsonb := '{"format":"stallrun.map-template.v1","name":"Conflict probe","numbering":{"format":"compact","numberWidth":2},"cells":[]}';
begin
  select string_agg(p.oid::regprocedure::text, E'\n' order by p.oid::regprocedure::text)
    into offenders
    from pg_proc p join pg_namespace n on p.pronamespace = n.oid
    where n.nspname in ('public','private') and p.prokind = 'f'
      and p.prosrc ~* $pattern$(?:\merrcode\s*(?::=|=)\s*'|\mraise\s+(?:exception\s+)?(?:sqlstate\s+')?)(?:40001|40P01|serialization_failure|deadlock_detected)\M$pattern$;
  if offenders is not null then
    raise exception 'Retryable business exceptions remain in:%', E'\n' || offenders;
  end if;

  insert into auth.users(id) values(actor);
  insert into public.teams(id,name,created_by) values(team,'PT409 verification',actor);
  insert into public.team_members(team_id,user_id,role,display_name) values(team,actor,'owner','Verifier');
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  perform public.save_map_draft(team,null,draft,0,file,null,null,gen_random_uuid());
  begin
    perform public.save_map_draft(team,null,draft,0,file,null,null,gen_random_uuid());
    raise exception 'Stale draft revision unexpectedly succeeded';
  exception when sqlstate 'PT409' then
    if sqlerrm <> 'A newer map asset revision exists.' then raise; end if;
  end;
  if (select count(*) from public.list_map_draft_versions(team,null,draft)) <> 1 then
    raise exception 'Rejected save changed the draft history';
  end if;
end;
$verify$;

rollback;
