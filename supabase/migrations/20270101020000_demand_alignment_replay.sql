-- #195 rewrites the single code for map resolution, so older commits only
-- record the joined code. Reuse that request's pair only if the incoming
-- single actually resolves to one of its two IDs on the same published map.
-- Do not rewrite the whole boothRef: new requests still need confirmation.
begin;
set local lock_timeout = '5s';

do $migration$
declare
  fn regprocedure := 'private.demand_import_plan_by_date(uuid,uuid,jsonb,jsonb)'::regprocedure;
  ddl text := pg_get_functiondef(fn);
  anchor text := $old$if not (p_overrides ? v_booth_ref) and v_existing.requested_booth_code=v_booth->>'boothCode' then$old$;
begin
  if array_length(string_to_array(ddl, anchor), 1) is distinct from 2 then
    raise exception 'Unexpected import replay guard in %', fn;
  end if;
  execute replace(ddl, anchor, $new$if not (p_overrides ? v_booth_ref) and (
      v_existing.requested_booth_code=v_booth->>'boothCode'
      or (v_existing.joined_booth_id is not null and v_booth->>'status'='ready'
        and v_booth#>>'{target,joinedBoothBId}' is null
        and exists (
          select 1 from private.task_joined_booths pair
          join public.import_batches batch
            on (batch.team_id,batch.event_id,batch.id)=(p_team,p_event,v_existing.import_batch_id)
          cross join lateral jsonb_array_elements(batch.input_snapshot#>'{document,booths}') prior
          where (pair.team_id,pair.event_id,pair.id)=(p_team,p_event,v_existing.joined_booth_id)
            and (v_booth#>>'{target,eventBoothId}')::uuid in (pair.booth_a_id,pair.booth_b_id)
            and prior->>'boothRef'=v_booth_ref
            and prior->>'boothCode'=v_existing.requested_booth_code
            -- Unmarked historical snapshots cannot distinguish a direct ab
            -- import from a prior a/b alignment. Never infer a source half.
            and prior->>'alignedFromBoothCode'=v_booth->>'boothCode'
        ))
    ) then$new$);
end
$migration$;
revoke all on function private.demand_import_plan_by_date(uuid,uuid,jsonb,jsonb)
  from public, anon, authenticated, service_role;
commit;
