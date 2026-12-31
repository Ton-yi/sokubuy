-- Keep the Wave K signatures, role checks and receipt paths. Abort the whole
-- migration if a deployed function no longer has exactly the expected guard.
begin;
set local lock_timeout = '5s';

do $patch$
declare
  edit record;
  definition text;
begin
  for edit in select * from (values
    -- A portal actor may never fall back to the service's unconstrained lookup.
    -- NULL link IDs now take the existing missing/expired link path.
    ('public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid)'::regprocedure,
      $old$elsif p_actor_kind = 'customer_portal' and p_portal_link_id is not null then$old$,
      $new$elsif p_actor_kind = 'customer_portal' then$new$),

    -- Before a booth is selected, require at least one addable map in the
    -- day/hall intersection. Both reservation and finalization use this guard.
    ('private.customer_portal_check_upload_scope(private.customer_portal_links,text,text,uuid,uuid,boolean)'::regprocedure,
      $old$if p_booth_id is not null then$old$,
      $new$if p_booth_id is null and (v_allowed_days is not null or v_allowed_halls is not null) and not exists (
      select from public.event_maps m
      join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
      join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
      where (m.team_id,m.event_id)=(p_link.team_id,p_link.event_id)
        and m.published_booth_count > 0
        and private.customer_portal_location_in_scope(v_allowed_days,v_allowed_halls,m.event_day,m.hall_id)
        and private.task_entry_day_open(p_link.team_id,p_link.event_id,m.event_day)
    ) then
      raise exception 'No open map in the allowed scope of this share link.' using errcode='23514';
    end if;
    if p_booth_id is not null then$new$),

    -- A pasted booth code and the selected day/hall may disagree. Never turn
    -- contradicting location evidence into a unique, automatically bound hit.
    ('private.resolve_booth_lookup(uuid,uuid,uuid,text,date,text,text,text,uuid,date[],uuid[])'::regprocedure,
      $old$if v_target_day is null and v_day_ordinal is not null then$old$,
      $new$if v_day_ordinal is not null then$new$),
    ('private.resolve_booth_lookup(uuid,uuid,uuid,text,date,text,text,text,uuid,date[],uuid[])'::regprocedure,
      $old$if not found then return miss; end if;$old$,
      $new$if not found or (p_event_day is not null and p_event_day <> v_target_day) then return miss; end if;$new$),
    ('private.resolve_booth_lookup(uuid,uuid,uuid,text,date,text,text,text,uuid,date[],uuid[])'::regprocedure,
      $old$hint is not null and (
      strpos(regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),hint)>0
      or (hint ~ '^[東西南][1-8]$'
        and strpos(regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),left(hint,1))>0
        and strpos(regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),right(hint,1))>0)
    )$old$,
      $new$hint is not null and not exists (
      select from unnest(array[hint,replace(lookup->>'hallHint','东','東')]) as hints(tag)
      cross join lateral (select regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),
        'ホール|[館馆[:space:]]','','g') as hall_key) names
      cross join lateral (select substring(hall_key from '([東西南][0-9]+)') as zone) labels
      where tag is not null and not case
        -- Expand consecutive compact numbers (東123, 西12), never 東10.
        when tag ~ '^[東西南][0-9]+$' then zone is not null and (zone = tag or (
          length(tag) = 2 and left(zone,1) = left(tag,1)
          and strpos('123456789',substr(zone,2)) > 0 and strpos(zone,right(tag,1)) > 0))
        else strpos(hall_key,tag)>0
      end
    )$new$)
  ) as patches(fn, original, replacement) loop
    definition := replace(pg_get_functiondef(edit.fn), E'\r\n', E'\n');
    if cardinality(string_to_array(definition, edit.original)) <> 2 then
      raise exception 'Unexpected scope guard in %', edit.fn;
    end if;
    execute replace(definition, edit.original, edit.replacement);
  end loop;
end $patch$;

revoke all on function
  private.customer_portal_check_upload_scope(private.customer_portal_links,text,text,uuid,uuid,boolean),
  private.resolve_booth_lookup(uuid,uuid,uuid,text,date,text,text,text,uuid,date[],uuid[]),
  public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
