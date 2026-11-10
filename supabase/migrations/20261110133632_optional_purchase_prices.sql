-- Increment from the deployed v0.1.3 purchase schema. Never rerun schema.sql.
-- PostgreSQL 17+ can replace a stored generation expression without dropping
-- its column. Known prices, historical drafts and finalized results stay intact.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
lock table public.purchase_records, public.settlement_versions, public.settlement_lines
  in access exclusive mode;

do $$
declare expected record; actual record;
begin
  if current_setting('server_version_num')::integer < 170000 then
    raise exception 'Optional purchase prices require PostgreSQL 17 or newer.' using errcode='0A000';
  end if;
  -- Refuse unexpected or already-upgraded schemas instead of replacing an
  -- unrelated generation expression, default, or settlement invariant.
  for expected in select * from (values
    ('purchase_records','unit_price_minor',true,'',null::text),
    ('purchase_records','amount_minor',false,'s','((quantity)::bigint * unit_price_minor)'),
    ('settlement_lines','unit_price_minor',true,'','0'),
    ('settlement_lines','amount_minor',false,'s','((quantity)::bigint * unit_price_minor)'),
    ('settlement_versions','total_minor',true,'','0')
  ) as shape(table_name,column_name,required,generation,expression) loop
    select a.atttypid,a.attnotnull,a.attgenerated::text as generation,
      pg_get_expr(d.adbin,d.adrelid) as expression into actual
    from pg_attribute a
    left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
    where a.attrelid=to_regclass('public.'||expected.table_name)
      and a.attname=expected.column_name and a.attnum>0 and not a.attisdropped;
    if not found or actual.atttypid<>'bigint'::regtype
      or actual.attnotnull is distinct from expected.required
      or actual.generation is distinct from expected.generation
      or actual.expression is distinct from expected.expression then
      raise exception 'Unexpected legacy shape for public.%.%; optional-price migration stopped.',
        expected.table_name,expected.column_name using errcode='55000';
    end if;
  end loop;
  if (select pg_get_constraintdef(c.oid) from pg_constraint c
      where c.conrelid='public.settlement_versions'::regclass and c.conname='settlement_versions_check'
        and c.contype='c' and c.convalidated)
    is distinct from $legacy$CHECK ((((status = 'draft'::text) AND (finalized_at IS NULL) AND (finalized_by IS NULL)) OR ((status = 'finalized'::text) AND (finalized_at IS NOT NULL) AND (finalized_by IS NOT NULL) AND (snapshot_hash IS NOT NULL))))$legacy$ then
    raise exception 'Unexpected legacy settlement finalization check; migration stopped.' using errcode='55000';
  end if;
  if not exists (select 1 from pg_proc p
      where p.oid=to_regprocedure('private.guard_settlement_version()')
        and p.prorettype='trigger'::regtype and not p.prosecdef
        and 'search_path=""'=any(p.proconfig)
        -- Identity of the reviewed old body, not a credential/security digest.
        and md5(p.prosrc)='2f1fc3d1474b5b0ad779e17deb58c1d0')
    or not exists (select 1 from pg_trigger t
      where t.tgrelid='public.settlement_versions'::regclass and t.tgname='settlement_version_guard'
        and t.tgfoid=to_regprocedure('private.guard_settlement_version()') and t.tgenabled='O') then
    raise exception 'Unexpected settlement guard function or trigger; migration stopped.' using errcode='55000';
  end if;
end $$;

alter table public.purchase_records
  alter column unit_price_minor drop not null,
  alter column amount_minor set expression as
    (case when quantity=0 then 0 when unit_price_minor is null then null
      else quantity::bigint * unit_price_minor end);
alter table public.settlement_lines
  alter column unit_price_minor drop not null,
  alter column unit_price_minor drop default,
  alter column amount_minor set expression as
    (case when quantity=0 then 0 when unit_price_minor is null then null
      else quantity::bigint * unit_price_minor end);
alter table public.settlement_versions
  alter column total_minor drop not null,
  alter column total_minor drop default,
  drop constraint settlement_versions_check,
  add constraint settlement_versions_check check (
    (status='draft' and finalized_at is null and finalized_by is null) or
    (status='finalized' and finalized_at is not null and finalized_by is not null
      and snapshot_hash is not null and total_minor is not null));

-- CREATE OR REPLACE preserves the existing trigger identity and execution ACL.
-- The guard remains SECURITY INVOKER, and browser roles gain no write access.
create or replace function private.guard_settlement_version() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare calculated_total numeric; line_count bigint;
begin
  if tg_op in ('UPDATE','DELETE') and old.status='finalized' then
    raise exception 'finalized settlement version is immutable' using errcode='23514';
  end if;
  if tg_op='DELETE' then return old; end if;
  if tg_op='INSERT' and new.status='finalized' then
    raise exception 'create a draft before finalizing' using errcode='23514';
  end if;
  if new.status='finalized' then
    -- The same lock used by validate_purchase closes the finalize-vs-record race.
    perform 1 from public.events e where e.team_id=new.team_id and e.id=new.event_id for update;
    if exists (select 1 from public.settlement_lines l where l.team_id=new.team_id
      and l.event_id=new.event_id and l.settlement_version_id=new.id
      and l.quantity>0 and (l.unit_price_minor is null or l.amount_minor is null)) then
      raise exception 'positive purchase amounts must be confirmed before finalization' using errcode='23514';
    end if;
    select coalesce(sum(l.amount_minor),0),count(*) into calculated_total,line_count
      from public.settlement_lines l where l.team_id=new.team_id and l.event_id=new.event_id and l.settlement_version_id=new.id;
    if line_count=0 then raise exception 'cannot finalize an empty settlement' using errcode='23514'; end if;
    if calculated_total>9007199254740991 then raise exception 'settlement total exceeds safe integer range' using errcode='23514'; end if;
    if exists (select 1 from public.settlement_lines l join public.purchase_records p
      on p.team_id=l.team_id and p.event_id=l.event_id and p.supersedes_record_id=l.purchase_record_id
      where l.team_id=new.team_id and l.event_id=new.event_id and l.settlement_version_id=new.id) then
      raise exception 'settlement contains a superseded purchase record' using errcode='23514';
    end if;
    if exists (
      select 1 from public.source_requests r where r.team_id=new.team_id and r.event_id=new.event_id
      and not exists (select 1 from public.purchase_records p where p.team_id=r.team_id and p.event_id=r.event_id
        and p.source_request_id=r.id and not exists (select 1 from public.purchase_records c
          where c.team_id=p.team_id and c.event_id=p.event_id and c.supersedes_record_id=p.id))
    ) then raise exception 'every original request needs an explicit current result before finalization' using errcode='23514'; end if;
    if exists (
      select 1 from public.purchase_records p where p.team_id=new.team_id and p.event_id=new.event_id
      and not exists (select 1 from public.purchase_records c where c.team_id=p.team_id and c.event_id=p.event_id and c.supersedes_record_id=p.id)
      and not exists (select 1 from public.settlement_lines l where l.team_id=p.team_id and l.event_id=p.event_id
        and l.settlement_version_id=new.id and l.purchase_record_id=p.id)
    ) then raise exception 'settlement must include every current purchase result exactly once' using errcode='23514'; end if;
    new.total_minor := calculated_total::bigint;
  end if;
  return new;
end;
$$;
commit;
