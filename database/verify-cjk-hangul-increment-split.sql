-- Exercise the published-map and import RPCs on disposable team and event data.
begin;

create function pg_temp.split_cell(prefix text, n bigint, cell_index integer, double_cell boolean default true)
returns jsonb language sql as $$
  select jsonb_build_object('id','cell-'||cell_index,'prefix',prefix,'number',n,
    'split',case when double_cell then 'double' else 'single' end,'geometry',jsonb_build_object(
      'x',(cell_index%10)*0.1,'y',(cell_index/10)*0.1,'width',0.08,'height',0.08))
    || case when double_cell then '{"splitDirection":"vertical"}'::jsonb else '{}'::jsonb end;
$$;

do $$
declare
  rules constant jsonb:='{"format":"hyphenated","numberWidth":2,"splitNumbering":"increment"}';
  cell jsonb:=pg_temp.split_cell('A',1,0);
  units jsonb; sample text; direction text; reversed boolean; bad jsonb;
begin
  foreach sample in array array[' Gate ① ','Ｇａｔｅ －１２',U&'\1680Gate ①\2003',U&'\1100\1161 01','Gate　West','ﾡ'] loop
    if private.normalize_field_booth_text(sample) is distinct from translate(private.demand_location_key(sample),'－‐‑‒–—―−','--------') then
      raise exception 'Legacy field-label grouping changed for "%".',sample;
    end if;
  end loop;
  foreach sample in array array['広','廣','广','沢','澤','泽','竜','龍','龙','芸','藝','艺','邨','神','神','々','〆','ヶ','𠀀','가','나','ㄱ','ㅏ'] loop
    if private.event_map_prefix(sample) is distinct from sample or not private.valid_booth_prefix(sample)
      or private.demand_booth_code(sample||'－０１',rules) is distinct from sample||'-01' then
      raise exception 'Prefix changed or was rejected: %',sample;
    end if;
  end loop;
  if private.event_map_prefix(U&'\FEFF神\1100\1161\11A8\FFA1ｶﾞＡ\3000') is distinct from '神각ㄱガA' then
    raise exception 'Mixed Han, NFD Hangul, halfwidth jamo and Kana did not normalize in independent runs.';
  end if;
  select private.derive_event_map_units(jsonb_agg(pg_temp.split_cell(p,1,i::int,false) order by i),rules) into units
    from unnest(array['広','廣','广','神','神']) with ordinality as samples(p,i);
  if jsonb_array_length(units)<>5 or (select count(distinct u->>'code') from jsonb_array_elements(units) u)<>5 then
    raise exception 'Distinct Han prefixes collided in one map.';
  end if;
  foreach direction in array array['vertical','horizontal','diagonal','anti-diagonal'] loop
    foreach reversed in array array[true,false] loop
      units:=private.derive_event_map_units(jsonb_build_array(cell||jsonb_build_object(
        'splitDirection',direction,'splitReversed',reversed)),rules);
      if jsonb_array_length(units)<>2 or units->0 is null or not (
        units->0 @> '{"id":"cell-0:1","code":"A-01","suffix":"","number":1}' and
        units->1 @> '{"id":"cell-0:2","code":"A-02","suffix":"","number":2}')
        or units#>'{0,hitArea}' is not distinct from units#>'{1,hitArea}' then
        raise exception 'Increment split failed for % reversed %: %',direction,reversed,units;
      end if;
    end loop;
  end loop;
  foreach bad in array array[
    jsonb_build_array(cell||'{"number":9007199254740991}'),
    jsonb_build_array(cell,pg_temp.split_cell('A',2,1,false))
  ] loop
    begin
      perform private.derive_event_map_units(bad,rules);
      raise exception 'Accepted overflowing or colliding cells: %',bad;
    exception when invalid_parameter_value then null; end;
  end loop;
  foreach bad in array array['null'::jsonb,'"other"'::jsonb,'2'::jsonb] loop
    begin
      perform private.validate_map_draft_file(jsonb_build_object('format','stallrun.map-template.v1','name','Empty',
        'cells','[]'::jsonb,'numbering',jsonb_set(rules,'{splitNumbering}',bad)),null);
      raise exception 'Empty draft accepted invalid split mode: %',bad;
    exception when invalid_parameter_value then null; end;
  end loop;
  units:=private.derive_event_map_units(jsonb_build_array(cell),rules-'splitNumbering');
  if units#>>'{0,id}' is distinct from 'cell-0:a' or units#>>'{1,code}' is distinct from 'A-01b' then
    raise exception 'Legacy split default changed: %',units;
  end if;
end $$;

create function pg_temp.split_demand(code text, day_number integer, external_id text) returns jsonb
language sql as $$
  select jsonb_build_object('format','stallrun.demand-import.v2','currency','JPY','sourceSystem','stage-8g',
    'customers','[{"customerRef":"buyer","displayName":"Buyer"}]'::jsonb,
    'booths',jsonb_build_array(jsonb_build_object('boothRef','b','venueName','Tokyo','hallName','East','day',day_number,'boothCode',code)),
    'requests',jsonb_build_array(jsonb_build_object('boothRef','b','customerRef','buyer','itemName','Book','quantityRequested',1,
      'unitLabel','件','maxUnitPriceMinor',null,'externalRequestId',external_id)));
$$;

create function pg_temp.change_imported_task(p_team uuid,p_event uuid,task jsonb,command jsonb)
returns void language sql as $$
  select public.field_task_location_command(p_team,p_event,gen_random_uuid(),command||jsonb_build_object(
    'items',jsonb_build_array(jsonb_build_object('taskId',task->>'taskId','version',task->>'taskVersion'))));
$$;

create function pg_temp.verify_joined_import_details(p_team uuid,p_event uuid,p_day date,p_hall uuid,p_template uuid)
returns void language plpgsql as $$
declare
  joined_images constant jsonb:='[{"url":"https://example.test/joined.png","alt":"Pair catalog"}]';
  single_images constant jsonb:='[{"url":"https://example.test/single.png","alt":"Half catalog"}]';
  joined_url constant text:='https://example.test/pair';
  single_url constant text:='https://example.test/half';
  pair_note constant jsonb:='[{"boothRef":"b","customerRef":"buyer","note":"Joined order","images":[{"url":"https://example.test/joined-order.png","alt":"Order note"}]}]';
  half_note constant jsonb:='[{"boothRef":"b","customerRef":"buyer","note":"Half order","images":[{"url":"https://example.test/half-order.png","alt":"Order note"}]}]';
  document jsonb; preview jsonb; booth jsonb; task jsonb; changed jsonb;
begin
  perform public.set_event_days(p_team,p_event,array[p_day,p_day+1],0);
  perform public.apply_activity_map_for_day(p_team,p_event,p_hall,p_template,1,0,gen_random_uuid(),p_day);
  perform public.apply_activity_map_for_day(p_team,p_event,p_hall,p_template,1,0,gen_random_uuid(),p_day+1);
  document:=pg_temp.split_demand('A01+02',1,'pair-catalog')||jsonb_build_object('boothCustomerNotes',pair_note);
  document:=jsonb_set(document,'{booths,0}',document#>'{booths,0}' ||
    jsonb_build_object('boothImage',joined_images,'boothURL',joined_url));
  -- A legacy request image can name the same URL. Keep one copy with the booth-specific alt.
  document:=jsonb_set(document,'{requests,0,requestImage}',jsonb_set(joined_images,'{0,alt}','"Request attachment"'));
  preview:=public.preview_demand_import(p_team,p_event,document);
  perform public.commit_demand_import(p_team,p_event,(preview->>'batchId')::uuid);
  if public.preview_demand_import(p_team,p_event,document)#>>'{rows,0,status}' is distinct from 'duplicate' then
    raise exception 'Replaying the joined catalog was not a duplicate.';
  end if;
  foreach changed in array array[
    jsonb_set(document,'{boothCustomerNotes,0,note}',half_note#>'{0,note}'),
    jsonb_set(document,'{boothCustomerNotes,0,images}',half_note#>'{0,images}'),
    jsonb_set(document,'{booths,0,boothImage}',single_images),
    jsonb_set(document,'{booths,0,boothURL}',to_jsonb(single_url))
  ] loop
    preview:=public.preview_demand_import(p_team,p_event,changed);
    if preview#>>'{rows,0,status}' is distinct from 'conflict' or preview->'canCommit' is distinct from 'false'::jsonb then
      raise exception 'Changed joined metadata escaped conflict detection: %',preview;
    end if;
  end loop;
  select b into strict booth from jsonb_array_elements(public.task_entry_catalog(p_team,p_event)->'halls') h,
    jsonb_array_elements(h->'booths') b where h->>'day'=p_day::text and b->>'code'='A-01';
  if booth#>'{joinedBooth,catalogImages}' is distinct from joined_images or booth#>>'{joinedBooth,boothURL}' is distinct from joined_url
    or booth->'catalogImages' is distinct from '[]'::jsonb or booth->>'boothURL' is not null then
    raise exception 'The joined booth and its standalone anchor shared catalog details: %',booth;
  end if;
  select value into strict task from public.list_demand_tasks(p_team,p_event) value;
  if task->>'boothCode' is distinct from 'A-01·02' or task->'catalogImages' is distinct from joined_images
    or task->'boothImage' is distinct from joined_images or task->>'boothURL' is distinct from joined_url
    or task->>'boothCustomerNote' is distinct from pair_note#>>'{0,note}'
    or task#>'{importedOrderNote,images}' is distinct from pair_note#>'{0,images}'
    or task->'orderNoteImages' is distinct from '[]'::jsonb then
    raise exception 'Joined details or the order-note wrapper were lost on the task: %',task;
  end if;
  perform pg_temp.change_imported_task(p_team,p_event,task,'{"type":"remove"}');
  document:=pg_temp.split_demand('A-01',1,'half-catalog');
  document:=jsonb_set(document,'{booths,0}',document#>'{booths,0}' ||
    jsonb_build_object('boothImage',single_images,'boothURL',single_url));
  preview:=public.preview_demand_import(p_team,p_event,document);
  perform public.commit_demand_import(p_team,p_event,(preview->>'batchId')::uuid);
  select value into strict task from public.list_demand_tasks(p_team,p_event) value;
  if task->>'boothCode' is distinct from 'A-01' or task->'catalogImages' is distinct from single_images
    or task->'boothImage' is distinct from single_images or task->>'boothURL' is distinct from single_url
    or task->>'boothCustomerNote' is not null or task ? 'importedOrderNote' then
    raise exception 'A standalone task inherited the joined catalog: %',task;
  end if;
  document:=jsonb_set(document,'{requests,0,externalRequestId}','"half-with-order"')||jsonb_build_object('boothCustomerNotes',half_note);
  preview:=public.preview_demand_import(p_team,p_event,document);
  if preview#>>'{rows,0,status}' is distinct from 'ready' then raise exception 'Joined note blocked the standalone order: %',preview; end if;
  perform public.commit_demand_import(p_team,p_event,(preview->>'batchId')::uuid);
  select value into strict task from public.list_demand_tasks(p_team,p_event) value where value->>'taskId'<>task->>'taskId';
  if task->>'boothCustomerNote' is distinct from half_note#>>'{0,note}' or task#>'{importedOrderNote,images}' is distinct from half_note#>'{0,images}'
    or public.preview_demand_import(p_team,p_event,document)#>>'{rows,0,status}' is distinct from 'duplicate' then
    raise exception 'Standalone order lost its own text or images: %',task;
  end if;

  -- On a fresh map only the standalone anchor has a URL. The pair keeps its source note after relocation.
  document:=jsonb_set(pg_temp.split_demand('A-01',2,'source-anchor'),'{booths,0,boothURL}',to_jsonb(single_url));
  preview:=public.preview_demand_import(p_team,p_event,document);
  perform public.commit_demand_import(p_team,p_event,(preview->>'batchId')::uuid);
  select value into strict task from public.list_demand_tasks(p_team,p_event) value where value->>'eventDay'=(p_day+1)::text;
  perform pg_temp.change_imported_task(p_team,p_event,task,'{"type":"remove"}');
  document:=pg_temp.split_demand('A01+02',2,'source-pair')||jsonb_build_object('boothCustomerNotes',pair_note);
  preview:=public.preview_demand_import(p_team,p_event,document);
  perform public.commit_demand_import(p_team,p_event,(preview->>'batchId')::uuid);
  select value into strict task from public.list_demand_tasks(p_team,p_event) value where value->>'eventDay'=(p_day+1)::text;
  perform pg_temp.change_imported_task(p_team,p_event,task,'{"type":"relocate","boothCode":"B-01"}');
  select value into strict task from public.list_demand_tasks(p_team,p_event) value where value->>'eventDay'=(p_day+1)::text;
  if task->>'boothCode' is distinct from 'B-01' or task->>'boothURL' is not null or task->'boothImage' is distinct from '[]'::jsonb
    or task->>'boothCustomerNote' is distinct from pair_note#>>'{0,note}' or task#>'{importedOrderNote,images}' is distinct from pair_note#>'{0,images}' then
    raise exception 'Relocated import mixed its original and current booth identities: %',task;
  end if;
end;
$$;

create function pg_temp.verify_han_settlement(p_team uuid,p_event uuid,p_day date,p_hall uuid,p_template uuid)
returns void language plpgsql as $$
declare
  reply jsonb; task jsonb; line jsonb;
begin
  perform public.set_event_days(p_team,p_event,array[p_day,p_day+1],0);
  perform public.apply_activity_map_for_day(p_team,p_event,p_hall,p_template,1,0,gen_random_uuid(),p_day);
  perform public.apply_activity_map_for_day(p_team,p_event,p_hall,p_template,1,0,gen_random_uuid(),p_day+1);
  reply:=public.preview_demand_import(p_team,p_event,pg_temp.split_demand('神-01',1,'han-ledger'));
  perform public.commit_demand_import(p_team,p_event,(reply->>'batchId')::uuid);
  select value into strict task from public.list_demand_tasks(p_team,p_event) value;
  reply:=public.field_command(p_team,p_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',task->>'taskId',
    'version',task->>'taskVersion','quantity',1,'unitPriceMinor',100,'resultStatus','purchased','note',''));
  reply:=public.field_reconciliation_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','confirm','taskId',task->>'taskId','purchaseId',reply->>'purchaseId','reviewRevision',null));
  reply:=public.field_formal_settlement_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','freeze','day',p_day,'expectedRevision',reply->>'revision'));
  line:=public.field_formal_settlement_report(p_team,p_event,p_day)#>'{version,lines,0}';
  if line->>'boothCode' is distinct from '神-01' then raise exception 'Unexpected source ledger: %',line; end if;

  reply:=public.field_formal_settlement_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','propose','day',p_day,'taskId',task->>'taskId','baseVersionId',reply->>'versionId','quantity',1,
    'unitPriceMinor',100,'cancelled',false,'reason','Correct booth','boothCode','神－０１'));
  reply:=public.field_formal_settlement_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','approve','proposalId',reply->>'proposalId'));
  line:=public.field_formal_settlement_report(p_team,p_event,p_day)#>'{version,lines,0}';
  if line->>'boothCode' is distinct from '神-01' then raise exception 'Corrected ledger folded the Han character: %',line; end if;

  reply:=public.field_formal_settlement_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','propose_transfer','day',p_day,'taskId',task->>'taskId','baseVersionId',reply->>'versionId',
    'targetDay',p_day+1,'boothCode','神－０１','reason','Correct activity day'));
  perform public.field_formal_settlement_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','approve','proposalId',reply->>'proposalId'));
  line:=public.field_reconciliation_report(p_team,p_event,p_day+1)#>'{lines,0}';
  if line->>'boothCode' is distinct from '神-01' or line->>'boothId' is null then
    raise exception 'Transferred purchase reached the wrong mapped booth: %',line;
  end if;
end;
$$;

create function pg_temp.verify_increment_field(p_team uuid,p_event uuid,p_day date,p_hall uuid,p_map uuid,p_template uuid)
returns void language plpgsql as $$
declare
  v_a public.event_booths%rowtype;
  v_b public.event_booths%rowtype;
  v_c public.event_booths%rowtype;
  v_main_join uuid;
  v_task uuid:=gen_random_uuid();
  v_version integer:=1;
  v_location private.field_task_locations%rowtype;
  v_item jsonb;
  v_case record;
  v_catalog jsonb;
  v_chat jsonb;
  v_plan jsonb;
  v_map_version uuid;
begin
  select * into strict v_a from public.event_booths where event_map_id=p_map and normalized_booth_code='A-01';
  select * into strict v_b from public.event_booths where event_map_id=p_map and normalized_booth_code='A-02';
  select * into strict v_c from public.event_booths where event_map_id=p_map and normalized_booth_code='A-03';
  v_main_join:=private.ensure_task_joined_booth(v_a,v_b.id);
  begin
    perform private.ensure_task_joined_booth(v_b,v_a.id);
    raise exception 'Reversed increment IDs were accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform private.ensure_task_joined_booth(v_b,v_c.id);
    raise exception 'Two cells with adjacent numbers were joined.';
  exception when invalid_parameter_value then null; end;

  perform public.task_entry_add(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_a.id,'joinedBoothId',v_b.id,'customerName','Joined field buyer','priority','normal',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'name','Joined field item','quantity',1,
      'referenceUnitPriceMinor',null,'maxUnitPriceMinor',null,'images','[]'::jsonb))));

  -- Unmapped locations group by their stored label. Only an actual map match gets a canonical code.
  for v_case in select * from (values
    ('　Gate West  ','Gate West',null::uuid),('Gate ①','Gate ①',null),('廣 01','廣 01',null),
    (U&'神　\1100\1161　Ｗ－０１','神　가　W-01',null),('Z -９','Z -9',null),(' A -３ ','A-03',v_c.id)
  ) q(input,expected,booth_id) loop
    perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
      'type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version',v_version::text)),
      'boothCode',v_case.input));
    v_version:=v_version+1;
    select * into strict v_location from private.field_task_locations where task_id=v_task;
    if (select field_location_code from public.booth_tasks where id=v_task) is distinct from v_case.expected
      or v_location.booth_code is distinct from v_case.expected or v_location.mapped_booth_id is distinct from v_case.booth_id
      or v_location.booth_group_id is distinct from coalesce(v_case.booth_id,
        md5(concat_ws('/',p_team,p_event,p_day,p_hall,v_case.expected))::uuid) then
      raise exception 'Relocation to "%" stored or grouped the wrong label: %',v_case.input,v_location;
    end if;
  end loop;

  -- A day change keeps an unmapped range label even though it contains a dash and two numbers.
  perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version',v_version::text)),
    'boothCode','A12-34'));
  v_version:=v_version+1;
  perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','relocate','targetDay',p_day+1,'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version',v_version::text))));
  v_version:=v_version+1;
  select * into strict v_location from private.field_task_locations where task_id=v_task;
  if v_location.booth_code is distinct from 'A12-34' or v_location.mapped_booth_id is not null
    or v_location.event_day is distinct from p_day+1 then raise exception 'Day move changed the free-form range: %',v_location; end if;

  -- This destination has neither Han booth. Retain both spellings as distinct historical field groups.
  for v_case in select * from (values ('神-01','神-01'),('神-01','神-01'),(U&'\1100\1161 01','가 01')) codes(input,expected) loop
    perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
      'type','relocate','targetDay',p_day+2,'boothCode',v_case.input,
      'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version',v_version::text))));
    v_version:=v_version+1;
    select * into strict v_location from private.field_task_locations where task_id=v_task;
    if v_location.booth_code is distinct from v_case.expected or v_location.mapped_booth_id is not null
      or v_location.booth_group_id is distinct from md5(concat_ws('/',p_team,p_event,p_day+2,p_hall,v_case.expected))::uuid then
      raise exception 'Unmapped Unicode group changed: %',v_location;
    end if;
  end loop;
  begin
    perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
      'type','relocate','boothCode',repeat('Z',81),
      'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version',v_version::text))));
    raise exception 'An overlong free-form label was accepted.';
  exception when invalid_parameter_value then null; end;

  -- Both edit paths must validate the actual mapped halves and return their canonical code.
  for v_case in select * from (values
    ('relocate','A01+A02',p_day,'A-01·02'),('edit','A01+02',p_day,'A-01·02'),
    ('relocate','A01.A02',p_day,'A-01·02'),('edit','A01A02',p_day,'A-01·02'),
    ('relocate','A0102',p_day,'A-01·02'),('relocate','東01+02',p_day,'東-01·02'),
    ('edit','가01·02',p_day,'가-01·02'),('relocate','A0102',p_day+1,'A-0102'),
    ('relocate','T02ab',p_day+2,'T-02ab'),('relocate','가01·02',p_day+3,'가01·02'),
    ('relocate','A02＋Ａ０１',p_day,'A-01·02')
  ) q(command_type,input,day,expected) loop
    v_item:=jsonb_build_array(jsonb_build_object('taskId',v_task,'version',v_version::text));
    perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
      'type',v_case.command_type,'targetDay',v_case.day,'boothCode',v_case.input,'items',v_item));
    v_version:=v_version+1;
    select * into strict v_location from private.field_task_locations where task_id=v_task;
    if v_location.booth_code is distinct from v_case.expected or v_location.event_day is distinct from v_case.day
      or v_location.mapped_booth_id is null then raise exception 'Move % to % produced %.',v_case.input,v_case.day,v_location; end if;
    if v_case.day=p_day+1 then
      if v_location.joined_booth_id is not null then raise exception 'A0102 lost its single-booth precedence.'; end if;
      continue;
    end if;
    if v_location.joined_booth_id is null or cardinality(v_location.joined_booth_ids) is distinct from 2 then
      raise exception 'Missing physical halves for %.',v_case.input;
    end if;
    select public.task_entry_catalog(p_team,p_event) into v_catalog;
    if (select count(*) from jsonb_array_elements(v_catalog->'halls') h,jsonb_array_elements(h->'booths') b
      where h->>'mapId'=v_location.map_id::text and b->>'id' in (v_location.joined_booth_ids[1]::text,v_location.joined_booth_ids[2]::text)
        and b#>>'{joinedBooth,id}'=v_location.joined_booth_id::text and b#>>'{joinedBooth,code}'=v_case.expected
        and b#>>'{joinedBooth,hasTasks}'='true')<>2 then raise exception 'Catalog lost a half of %.',v_case.expected; end if;
    v_chat:=public.list_field_chat_booths(p_team,p_event,null);
    if not (v_chat->'booths' @> jsonb_build_array(jsonb_build_object('mapId',v_location.map_id,'code',v_case.expected,
      'boothId',v_location.joined_booth_id,'aliases',to_jsonb(v_location.joined_booth_codes)))) then
      raise exception 'Field chat omitted %.',v_case.expected;
    end if;
    if (select count(*) from unnest(v_location.joined_booth_ids||v_location.joined_booth_id) id
      cross join lateral private.field_location_booth(p_team,p_event,v_location.map_id,id) mark
      where mark.booth_id=v_location.joined_booth_id and mark.booth_number=v_case.expected
        and mark.anchor_booth_id=v_location.mapped_booth_id)<>3 then
      raise exception 'Location marks did not unify both halves of %.',v_case.expected;
    end if;
  end loop;

  v_item:=jsonb_build_array(jsonb_build_object('taskId',v_task,'version',v_version::text));
  begin
    perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
      'type','edit','items',v_item,'targetBoothId',v_a.id,'targetJoinedBoothId',v_b.id,'boothCode','東01+02'));
    raise exception 'An edit paired explicit IDs with a different joined code.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
      'type','relocate','items',v_item,'boothCode','A02+A03'));
    raise exception 'Cross-cell relocation succeeded.';
  exception when invalid_parameter_value then null; end;
  perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','edit','items',v_item,'targetBoothId',v_a.id,'targetJoinedBoothId',v_b.id,'boothCode','A02/A01'));
  if not exists(select 1 from private.field_task_locations where task_id=v_task and booth_code='A-01·02'
    and joined_booth_id=v_main_join) then raise exception 'Explicit edit did not preserve the joined identity.'; end if;

  for v_case in select * from (values
    (jsonb_build_object('boothCode',repeat('X',75)||'1+2'),p_day,repeat('X',75)||'-01·02'),
    (jsonb_build_object('boothCode',repeat('X',75)||'-01·02'),p_day,repeat('X',75)||'-01·02'),
    (jsonb_build_object('targetDay',p_day+1),p_day+1,repeat('X',75)||'-0001·0002'),
    (jsonb_build_object('targetDay',p_day),p_day,repeat('X',75)||'-01·02')
  ) moves(command,day,expected) loop
    perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),v_case.command||jsonb_build_object(
      'type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version',
        (select version::text from public.booth_tasks where id=v_task)))));
    select * into strict v_location from private.field_task_locations where task_id=v_task;
    if v_location.booth_code is distinct from v_case.expected or v_location.event_day is distinct from v_case.day
      or v_location.joined_booth_id is null or not exists (select 1 from public.booth_tasks where id=v_task
        and length(field_location_code) between 1 and 80) then raise exception 'Long joined location was truncated: %',v_location; end if;
  end loop;
  begin
    perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
      'type','relocate','targetDay',p_day+2,'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version',
        (select version::text from public.booth_tasks where id=v_task)))));
    raise exception 'Moved a joined task to a day missing the pair.';
  exception when invalid_parameter_value then null; end;
  perform public.field_task_location_command(p_team,p_event,gen_random_uuid(),jsonb_build_object(
    'type','relocate','boothCode','A01+02','items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version',
      (select version::text from public.booth_tasks where id=v_task)))));

  select template_version_id into strict v_map_version from public.event_maps where id=p_map;
  perform public.add_event_map_template(p_team,p_event,p_template,2);
  v_plan:=public.preview_event_map_replacement(p_team,p_event,p_map,p_template,2);
  if v_plan->'blocked' is distinct from '[]'::jsonb then raise exception 'Increment replacement blocked: %',v_plan; end if;
  perform public.replace_event_map(p_team,p_event,p_map,v_map_version,p_template,2,gen_random_uuid());
  select * into strict v_location from private.field_task_locations where task_id=v_task;
  if v_location.booth_code is distinct from 'A-001·002' or v_location.joined_booth_id is distinct from v_main_join
    or v_location.joined_booth_ids is distinct from array[v_a.id,v_b.id]
    or v_location.joined_booth_codes is distinct from array['A-001','A-002']
    or not exists(select 1 from public.event_booths a join public.event_booths b on a.cell_key=b.cell_key
      where a.id=v_a.id and b.id=v_b.id and a.cell_key<>v_a.cell_key) then
    raise exception 'Replacing an increment map lost the renamed cell, task or physical halves: %',v_location;
  end if;
end;
$$;

do $$
declare
  owner_id uuid:=gen_random_uuid(); team uuid:=gen_random_uuid(); event_id uuid:=gen_random_uuid();
  venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template uuid:=gen_random_uuid(); catalog_event uuid:=gen_random_uuid(); ledger_event uuid:=gen_random_uuid();
  day1 date:='2099-11-26';
  location jsonb:=jsonb_build_object('venueId',venue,'venueName','Tokyo','hallId',hall,'hallName','East');
  rules jsonb:='{"format":"hyphenated","numberWidth":2,"splitNumbering":"increment"}';
  cells jsonb:=jsonb_build_array(pg_temp.split_cell('A',1,0),pg_temp.split_cell('東',1,1),
    pg_temp.split_cell('가',1,2),pg_temp.split_cell('A',3,3,false),pg_temp.split_cell('A',4,4),
    pg_temp.split_cell('S',1,5,false),pg_temp.split_cell('あ',1,6),pg_temp.split_cell('カ',1,7),pg_temp.split_cell('神',1,8),
    pg_temp.split_cell(repeat('X',75),1,10),pg_temp.split_cell('A',10002,11,false),
    pg_temp.split_cell('神',1,12,false),pg_temp.split_cell('B',1,13,false),pg_temp.split_cell('A',99,14));
  template_file jsonb:=jsonb_build_object('format','stallrun.map-template.v1','name','Stage 8G map','numbering',rules,'cells',cells);
  map_id uuid; a uuid; b uuid; preview jsonb; plan jsonb; document jsonb; sample record; id text; label text;
  target jsonb; pair_override jsonb; first_code text; second_code text; swap boolean; before_count integer;
  single_id uuid; single_map uuid; single_version uuid;
  ready_batch uuid; mixed jsonb;
begin
  insert into auth.users(id) values(owner_id);
  insert into public.teams(id,name,created_by) values(team,'8G test',owner_id);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values(team,owner_id,'owner','member','Owner');
  insert into public.events(id,team_id,name) values(event_id,team,'Stage 8G');
  insert into public.events(id,team_id,name) values(catalog_event,team,'Joined booth catalogs'),(ledger_event,team,'Han settlement');
  insert into public.venues(id,team_id,name) values(venue,team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(hall,team,venue,'East');
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  foreach label in array array['廣','가','ﾡ',repeat('𠀀',16),repeat('A',20),repeat('あカ',20),repeat('Aあ',20),repeat('㌔',21)] loop
    insert into public.map_draw_presets(user_id,id,name,preset) values(owner_id,gen_random_uuid(),label,
      jsonb_build_object('prefix',label,'shape','horizontal','width',0.1,'height',0.2));
  end loop;
  foreach label in array array[repeat('𠀀',17),repeat('가',17),repeat('A',16)||'東',repeat('あ',41)] loop
    begin
      insert into public.map_draw_presets(user_id,id,name,preset) values(owner_id,gen_random_uuid(),'Invalid prefix',
        jsonb_build_object('prefix',label,'shape','horizontal','width',0.1,'height',0.2));
      raise exception 'Drawing preset accepted overlong prefix: %',label;
    exception when check_violation then null; end;
  end loop;
  perform public.set_event_days(team,event_id,array[day1,day1+1,day1+2,day1+3],0);
  perform public.save_map_draft(team,null,template,0,template_file,location,null,gen_random_uuid());
  perform pg_temp.verify_joined_import_details(team,catalog_event,day1,hall,template);
  perform pg_temp.verify_han_settlement(team,ledger_event,day1,hall,template);
  perform public.save_map_draft(team,null,template,1,jsonb_set(jsonb_set(template_file,'{numbering,numberWidth}','3'),
    '{cells,0,id}','"renamed-cell"'),location,null,gen_random_uuid());
  perform public.save_map_draft(team,null,template,2,jsonb_set(jsonb_set(template_file,'{numbering,numberWidth}','4'),
    '{cells}',cells||pg_temp.split_cell('A',102,9,false)),location,null,gen_random_uuid());
  perform public.save_map_draft(team,null,template,3,template_file||jsonb_build_object('numbering',rules-'splitNumbering',
    'cells',jsonb_build_array(pg_temp.split_cell('A',1,0),pg_temp.split_cell('T',2,1))),location,null,gen_random_uuid());
  perform public.save_map_draft(team,null,template,4,jsonb_set(template_file,'{numbering,format}','"compact"'),location,null,gen_random_uuid());
  map_id:=(public.apply_activity_map_for_day(team,event_id,hall,template,1,0,gen_random_uuid(),day1)->>'published_map_id')::uuid;
  perform public.apply_activity_map_for_day(team,event_id,hall,template,3,0,gen_random_uuid(),day1+1);
  perform public.apply_activity_map_for_day(team,event_id,hall,template,4,0,gen_random_uuid(),day1+2);
  perform public.apply_activity_map_for_day(team,event_id,hall,template,5,0,gen_random_uuid(),day1+3);
  select eb.id into strict a from public.event_booths eb where eb.event_map_id=map_id and eb.cell_key='cell-0'
    and eb.unit_suffix='' and eb.normalized_booth_code='A-01';
  select eb.id into strict b from public.event_booths eb where eb.event_map_id=map_id and eb.cell_key='cell-0'
    and eb.unit_suffix='' and eb.normalized_booth_code='A-02';
  preview:=public.preview_demand_import(team,event_id,pg_temp.split_demand('A-00010002',1,'overpadded'));
  if preview->'canCommit' is distinct from 'false'::jsonb or preview#>>'{rows,0,status}' is distinct from 'unmatched'
    or preview#>>'{rows,0,eventBoothId}' is not null then raise exception 'Overpadding matched A-10002 or a pair: %',preview; end if;
  -- Save a valid half-booth batch before the next import claims both halves.
  document:=pg_temp.split_demand('A-02',1,'second-half');
  preview:=public.preview_demand_import(team,event_id,document);
  if preview->'canCommit' is distinct from 'true'::jsonb or preview#>>'{rows,0,status}' is distinct from 'ready' then
    raise exception 'Unoccupied half should be ready: %',preview;
  end if;
  ready_batch:=(preview->>'batchId')::uuid;
  for sample in select * from (values
    ('A01+A02',1,'A-01·02'),('A01+02',1,'A-01·02'),('A01.A02',1,'A-01·02'),('A01A02',1,'A-01·02'),
    ('A0102',1,'A-01·02'),('A-02/A-01',1,'A-01·02'),('A02/A01',1,'A-01·02'),
    ('A99100',1,'A-99·100'),('A10099',1,'A-99·100'),('東01+02',1,'東-01·02'),('あ01・02',1,'あ-01·02'),
    ('カ01カ02',1,'カ-01·02'),('神０１＋０２',1,'神-01·02'),('A01ab',3,'A-01ab'),('T02ab',3,'T-02ab'),
    ('가01.가02',4,'가01·02')) as formats(code,d,canonical) loop
    id:=sample.d||'/'||sample.code;
    document:=pg_temp.split_demand(sample.code,sample.d,id);
    preview:=public.preview_demand_import(team,event_id,document);
    if preview#>>'{rows,0,status}' is distinct from 'ready' or preview#>>'{rows,0,boothCode}' is distinct from sample.code
      or preview#>>'{rows,0,candidates,0,boothCode}' is distinct from sample.canonical
      or preview#>>'{rows,0,joinedBoothBId}' is null
      or public.commit_demand_import(team,event_id,(preview->>'batchId')::uuid)->>'added' is distinct from '1' then
      raise exception 'Joined import failed for %: %',sample.code,preview;
    end if;
    if public.preview_demand_import(team,event_id,document)#>>'{rows,0,status}' is distinct from 'duplicate' then
      raise exception 'Identical joined import was not a duplicate: %',sample.code;
    end if;
  end loop;
  foreach label in array array['A-01','A-02'] loop
    preview:=public.preview_demand_import(team,event_id,pg_temp.split_demand(label,1,'second-half'));
    if preview->'canCommit' is distinct from 'false'::jsonb or preview#>>'{rows,0,status}' is distinct from 'conflict' then
      raise exception 'An occupied joined half appeared available for independent import: %',preview;
    end if;
  end loop;
  begin
    perform public.commit_demand_import(team,event_id,ready_batch);
    raise exception 'Stale independent import committed after a joined import occupied both halves.';
  exception when exclusion_violation then null; end;
  preview:=public.preview_demand_import(team,event_id,pg_temp.split_demand('A0102',2,'precedence'));
  if preview#>>'{rows,0,status}' is distinct from 'ready' or (preview#>'{rows,0}') ? 'joinedBoothBId'
    or preview#>>'{rows,0,candidates,0,boothCode}' is distinct from 'A-0102' then
    raise exception 'A single A-0102 must take precedence: %',preview;
  end if;
  single_id:=(preview#>>'{rows,0,eventBoothId}')::uuid;
  perform public.commit_demand_import(team,event_id,(preview->>'batchId')::uuid);
  if public.preview_demand_import(team,event_id,pg_temp.split_demand('A02+A03',1,'cross-cell'))#>>'{rows,0,status}'
    is distinct from 'unmatched' then raise exception 'Joined different physical tables.'; end if;

  document:=pg_temp.split_demand('A01+02',1,'override');
  pair_override:=jsonb_build_object('b',jsonb_build_object('eventBoothId',a,'joinedBoothBId',b));
  preview:=public.preview_demand_import(team,event_id,document,pair_override);
  if preview#>>'{rows,0,joinedBoothBId}' is distinct from b::text then raise exception 'A UI selection lost its second half.'; end if;
  begin
    perform public.preview_demand_import(team,event_id,document,jsonb_set(pair_override,'{b,joinedBoothBId}',to_jsonb(gen_random_uuid())));
    raise exception 'Accepted a stale joined candidate.';
  exception when invalid_parameter_value then null; end;

  foreach label in array array['A01','A02','A02.A01'] loop
    -- Compact maps intentionally accept the exact standalone spelling A01 / A02.
    foreach swap in array array[false,true] loop
      first_code:=case when swap then label else 'A01+A02' end;
      second_code:=case when swap then 'A01+A02' else label end;
      document:=pg_temp.split_demand(first_code,4,'overlap');
      document:=jsonb_set(document,'{booths}',document->'booths'||((document#>'{booths,0}')
        || jsonb_build_object('boothRef','b2','boothCode',second_code)));
      begin
        perform public.preview_demand_import(team,event_id,document);
        raise exception 'Accepted overlapping booth references % and %.',first_code,second_code;
      exception when invalid_parameter_value then null; end;
    end loop;
  end loop;
  reset role;
  -- Canonical display can exceed the import field's 80-character limit.
  label:=repeat('X',75);
  document:=pg_temp.split_demand(label||'1+2',1,'long-input');
  preview:=public.preview_demand_import(team,event_id,document);
  if preview->'canCommit' is distinct from 'true'::jsonb or preview#>>'{rows,0,status}' is distinct from 'ready'
    or preview#>>'{rows,0,boothCode}' is distinct from label||'1+2'
    or preview#>>'{rows,0,candidates,0,boothCode}' is distinct from label||'-01·02' then
    raise exception 'Long joined input should preview with its full display label: %',preview;
  end if;
  plan:=public.commit_demand_import(team,event_id,(preview->>'batchId')::uuid);
  if plan->>'added' is distinct from '1' or not exists (
      select 1 from public.source_requests r join private.field_task_locations l on l.source_request_id=r.id
      where r.team_id=team and r.external_request_id='long-input' and r.requested_booth_code=label||'1+2'
        and l.booth_code=label||'-01·02') then
    raise exception 'Lost the bounded input spelling or canonical field label: %',preview;
  end if;

  target:=private.demand_resolve_booth(team,event_id,'Tokyo','East','A01+A02',null);
  if target->>'status' is distinct from 'ambiguous' or not (target->'candidates' @>
    jsonb_build_array(jsonb_build_object('eventBoothId',a,'joinedBoothBId',b,'boothCode','A-01·02')))
    or (target#>'{candidates,0}') ? 'eventDay' then raise exception 'Legacy resolver shape changed: %',target; end if;

  -- Anchor-only stale checks would commit this preview with the wrong second half.
  document:=pg_temp.split_demand('A01+02',1,'stale');
  preview:=public.preview_demand_import(team,event_id,document);
  update public.import_batches set validation_report=jsonb_set(validation_report,'{rows,0,joinedBoothBId}',to_jsonb(gen_random_uuid()))
    where public.import_batches.id=(preview->>'batchId')::uuid;
  begin
    perform public.commit_demand_import(team,event_id,(preview->>'batchId')::uuid);
    raise exception 'Accepted a changed second half at commit.';
  exception when serialization_failure then null; end;

  -- Preview the joined batch before a competing import claims its second half.
  document:=pg_temp.split_demand('A03',4,'must-rollback');
  mixed:=jsonb_set(jsonb_set(document,'{booths}',document->'booths'||((document#>'{booths,0}')||'{"boothRef":"blocked","boothCode":"A01+A02"}')),
    '{requests}',document->'requests'||((document#>'{requests,0}')||'{"boothRef":"blocked","externalRequestId":"occupied"}'));
  preview:=public.preview_demand_import(team,event_id,mixed);
  if preview->'canCommit' is distinct from 'true'::jsonb or preview#>>'{rows,1,status}' is distinct from 'ready' then
    raise exception 'Joined pair should initially be available: %',preview;
  end if;
  ready_batch:=(preview->>'batchId')::uuid;
  document:=pg_temp.split_demand('A02',4,'independent');
  plan:=private.demand_import_plan(team,event_id,document,'{}')#>'{rows,0}';
  if plan ? 'joinedBoothBId' or plan->>'payloadHash' is distinct from encode(sha256(convert_to(
    jsonb_build_object('customerRef','buyer','customerName','Buyer','eventBoothId',plan->'eventBoothId','itemName','Book',
      'unitLabel','件','quantityRequested',1,'maxUnitPriceMinor',null,'priority','normal','note','','requestImage','[]'::jsonb)::text,'UTF8')),'hex') then
    raise exception 'Existing single-booth hash format changed.';
  end if;
  preview:=public.preview_demand_import(team,event_id,document);
  perform public.commit_demand_import(team,event_id,(preview->>'batchId')::uuid);
  preview:=public.preview_demand_import(team,event_id,mixed);
  if preview->'canCommit' is distinct from 'false'::jsonb or preview#>>'{rows,1,status}' is distinct from 'conflict' then
    raise exception 'A01+A02 did not report the active independent A02 task: %',preview;
  end if;
  select count(*) into before_count from public.source_requests;
  begin
    perform public.commit_demand_import(team,event_id,ready_batch);
    raise exception 'An independent task on the second half allowed a joined import.';
  exception when exclusion_violation then null; end;
  if (select count(*) from public.source_requests)<>before_count
    or exists(select 1 from private.task_joined_booths j join public.event_booths eb on eb.id=j.booth_a_id
      where j.team_id=team and eb.normalized_booth_code='A01') then
    raise exception 'A rejected batch left a partial import or a joined mapping.';
  end if;
  document:=pg_temp.split_demand('A0102',1,'replay-second');
  preview:=public.preview_demand_import(team,event_id,document);
  perform public.commit_demand_import(team,event_id,(preview->>'batchId')::uuid);
  perform pg_temp.verify_increment_field(team,event_id,day1,hall,map_id,template);

  -- '1/A0102' was imported on the width-two map. Its stored pair is still current at width three.
  document:=pg_temp.split_demand('A0102',1,'1/A0102');
  preview:=public.preview_demand_import(team,event_id,document);
  if preview->'canCommit' is distinct from 'true'::jsonb or preview#>>'{rows,0,status}' is distinct from 'duplicate'
    or preview#>>'{rows,0,eventBoothId}' is distinct from a::text or preview#>>'{rows,0,joinedBoothBId}' is distinct from b::text
    or preview#>>'{rows,0,boothCode}' is distinct from 'A0102'
    or preview#>>'{rows,0,candidates,0,boothCode}' is distinct from 'A-001·002' then
    raise exception 'Replacement lost the joined import identity: %',preview;
  end if;
  -- Two historical requests can share a reference; a distinct, valid booth in this batch still commits.
  mixed:=jsonb_set(document,'{requests}',document->'requests'||((document#>'{requests,0}')||'{"externalRequestId":"replay-second"}'));
  mixed:=jsonb_set(jsonb_set(mixed,'{booths}',mixed->'booths'||((mixed#>'{booths,0}')||'{"boothRef":"new","boothCode":"S-1"}')),
    '{requests}',mixed->'requests'||((mixed#>'{requests,0}')||'{"boothRef":"new","externalRequestId":"after-replacement"}'));
  preview:=public.preview_demand_import(team,event_id,mixed);
  if preview->'canCommit' is distinct from 'true'::jsonb or preview#>>'{rows,0,status}' is distinct from 'duplicate'
    or preview#>>'{rows,1,status}' is distinct from 'duplicate' or preview#>>'{rows,2,status}' is distinct from 'ready'
    or not (public.commit_demand_import(team,event_id,(preview->>'batchId')::uuid) @> '{"added":1,"duplicates":2}') then
    raise exception 'Mixed replay and fresh import failed: %',preview;
  end if;
  mixed:=jsonb_set(document,'{requests}',document->'requests'||((document#>'{requests,0}')||'{"externalRequestId":"new-on-stale-code"}'));
  preview:=public.preview_demand_import(team,event_id,mixed);
  if preview->'canCommit' is distinct from 'false'::jsonb or preview#>>'{rows,0,status}' is distinct from 'duplicate'
    or preview#>>'{rows,1,status}' is distinct from 'unmatched' or preview#>>'{rows,1,eventBoothId}' is not null then
    raise exception 'A new request inherited an old request’s booth: %',preview;
  end if;
  foreach mixed in array array[
    jsonb_set(document,'{requests,0,itemName}','"Changed"'),
    jsonb_set(document,'{booths,0,boothImage}','[{"url":"https://example.com/changed.png"}]'),
    jsonb_set(document,'{booths,0,boothURL}','"https://example.com/replay-conflict"'),
    document||'{"boothCustomerNotes":[{"boothRef":"b","customerRef":"buyer","note":"Changed replay note"}]}'
  ] loop
    preview:=public.preview_demand_import(team,event_id,mixed);
    if preview#>>'{rows,0,status}' is distinct from 'conflict' or preview->'canCommit' is distinct from 'false'::jsonb then
      raise exception 'Replay bypassed the normal conflict checks: %',preview;
    end if;
  end loop;
  foreach mixed in array array[
    jsonb_set(document,'{booths,0,venueName}','"Other venue"'),
    jsonb_set(document,'{booths,0,hallName}','"Other hall"'),
    jsonb_set(document,'{booths,0,day}','3'),
    jsonb_set(document,'{booths,0,boothCode}','"A00102"')
  ] loop
    preview:=public.preview_demand_import(team,event_id,mixed);
    if preview#>>'{rows,0,status}' is distinct from 'unmatched' then
      raise exception 'A changed location or spelling recovered the old pair: %',preview;
    end if;
  end loop;
  preview:=public.preview_demand_import(team,event_id,document,jsonb_build_object('b',a));
  if preview#>>'{rows,0,status}' is distinct from 'conflict' or preview#>>'{rows,0,joinedBoothBId}' is not null then
    raise exception 'The historical pair displaced an explicit single-booth override: %',preview;
  end if;
  -- The fallback also reserves both physical IDs against other booth references, including unused ones.
  foreach label in array array['A-001','A-002','A001+002'] loop
    mixed:=jsonb_set(document,'{booths}',document->'booths'||((document#>'{booths,0}')||jsonb_build_object('boothRef','other','boothCode',label)));
    begin
      perform public.preview_demand_import(team,event_id,mixed);
      raise exception 'Replay overlapped another booth reference for %.',label;
    exception when invalid_parameter_value then null; end;
  end loop;
  select eb.event_map_id,em.template_version_id into strict single_map,single_version
    from public.event_booths eb join public.event_maps em on em.id=eb.event_map_id where eb.id=single_id;
  cells:=cells||pg_temp.split_cell('A',102,9,false)||pg_temp.split_cell('A',99100,15,false);
  perform public.save_map_draft(team,null,template,5,jsonb_set(template_file,'{cells}',cells),
    location,null,gen_random_uuid());
  perform public.add_event_map_template(team,event_id,template,6);
  perform public.replace_event_map(team,event_id,single_map,single_version,template,6,gen_random_uuid());
  if not exists(select 1 from public.event_booths eb where eb.id=single_id and eb.normalized_booth_code='A-102')
    or public.preview_demand_import(team,event_id,pg_temp.split_demand('A0102',2,'precedence'))#>>'{rows,0,status}'
      is distinct from 'duplicate' then raise exception 'Replacement changed the single booth chosen for A0102.'; end if;
  -- The first day gains a competing single. Replay and new requests take different physical targets.
  select template_version_id into strict single_version from public.event_maps where public.event_maps.id=map_id;
  perform public.replace_event_map(team,event_id,map_id,single_version,template,6,gen_random_uuid());
  mixed:=jsonb_set(document,'{requests}',document->'requests'||((document#>'{requests,0}')||'{"externalRequestId":"first-time-single"}'));
  preview:=public.preview_demand_import(team,event_id,mixed);
  if preview->'canCommit' is distinct from 'true'::jsonb or preview#>>'{rows,0,status}' is distinct from 'duplicate'
    or preview#>>'{rows,0,eventBoothId}' is distinct from a::text or preview#>>'{rows,0,joinedBoothBId}' is distinct from b::text
    or preview#>>'{rows,1,status}' is distinct from 'ready' or preview#>>'{rows,1,joinedBoothBId}' is not null
    or preview#>>'{rows,1,candidates,0,boothCode}' is distinct from 'A-102' then
    raise exception 'Replacement single displaced the historical pair: %',preview;
  end if;
  -- A separate boothRef for that single is also valid when only the replay uses the stale spelling.
  mixed:=jsonb_set(mixed,'{booths}',mixed->'booths'||((mixed#>'{booths,0}')||'{"boothRef":"single","boothCode":"A-102"}'));
  mixed:=jsonb_set(mixed,'{requests,1,boothRef}','"single"');
  preview:=public.preview_demand_import(team,event_id,mixed);
  if preview->'canCommit' is distinct from 'true'::jsonb then raise exception 'Distinct replay and single collided: %',preview; end if;
  preview:=public.preview_demand_import(team,event_id,jsonb_set(document,'{requests,0,quantityRequested}','2'));
  if preview#>>'{rows,0,status}' is distinct from 'conflict' or preview#>>'{rows,0,joinedBoothBId}' is distinct from b::text then
    raise exception 'Changed replay did not conflict on its original pair: %',preview;
  end if;
  preview:=public.preview_demand_import(team,event_id,pg_temp.split_demand('A99100',1,'fresh-rollover-single'));
  if preview#>>'{rows,0,status}' is distinct from 'ready' or preview#>>'{rows,0,joinedBoothBId}' is not null
    or preview#>>'{rows,0,candidates,0,boothCode}' is distinct from 'A-99100' then
    raise exception 'Rollover pair displaced the real single A-99100: %',preview;
  end if;

  -- The preserved single now has width three. Only its original request may recover A0102.
  document:=pg_temp.split_demand('A0102',2,'width-two-single');
  preview:=public.preview_demand_import(team,event_id,document);
  if preview#>>'{rows,0,status}' is distinct from 'ready' or preview#>>'{rows,0,eventBoothId}' is distinct from single_id::text
    or preview#>>'{rows,0,joinedBoothBId}' is not null then raise exception 'Width-two input missed the single: %',preview; end if;
  perform public.commit_demand_import(team,event_id,(preview->>'batchId')::uuid);
  perform public.save_map_draft(team,null,template,6,jsonb_set(jsonb_set(template_file,'{cells}',cells),
    '{numbering,numberWidth}','3'),location,null,gen_random_uuid());
  perform public.add_event_map_template(team,event_id,template,7);
  select template_version_id into strict single_version from public.event_maps where public.event_maps.id=single_map;
  perform public.replace_event_map(team,event_id,single_map,single_version,template,7,gen_random_uuid());
  if public.preview_demand_import(team,event_id,pg_temp.split_demand('A0102',2,'precedence'))#>>'{rows,0,status}' is distinct from 'duplicate' then
    raise exception 'The original A-0102 import lost its single target after the two replacements.';
  end if;
  preview:=public.preview_demand_import(team,event_id,document);
  if preview->'canCommit' is distinct from 'true'::jsonb or preview#>>'{rows,0,status}' is distinct from 'duplicate'
    or preview#>>'{rows,0,eventBoothId}' is distinct from single_id::text or preview#>>'{rows,0,joinedBoothBId}' is not null
    or preview#>>'{rows,0,candidates,0,boothCode}' is distinct from 'A-102'
    or not (public.commit_demand_import(team,event_id,(preview->>'batchId')::uuid) @> '{"duplicates":1,"added":0}') then
    raise exception 'Width-three replay lost the original single booth: %',preview;
  end if;
  preview:=public.preview_demand_import(team,event_id,jsonb_set(document,'{requests,0,quantityRequested}','2'));
  if preview->'canCommit' is distinct from 'false'::jsonb or preview#>>'{rows,0,status}' is distinct from 'conflict' then
    raise exception 'Single-booth replay skipped changed payload: %',preview;
  end if;
  preview:=public.preview_demand_import(team,event_id,jsonb_set(document,'{requests,0,externalRequestId}','"fresh-width-three"'));
  if preview->'canCommit' is distinct from 'false'::jsonb or preview#>>'{rows,0,status}' is distinct from 'unmatched'
    or preview#>>'{rows,0,eventBoothId}' is not null then raise exception 'Fresh import inherited the historical single: %',preview; end if;
end $$;

select 'Stage 8G Unicode, split numbering, joined map workflows and atomic demand import passed.' as verification;
rollback;
