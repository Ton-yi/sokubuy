-- Push candidates carry the current display name and no longer the old one.
do $$
declare v_old int; v_new int;
begin
  select count(*) filter (where p.prosrc like '%StallRun%'),
    count(*) filter (where p.prosrc like '%ソクバイ · %')
  into v_old,v_new
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='private' and p.proname in ('field_deferral_push_candidates','field_push_candidates');
  if v_old<>0 or v_new<>2 then
    raise exception 'push titles must use the ソクバイ display name (old %, new %)',v_old,v_new;
  end if;
end $$;

select 'Push titles use the ソクバイ display name' as verification;
