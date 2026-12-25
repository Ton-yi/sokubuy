-- Wave G1: Event search keywords for AI booth catalog finder
--   - Add nullable search_keywords text (<= 300 chars) on public.events.
--   - Add public.set_event_search_keywords (backward-compatible sibling to set_event_official_url).
--   - Add public.booth_catalog_finder_check_access (caller-scoped task-write check + event context).
--   - Surgically project searchKeywords into private.list_my_access_spaces,
--     private.list_team_activity_directory, and eventSearchKeywords into private.tweet_ai_access.
begin;
set local lock_timeout = '5s';

alter table public.events
  add column if not exists search_keywords text,
  drop constraint if exists events_search_keywords_check;

alter table public.events
  add constraint events_search_keywords_check
    check (search_keywords is null or char_length(search_keywords) <= 300);

create or replace function public.set_event_search_keywords(
  p_team_id uuid,
  p_event_id uuid,
  p_search_keywords text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_keywords text;
begin
  if p_team_id is null or p_event_id is null then
    raise exception 'Select a valid team and activity.' using errcode = '22023';
  end if;
  perform 1 from public.teams where id = p_team_id for no key update;
  select * into v_event from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id) for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  v_keywords := nullif(btrim(coalesce(p_search_keywords, '')), '');
  if v_keywords is not null and (char_length(v_keywords) > 300 or v_keywords ~ '[[:cntrl:]]') then
    raise exception 'Search keywords must be 300 characters or fewer without control characters.' using errcode = '22023';
  end if;
  update public.events
    set search_keywords = v_keywords
    where (team_id, id) = (p_team_id, p_event_id)
    returning * into v_event;
  return jsonb_build_object(
    'teamId', v_event.team_id,
    'eventId', v_event.id,
    'searchKeywords', v_event.search_keywords
  );
end;
$$;

create or replace function public.booth_catalog_finder_check_access(
  p_team_id uuid,
  p_event_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
begin
  if p_team_id is null or p_event_id is null then
    raise exception 'Select a valid team and activity.' using errcode = '22023';
  end if;
  select * into v_event from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id);
  if not found or not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'An activity manager is required to search and update booth catalogs.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'canWriteTasks', true,
    'teamId', v_event.team_id,
    'eventId', v_event.id,
    'eventName', v_event.name,
    'searchKeywords', v_event.search_keywords,
    'officialUrl', v_event.official_url,
    'eventStatus', v_event.status
  );
end;
$$;

-- Surgically extend existing deployed projections without disturbing later migrations' fields.
do $$
declare
  surface record;
  src text;
  addition text;
begin
  for surface in select * from (values
    ('private.list_my_access_spaces()'::regprocedure, $a$'officialUrl', e.official_url,$a$, $k$'searchKeywords'$k$, $add$
    'searchKeywords', e.search_keywords,$add$),
    ('private.list_team_activity_directory(uuid)'::regprocedure, $a$'officialUrl', e.official_url,$a$, $k$'searchKeywords'$k$, $add$
    'searchKeywords', e.search_keywords,$add$),
    ('private.tweet_ai_access(text,uuid,uuid,uuid,text,boolean)'::regprocedure, $a$'eventName', e.name,$a$, $k$'eventSearchKeywords'$k$, $add$
    'eventSearchKeywords', e.search_keywords,$add$)
  ) as reads(fn, anchor, guard_key, extra) loop
    src := pg_get_functiondef(surface.fn);
    if position(surface.guard_key in src) > 0 then continue; end if;
    if cardinality(string_to_array(src, surface.anchor)) <> 2 then
      raise exception 'Unexpected projection anchor in %.', surface.fn;
    end if;
    addition := surface.anchor || surface.extra;
    src := replace(src, surface.anchor, addition);
    execute src;
  end loop;
end $$;

revoke all on function
  public.set_event_search_keywords(uuid, uuid, text),
  public.booth_catalog_finder_check_access(uuid, uuid)
  from public, anon, authenticated, service_role;

grant execute on function
  public.set_event_search_keywords(uuid, uuid, text),
  public.booth_catalog_finder_check_access(uuid, uuid)
  to authenticated;

notify pgrst, 'reload schema';
commit;
