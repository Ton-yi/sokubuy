-- Extend private.valid_field_route_style with optional collinear curve fields while
-- preserving full backwards compatibility with legacy 9-key and 11-key route styles.
begin;

create or replace function private.valid_field_route_style(p_style jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  v_key text;
  v_number numeric;
begin
  if jsonb_typeof(p_style) is distinct from 'object' then return false; end if;
  if p_style - array['color','opacity','width','pattern','arrowHead','startCap','startCapSize','startOffset',
    'endOffset','startCapColor','arrowHeadColor','collinearCurveDirection','collinearCurveAmount'] <> '{}'::jsonb
    or not (p_style ?& array['color','pattern','arrowHead','startCap']) then return false; end if;
  foreach v_key in array array['color','startCapColor','arrowHeadColor'] loop
    if p_style ? v_key and (jsonb_typeof(p_style->v_key) <> 'string' or
      (p_style->>v_key) collate "C" !~ '^#[0-9a-f]{6}$') then return false; end if;
  end loop;
  foreach v_key in array array['opacity','width','startCapSize','startOffset','endOffset'] loop
    if jsonb_typeof(p_style->v_key) is distinct from 'number' then return false; end if;
    v_number := (p_style->>v_key)::numeric;
    if v_key='width' then
      if v_number not between 1 and 6 then return false; end if;
      if v_number*2 <> trunc(v_number*2) then return false; end if;
    elsif v_number <> trunc(v_number) or (case v_key
      when 'opacity' then v_number not between 0 and 100
      when 'startCapSize' then v_number not between 4 and 20
      else v_number not between 0 and 30 end) then return false;
    end if;
  end loop;
  if p_style ? 'collinearCurveDirection' and (
    jsonb_typeof(p_style->'collinearCurveDirection') <> 'string'
    or (p_style->>'collinearCurveDirection') collate "C" not in ('auto','up-left','down-right')
  ) then return false; end if;
  if p_style ? 'collinearCurveAmount' then
    if jsonb_typeof(p_style->'collinearCurveAmount') <> 'number' then return false; end if;
    v_number := (p_style->>'collinearCurveAmount')::numeric;
    if v_number <> trunc(v_number) or v_number not between 0 and 100 then return false; end if;
  end if;
  return coalesce(p_style->>'pattern' in ('solid','dashed') and p_style->>'arrowHead' in ('standard','wide','none')
    and p_style->>'startCap' in ('none','circle','square'),false);
end $$;

revoke all on function private.valid_field_route_style(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.valid_field_route_style(jsonb) to authenticated;

commit;
