-- Personal drawing profiles follow the signed-in account across browsers.
-- Apply after event-maps.sql. Team membership never grants profile access.
begin;

create function private.valid_map_draw_preset(p_preset jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select case when jsonb_typeof(p_preset)='object' and octet_length(p_preset::text)<=1024
    and p_preset - array['prefix','shape','width','height']='{}'::jsonb
    and jsonb_typeof(p_preset->'prefix')='string'
    and length(p_preset->>'prefix') between 1 and 40
    and jsonb_typeof(p_preset->'shape')='string'
    and p_preset->>'shape' in ('single','vertical','vertical-reversed','horizontal','horizontal-reversed',
      'diagonal','diagonal-reversed','anti-diagonal','anti-diagonal-reversed')
    and jsonb_typeof(p_preset->'width')='number' and jsonb_typeof(p_preset->'height')='number'
  then (p_preset->>'width')::numeric between 0.001 and 1
    and (p_preset->>'height')::numeric between 0.001 and 1
    and translate(normalize(p_preset->>'prefix',NFKC),
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF','')
      collate "C" ~ '^[A-Za-zぁ-ゖァ-ヺー]+$'
  else false end;
$$;

create table public.map_draw_presets (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  name text not null check (length(name) between 1 and 40 and name ~ '[^[:space:]]' and name collate "C" !~ '[[:cntrl:]]'),
  preset jsonb not null check (private.valid_map_draw_preset(preset)),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id,id),
  unique (user_id,name)
);
alter table public.map_draw_presets enable row level security;
revoke all on public.map_draw_presets from public,anon,authenticated;
grant select,insert,update,delete on public.map_draw_presets to authenticated;

create policy map_draw_presets_owner_select on public.map_draw_presets for select to authenticated
  using (user_id=(select auth.uid()) and (select auth.jwt())->'is_anonymous'='false'::jsonb);
create policy map_draw_presets_owner_insert on public.map_draw_presets for insert to authenticated
  with check (user_id=(select auth.uid()) and (select auth.jwt())->'is_anonymous'='false'::jsonb);
create policy map_draw_presets_owner_update on public.map_draw_presets for update to authenticated
  using (user_id=(select auth.uid()) and (select auth.jwt())->'is_anonymous'='false'::jsonb)
  with check (user_id=(select auth.uid()) and (select auth.jwt())->'is_anonymous'='false'::jsonb);
create policy map_draw_presets_owner_delete on public.map_draw_presets for delete to authenticated
  using (user_id=(select auth.uid()) and (select auth.jwt())->'is_anonymous'='false'::jsonb);

create function private.guard_map_draw_preset() returns trigger
language plpgsql volatile security invoker set search_path = '' as $$
begin
  if new.user_id is distinct from (select auth.uid())
    or (select auth.jwt())->'is_anonymous' is distinct from 'false'::jsonb then
    raise exception 'A permanent signed-in profile owner is required.' using errcode='42501';
  end if;
  -- Serialize this owner's browser writes before checking the profile count.
  -- Existing-ID upserts and same-name conflicts do not consume another slot.
  perform pg_advisory_xact_lock(hashtextextended('stallrun.map_draw_presets/'||new.user_id::text,0));
  if tg_op='INSERT' and not exists (
    select 1 from public.map_draw_presets p where p.user_id=new.user_id and (p.id=new.id or p.name=new.name)
  ) and (select count(*) from public.map_draw_presets p where p.user_id=new.user_id)>=20 then
    raise exception 'Save at most twenty drawing profiles per account.' using errcode='23514';
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
create trigger map_draw_preset_guard before insert or update on public.map_draw_presets
  for each row execute function private.guard_map_draw_preset();

revoke all on function private.valid_map_draw_preset(jsonb),private.guard_map_draw_preset() from public,anon,authenticated;
grant execute on function private.valid_map_draw_preset(jsonb) to authenticated;
comment on table public.map_draw_presets is 'Personal drawing presets, limited to twenty per permanent account. No team or activity sharing.';
notify pgrst,'reload schema';
commit;
