-- Apply after access-passphrases.sql. Only relax the minimum input byte count;
-- existing salted verifiers, lookup digests, settings and receipts remain intact.
create or replace function private.access_phrase_valid(p_value text) returns boolean
language sql immutable security invoker set search_path='' as $$
  select p_value is not null and length(p_value)<=64 and octet_length(p_value) between 6 and 128
    and p_value !~ '[[:cntrl:]]';
$$;
revoke all on function private.access_phrase_valid(text) from public,anon,authenticated;
comment on function private.access_phrase_valid(text) is
  'Validates already NFKC-normalized and trimmed input: 6-128 UTF-8 bytes, at most 64 code points, no control characters. Does not change stored verifiers or receipts.';

-- Keep collision responses useful without returning the private lookup digest.
create or replace function private.save_access_settings(p_team_id uuid,p_event_id uuid,p_expected_revision integer,
  p_enabled boolean,p_passphrase text,p_privacy text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor(); v_kind text:=case when p_event_id is null then 'team' else 'event' end;
  v_scope uuid:=coalesce(p_event_id,p_team_id); v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_row private.access_passphrases%rowtype; v_receipt private.access_command_receipts%rowtype; v_digest text; v_result jsonb;
  v_lookup text; v_verifier text;
begin
  if p_team_id is null or p_operation_id is null or p_expected_revision is null or p_expected_revision<0 or p_enabled is null
    or (p_privacy is not null and (p_event_id is null or p_privacy not in ('low','high')))
    or (p_passphrase is not null and (not p_enabled or not private.access_phrase_valid(v_phrase))) then
    raise exception 'Access settings are invalid.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-command/'||v_user::text||'/'||p_operation_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-scope/'||v_kind||'/'||v_scope::text,0));
  perform 1 from public.teams t where t.id=p_team_id for key share;
  if p_event_id is not null then perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  else perform 1 from public.team_members m where m.team_id=p_team_id and m.user_id=v_user for update; end if;
  perform private.get_access_settings(p_team_id,p_event_id);
  v_digest:=private.access_phrase_digest(jsonb_build_array(p_team_id,p_event_id,p_expected_revision,p_enabled,v_phrase,p_privacy)::text);
  select * into v_receipt from private.access_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command<>'save_access_settings' or v_receipt.request_digest<>v_digest then raise exception 'The operation was already used.' using errcode='22023'; end if;
    return v_receipt.result;
  end if;
  select * into v_row from private.access_passphrases p where p.scope_kind=v_kind and p.scope_id=v_scope for update;
  if coalesce(v_row.revision,0)<>p_expected_revision then raise exception 'Access settings changed; reload before saving.' using errcode='40001'; end if;
  if p_enabled then
    if v_phrase is null then
      if not coalesce(v_row.enabled,false) then raise exception 'A passphrase is required to enable joining.' using errcode='22023'; end if;
      v_lookup:=v_row.lookup_digest; v_verifier:=v_row.verifier;
    else v_lookup:=private.access_phrase_digest(v_kind||'/'||v_phrase); v_verifier:=private.access_phrase_hash(v_phrase); end if;
  end if;
  insert into private.access_passphrases(scope_kind,scope_id,team_id,event_id,enabled,revision,lookup_digest,verifier,updated_by)
    values(v_kind,v_scope,p_team_id,p_event_id,p_enabled,p_expected_revision+1,v_lookup,v_verifier,v_user)
    on conflict(scope_kind,scope_id) do update set enabled=excluded.enabled,revision=excluded.revision,lookup_digest=excluded.lookup_digest,
      verifier=excluded.verifier,updated_by=excluded.updated_by,updated_at=clock_timestamp();
  if p_privacy is not null then update public.events e set outsider_privacy=p_privacy where e.team_id=p_team_id and e.id=p_event_id; end if;
  v_result:=private.get_access_settings(p_team_id,p_event_id);
  insert into private.access_command_receipts(user_id,operation_id,command,request_digest,result)
    values(v_user,p_operation_id,'save_access_settings',v_digest,v_result);
  return v_result;
exception when unique_violation then
  -- The index's raw DETAIL contains the private HMAC lookup value. Keep the
  -- conventional conflict SQLSTATE, but never expose its key or another scope.
  raise exception 'The passphrase is already in use for this joining type. Choose another.'
    using errcode='23505',detail='The current settings were not changed.';
end $$;
