-- Phase 4 (schema v8; forward-only: 0001–0013 are never edited). Policies call their helpers inside a scalar sub-select,
-- `(select app.my_role())` (0010; pgTAP checks every policy).
--   * enquiries (collection enquiries): admissions enquiries the office records (phone calls, walk-ins; no public form).
--     The principal and the accountant read every row; teachers, drivers and parents nothing. Enquirers are not app
--     users: no family export reads this table. Retention deletes an enquiry 30 days after it was closed as declined or
--     withdrawn, or after 12 months untouched (src/domain/admissions.js enquiriesDue): persist's delete allow-list gains it.
--     An admitted enquiry keeps only the link to the child (studentId); a CHECK refuses an admitted row that still holds
--     the enquirer's name, phone or email.
--   * inventory_items / inventory_movements (inventoryItems / inventoryMovements): materials and supplies, no prices.
--     The principal and the accountant read all; a teacher the items of their programmes and the whole school's
--     (program_id null) and those items' movements; drivers and parents nothing. Kept: persist accepts no deletes.
--   * the diary's "please send" received step and programs.capacity need no table: diary_entries.doc.receivedAt /
--     receivedBy and programs.doc.capacity (JSONB documents).
--   * audit_log: entities enquiry and inventory are read by the principal and the accountant (0013's policy unchanged).
--   * no privacy-notice change: nothing here is data of the families who use the app.
-- persist / load_slice / my_snapshot of 0013 move to schema app and are wrapped here (the 0004–0013 pattern).

-- ---------------------------------------------------------------- tables
create table public.enquiries (
  id text primary key, doc jsonb not null,
  program_id text generated always as (doc->>'programId') stored not null,
  status text generated always as (doc->>'status') stored not null
    check (status in ('new', 'contacted', 'visitBooked', 'visited', 'offered', 'waitlisted', 'admitted', 'declined', 'withdrawn')),
  student_id text generated always as (doc->>'studentId') stored,
  -- an admitted enquiry keeps only the link: the enquirer's details live in the child's record
  check (status <> 'admitted' or (student_id is not null and coalesce(doc->>'enquirerName', '') = '' and coalesce(doc->>'phone', '') = ''
    and coalesce(doc->>'email', '') = ''))
);
create index enquiries_program_status on public.enquiries (program_id, status);
create table public.inventory_items (
  id text primary key, doc jsonb not null,
  program_id text generated always as (doc->>'programId') stored,
  status text generated always as (doc->>'status') stored not null check (status in ('active', 'retired')),
  check (jsonb_typeof(doc->'quantity') = 'number' and (doc->>'quantity')::numeric >= 0)
);
create index inventory_items_program on public.inventory_items (program_id);
create table public.inventory_movements (
  id text primary key, doc jsonb not null,
  item_id text generated always as (doc->>'itemId') stored not null references public.inventory_items (id)
);
create index inventory_movements_item on public.inventory_movements (item_id);

alter table public.enquiries enable row level security;
alter table public.enquiries force row level security;
alter table public.inventory_items enable row level security;
alter table public.inventory_items force row level security;
alter table public.inventory_movements enable row level security;
alter table public.inventory_movements force row level security;

create policy read_office on public.enquiries for select to authenticated using ((select app.my_role()) in ('admin', 'accountant'));
create policy read_scoped on public.inventory_items for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then true
    when 'teacher' then program_id is null or program_id = any ((select app.my_program_ids())::text[])
    else false end);
create policy read_scoped on public.inventory_movements for select to authenticated using (
  case (select app.my_role())
    when 'admin' then true
    when 'accountant' then true
    when 'teacher' then exists (select 1 from public.inventory_items i where i.id = item_id
      and (i.program_id is null or i.program_id = any ((select app.my_program_ids())::text[])))
    else false end);

-- ---------------------------------------------------------------- load_slice wrapper: the v8 collections (small: loaded whole)
alter function public.load_slice(text[], jsonb) set schema app;
alter function app.load_slice(text[], jsonb) rename to load_slice_0013;
create function public.load_slice(p_collections text[], p_hints jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  v8 constant jsonb := '{"enquiries":"enquiries","inventoryItems":"inventory_items","inventoryMovements":"inventory_movements"}';
  r jsonb := app.load_slice_0013(array(select c from unnest(p_collections) c where not v8 ? c), p_hints);
  c text;
  v jsonb;
begin
  foreach c in array p_collections loop
    continue when not v8 ? c;
    execute format('select jsonb_agg(doc order by id) from public.%I', v8->>c) into v;
    r := jsonb_set(r, array['db', c], coalesce(v, '[]'::jsonb));
  end loop;
  return jsonb_set(r, '{db,schemaVersion}', '8'::jsonb);
end $$;

-- ---------------------------------------------------------------- persist wrapper: v8 upserts; retention deletes of enquiries
alter function public.persist(text, bigint, jsonb) set schema app;
alter function app.persist(text, bigint, jsonb) rename to persist_0013;
create function public.persist(p_rev_key text, p_expected bigint, p_changes jsonb) returns bigint
language plpgsql volatile security invoker set search_path = public, app, pg_temp as $$
declare
  v8 constant jsonb := '{"enquiries":"enquiries","inventoryItems":"inventory_items","inventoryMovements":"inventory_movements"}';
  deletable constant jsonb := '{"enquiries":"enquiries"}';
  inner_changes jsonb := p_changes;
  col text;
  arr jsonb;
  res bigint;
begin
  -- the earlier persist first: revision locks and checks, the caller check, request id, every older collection, audit;
  -- a delete of inventory rows is passed on, so it is refused there like any delete outside the allow-list
  if p_changes ? 'upserts' then
    inner_changes := jsonb_set(inner_changes, '{upserts}', (p_changes->'upserts') - array(select jsonb_object_keys(v8)));
  end if;
  if p_changes ? 'deletes' then
    inner_changes := jsonb_set(inner_changes, '{deletes}', (p_changes->'deletes') - array(select jsonb_object_keys(deletable)));
  end if;
  res := app.persist_0013(p_rev_key, p_expected, inner_changes);
  -- items before the movements that name them
  for col in select k from unnest(array['enquiries', 'inventoryItems', 'inventoryMovements']) k loop
    arr := p_changes->'upserts'->col;
    continue when arr is null or jsonb_typeof(arr) <> 'array';
    execute format('insert into public.%I (id, doc) select e->>''id'', e from jsonb_array_elements($1) e on conflict (id) do update set doc = excluded.doc', v8->>col)
      using arr;
  end loop;
  arr := p_changes->'deletes'->'enquiries';
  if arr is not null and jsonb_typeof(arr) = 'array' then
    delete from public.enquiries where id = any(array(select jsonb_array_elements_text(arr)));
  end if;
  return res;
end $$;

-- ---------------------------------------------------------------- my_snapshot wrapper: schema v8 collections (RLS decides every row)
alter function public.my_snapshot() set schema app;
alter function app.my_snapshot() rename to my_snapshot_0013;
create function public.my_snapshot() returns jsonb language plpgsql stable security invoker set search_path = public, app, pg_temp as $$
declare
  r jsonb := app.my_snapshot_0013();
begin
  if r->>'status' <> 'active' then return r; end if;
  return r || jsonb_build_object(
    'schemaVersion', 8,
    'enquiries', coalesce((select jsonb_agg(doc order by id) from public.enquiries), '[]'::jsonb),
    'inventoryItems', coalesce((select jsonb_agg(doc order by id) from public.inventory_items), '[]'::jsonb),
    'inventoryMovements', coalesce((select jsonb_agg(doc order by id) from public.inventory_movements), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- grants
revoke all on public.enquiries, public.inventory_items, public.inventory_movements from anon, authenticated;
grant select on public.enquiries, public.inventory_items, public.inventory_movements to authenticated;
grant all on public.enquiries, public.inventory_items, public.inventory_movements to service_role;
revoke all on function public.my_snapshot(), public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.my_snapshot() to authenticated, service_role;
grant execute on function public.load_slice(text[], jsonb), public.persist(text, bigint, jsonb) to service_role;
revoke all on function app.my_snapshot_0013(), app.load_slice_0013(text[], jsonb), app.persist_0013(text, bigint, jsonb) from public, anon;
revoke all on function app.load_slice_0013(text[], jsonb), app.persist_0013(text, bigint, jsonb) from authenticated;
grant execute on function app.my_snapshot_0013() to authenticated, service_role;
grant execute on function app.load_slice_0013(text[], jsonb), app.persist_0013(text, bigint, jsonb) to service_role;
