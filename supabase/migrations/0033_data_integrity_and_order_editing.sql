-- ============================================================
-- Migration: 0033_data_integrity_and_order_editing.sql
--
-- Data-integrity fixes for reservations / imports, plus View Order editing.
-- Additive only: no table, column, or row is dropped. Safe to re-run.
--
-- 1. order_items.sort_order  - items keep the order they were entered in
--    (previously every item of one reservation had the same created_at, so the
--    order on reload was undefined).
-- 2. order_items.item_name / item_code - each line keeps the description and
--    code it was saved with. Before, a line only pointed at a product, so a
--    later product rename/re-code silently changed old orders and invoices.
-- 3. Product matching: an item code that is not in the catalog creates a new
--    product instead of re-coding a same-named product (that re-coding made
--    several imported items share one product and show the last code).
--    Archived/inactive products with the code are reused instead of failing on
--    the unique sku index.
-- 4. Customer matching: by FB name first (then name for legacy records without
--    an FB name). Blank inputs no longer overwrite saved phone/address/FB name.
-- 5. orders.import_key + import_reservation(): one atomic call per imported
--    reservation (customer, order, items, downpayment, source), idempotent so a
--    retried import cannot create duplicate orders.
-- 6. search_order_ids(): server-side search across item code/description,
--    FB name, customer name, phone, and order number.
-- 7. update_order_item / delete_order_item / set_order_downpayment for the
--    View Order page. Totals and paid/reserved state are recalculated in the
--    database; payment rows are adjusted with an audit note, never dropped.
-- ============================================================

-- ------------------------------------------------------------
-- 0. order_status_history.notes is written by the payment/paid RPCs since
--    0014 but no migration created it (production databases already have it).
--    No-op where it exists; required on a clean install.
-- ------------------------------------------------------------
alter table public.order_status_history add column if not exists notes text;

-- ------------------------------------------------------------
-- 1 + 2. Order item ordering and line snapshots
-- ------------------------------------------------------------
alter table public.order_items add column if not exists sort_order integer;
alter table public.order_items add column if not exists item_name text;
alter table public.order_items add column if not exists item_code text;

comment on column public.order_items.sort_order is 'Display position of the line within its order (0 = first).';
comment on column public.order_items.item_name is 'Item description as entered for this order line.';
comment on column public.order_items.item_code is 'Item code as entered for this order line (null = none).';

-- Existing rows: physical insertion order is the best available signal.
with ranked as (
  select id, row_number() over (partition by order_id order by created_at, ctid) - 1 as pos
  from public.order_items
)
update public.order_items oi
set sort_order = ranked.pos
from ranked
where ranked.id = oi.id and oi.sort_order is null;

-- Existing rows: snapshot the product's current name/code.
update public.order_items oi
set item_name = p.name,
    item_code = nullif(btrim(p.sku), '')
from public.products p
where p.id = oi.product_id and oi.item_name is null;

create index if not exists idx_order_items_order_sort on public.order_items (order_id, sort_order);

create or replace function public.order_items_fill_defaults()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.sort_order is null then
    select coalesce(max(oi.sort_order) + 1, 0) into new.sort_order
    from public.order_items oi
    where oi.order_id = new.order_id;
  end if;

  if new.item_name is null and new.product_id is not null then
    select p.name, nullif(btrim(p.sku), '') into new.item_name, new.item_code
    from public.products p
    where p.id = new.product_id;
  end if;

  return new;
end $$;

drop trigger if exists trg_order_items_fill_defaults on public.order_items;
create trigger trg_order_items_fill_defaults
  before insert on public.order_items
  for each row execute function public.order_items_fill_defaults();

-- ------------------------------------------------------------
-- 5. Import idempotency key
-- ------------------------------------------------------------
alter table public.orders add column if not exists import_key text;
comment on column public.orders.import_key is 'Fingerprint of the imported file group that created this order; prevents duplicate imports.';
create index if not exists idx_orders_import_key on public.orders (import_key) where import_key is not null;

-- ------------------------------------------------------------
-- Internal helpers (called only from the security definer RPCs below)
-- ------------------------------------------------------------

-- Collapses runs of whitespace and trims; '' becomes null.
create or replace function public.clean_text(p_value text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(btrim(regexp_replace(coalesce(p_value, ''), '\s+', ' ', 'g')), '');
$$;

-- Finds (or creates) the customer for a reservation.
create or replace function public.resolve_reservation_customer(
  p_fb_name text,
  p_customer_name text,
  p_address text,
  p_phone text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fb text := public.clean_text(p_fb_name);
  v_name text := public.clean_text(p_customer_name);
  v_address text := nullif(btrim(coalesce(p_address, '')), '');
  v_phone text := public.clean_text(p_phone);
  v_id uuid;
begin
  -- Serialise concurrent creates of the same customer.
  perform pg_advisory_xact_lock(hashtext('public.customers:' || lower(coalesce(v_fb, v_name, 'guest customer'))));

  if v_fb is not null then
    select c.id into v_id
    from public.customers c
    where not c.is_archived and lower(public.clean_text(c.fb_name)) = lower(v_fb)
    order by c.created_at
    limit 1
    for update;

    -- Legacy record created before the FB name was captured.
    if v_id is null and v_name is not null then
      select c.id into v_id
      from public.customers c
      where not c.is_archived
        and public.clean_text(c.fb_name) is null
        and lower(public.clean_text(c.name)) = lower(v_name)
      order by c.created_at
      limit 1
      for update;
    end if;
  else
    select c.id into v_id
    from public.customers c
    where not c.is_archived and lower(public.clean_text(c.name)) = lower(coalesce(v_name, 'Guest Customer'))
    order by c.created_at
    limit 1
    for update;
  end if;

  if v_id is null then
    insert into public.customers (name, fb_name, address, phone, created_by)
    values (coalesce(v_name, v_fb, 'Guest Customer'), v_fb, v_address, v_phone, auth.uid())
    returning id into v_id;
  else
    -- Only overwrite with values that were actually provided. A matched FB
    -- name keeps its saved spelling; a legacy record without one adopts it.
    update public.customers
    set fb_name = coalesce(public.clean_text(fb_name), v_fb),
        name = coalesce(v_name, name),
        address = coalesce(v_address, address),
        phone = coalesce(v_phone, phone),
        updated_at = now()
    where id = v_id;
  end if;

  return v_id;
end $$;

-- Finds (or creates) the catalog product an order line points at.
create or replace function public.resolve_order_item_product(
  p_name text,
  p_code text,
  p_category text,
  p_price numeric
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := public.clean_text(p_name);
  v_code text := public.clean_text(p_code);
  v_category text := public.clean_text(p_category);
  v_category_id uuid;
  v_product_id uuid;
begin
  if v_category is not null then
    select c.id into v_category_id from public.categories c where lower(btrim(c.name)) = lower(v_category) limit 1;
    if v_category_id is null then
      insert into public.categories (name) values (v_category) returning id into v_category_id;
    end if;
  end if;

  if v_code is not null then
    -- The code identifies the product; prefer an active one but reuse any match
    -- so the unique sku index is never hit.
    select p.id into v_product_id
    from public.products p
    where lower(btrim(p.sku)) = lower(v_code)
    order by (p.is_active and not p.is_archived) desc, p.created_at
    limit 1;

    if v_product_id is null then
      insert into public.products (name, sku, category_id, price, cost, stock, is_active, is_archived, created_by)
      values (v_name, v_code, v_category_id, round(p_price, 2), 0, 0, true, false, auth.uid())
      returning id into v_product_id;
    else
      update public.products
      set name = v_name,
          category_id = coalesce(v_category_id, category_id),
          price = round(p_price, 2)
      where id = v_product_id;
    end if;
  else
    select p.id into v_product_id
    from public.products p
    where lower(btrim(p.name)) = lower(v_name) and p.is_active and not p.is_archived
    order by p.created_at
    limit 1;

    if v_product_id is null then
      insert into public.products (name, sku, category_id, price, cost, stock, is_active, is_archived, created_by)
      values (v_name, null, v_category_id, round(p_price, 2), 0, 0, true, false, auth.uid())
      returning id into v_product_id;
    else
      -- Never touch the sku of a product matched by name.
      update public.products
      set category_id = coalesce(v_category_id, category_id),
          price = round(p_price, 2)
      where id = v_product_id;
    end if;
  end if;

  return v_product_id;
end $$;

-- Normalises the item input (jsonb array, or the legacy single-item params)
-- into one validated jsonb array: [{item_name, item_code, category_name, quantity, price}].
create or replace function public.normalize_reservation_items(
  p_items jsonb,
  p_item_name text,
  p_item_code text,
  p_category_name text,
  p_quantity integer,
  p_price numeric
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_item jsonb;
  v_out jsonb := '[]'::jsonb;
  v_name text;
  v_qty integer;
  v_price numeric;
begin
  if p_items is not null and jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) > 0 then
    for v_item in select value from jsonb_array_elements(p_items) loop
      v_name := public.clean_text(v_item->>'item_name');
      v_qty := coalesce((v_item->>'quantity')::integer, 0);
      v_price := coalesce((v_item->>'price')::numeric, -1);
      if v_name is null then raise exception 'Item name is required'; end if;
      if v_qty <= 0 then raise exception 'Quantity must be greater than zero'; end if;
      if v_price < 0 then raise exception 'Price cannot be negative'; end if;
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'item_name', v_name,
        'item_code', public.clean_text(v_item->>'item_code'),
        'category_name', public.clean_text(v_item->>'category_name'),
        'quantity', v_qty,
        'price', round(v_price, 2)
      ));
    end loop;
  else
    v_name := public.clean_text(p_item_name);
    if v_name is null then raise exception 'Item name is required'; end if;
    if p_quantity is null or p_quantity <= 0 then raise exception 'Quantity must be greater than zero'; end if;
    if p_price is null or p_price < 0 then raise exception 'Price cannot be negative'; end if;
    v_out := jsonb_build_array(jsonb_build_object(
      'item_name', v_name,
      'item_code', public.clean_text(p_item_code),
      'category_name', public.clean_text(p_category_name),
      'quantity', p_quantity,
      'price', round(p_price, 2)
    ));
  end if;
  return v_out;
end $$;

create or replace function public.items_subtotal(p_items jsonb)
returns numeric
language sql
immutable
set search_path = public
as $$
  select coalesce(sum(round((e->>'quantity')::integer * (e->>'price')::numeric, 2)), 0)
  from jsonb_array_elements(p_items) e;
$$;

-- Inserts normalised items in array order (sort_order 0..n-1).
create or replace function public.insert_reservation_items(p_order_id uuid, p_items jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_index bigint;
  v_product_id uuid;
begin
  for v_item, v_index in select e.value, e.ordinality from jsonb_array_elements(p_items) with ordinality e loop
    v_product_id := public.resolve_order_item_product(
      v_item->>'item_name', v_item->>'item_code', v_item->>'category_name', (v_item->>'price')::numeric
    );
    insert into public.order_items (order_id, product_id, quantity, unit_price, sort_order, item_name, item_code)
    values (
      p_order_id, v_product_id, (v_item->>'quantity')::integer, (v_item->>'price')::numeric,
      (v_index - 1)::integer, v_item->>'item_name', v_item->>'item_code'
    );
  end loop;
end $$;

-- Recomputes orders.total_amount from the item lines, validates it against the
-- recorded payments, and re-syncs paid/reserved state (helper from 0027).
create or replace function public.recalculate_order_total(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_subtotal numeric;
  v_total numeric;
  v_paid numeric;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;

  select coalesce(sum(round(oi.quantity * oi.unit_price, 2)), 0) into v_subtotal
  from public.order_items oi where oi.order_id = p_order_id;

  v_total := round(v_subtotal - coalesce(v_order.discount, 0), 2);
  if v_total < 0 then
    raise exception 'Discount cannot exceed subtotal';
  end if;

  select coalesce(sum(op.amount), 0) into v_paid from public.order_payments op where op.order_id = p_order_id;
  if v_paid > round(v_total + coalesce(v_order.shipping_fee, 0), 2) then
    raise exception 'Recorded payments exceed the edited reservation total';
  end if;

  update public.orders set total_amount = v_total, updated_at = now() where id = p_order_id;
  perform public.sync_order_payment_status(p_order_id);
end $$;

revoke all on function public.resolve_reservation_customer(text, text, text, text) from public, anon, authenticated;
revoke all on function public.resolve_order_item_product(text, text, text, numeric) from public, anon, authenticated;
revoke all on function public.insert_reservation_items(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.recalculate_order_total(uuid) from public, anon, authenticated;
revoke all on function public.order_items_fill_defaults() from public, anon, authenticated;

-- ------------------------------------------------------------
-- 3 + 4. create_reservation / update_reservation (same signatures as 0032)
-- ------------------------------------------------------------
create or replace function public.create_reservation(
  p_fb_name text,
  p_customer_name text,
  p_customer_address text,
  p_phone text,
  p_item_name text default null,
  p_item_code text default null,
  p_category_name text default null,
  p_quantity integer default 1,
  p_price numeric default 0,
  p_discount numeric default 0,
  p_shipping_fee numeric default 0,
  p_downpayment numeric default 0,
  p_downpayment_method text default null,
  p_type text default 'regular',
  p_items jsonb default null
)
returns table(order_id uuid, order_number text)
language plpgsql security definer set search_path = public
as $$
declare
  v_items jsonb;
  v_customer_id uuid;
  v_order_id uuid;
  v_order_number text;
  v_prefix text;
  v_sequence integer;
  v_total numeric(12,2);
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if lower(coalesce(p_type, '')) not in ('regular', 'cod', 'pasabuy', 'pasabuy_cod') then
    raise exception 'Invalid reservation type';
  end if;

  if coalesce(p_discount, 0) < 0 or coalesce(p_shipping_fee, 0) < 0 or coalesce(p_downpayment, 0) < 0 then
    raise exception 'Discount, shipping fee, and downpayment cannot be negative';
  end if;

  if coalesce(p_downpayment, 0) > 0 and coalesce(p_downpayment_method, '') not in ('Cash', 'GCash', 'Maya', 'Bank Transfer', 'COD', 'Other') then
    raise exception 'A valid payment method is required for the downpayment';
  end if;

  v_items := public.normalize_reservation_items(p_items, p_item_name, p_item_code, p_category_name, p_quantity, p_price);

  v_total := round(public.items_subtotal(v_items) - coalesce(p_discount, 0), 2);
  if v_total < 0 then
    raise exception 'Discount cannot exceed subtotal';
  end if;
  if coalesce(p_downpayment, 0) > v_total + coalesce(p_shipping_fee, 0) then
    raise exception 'Downpayment exceeds reservation total';
  end if;

  v_customer_id := public.resolve_reservation_customer(p_fb_name, p_customer_name, p_customer_address, p_phone);

  perform pg_advisory_xact_lock(hashtext('public.orders.order_number'));
  v_prefix := to_char(current_date, 'YYYY-MMDD');
  select coalesce(max(substring(o.order_number from char_length(v_prefix) + 1)::integer), 0) + 1 into v_sequence
  from public.orders o where o.order_number ~ ('^' || v_prefix || '[0-9]+$');
  v_order_number := v_prefix || lpad(v_sequence::text, 2, '0');

  insert into public.orders (order_number, status, customer_id, total_amount, discount, shipping_fee, reservation_type, created_by)
  values (v_order_number, 'reserved', v_customer_id, v_total, coalesce(p_discount, 0), coalesce(p_shipping_fee, 0), lower(p_type), auth.uid())
  returning id into v_order_id;

  perform public.insert_reservation_items(v_order_id, v_items);

  if coalesce(p_downpayment, 0) > 0 then
    insert into public.order_payments (order_id, kind, amount, payment_method, recorded_by, created_at)
    values (v_order_id, 'downpayment', round(p_downpayment, 2), p_downpayment_method, auth.uid(), now());
  end if;

  return query select v_order_id, v_order_number;
end $$;

create or replace function public.update_reservation(
  p_order_id uuid,
  p_fb_name text,
  p_customer_name text,
  p_customer_address text,
  p_phone text,
  p_item_name text default null,
  p_item_code text default null,
  p_category_name text default null,
  p_quantity integer default 1,
  p_price numeric default 0,
  p_discount numeric default 0,
  p_shipping_fee numeric default 0,
  p_downpayment numeric default 0,
  p_downpayment_method text default null,
  p_type text default 'regular',
  p_items jsonb default null
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_items jsonb;
  v_customer_id uuid;
  v_total numeric(12,2);
  v_grand_total numeric(12,2);
  v_current_downpayment numeric(12,2);
  v_total_paid numeric(12,2);
  v_payment_delta numeric(12,2);
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select * into v_order from public.orders where id = p_order_id and archived_at is null for update;
  if not found then
    raise exception 'Reservation not found';
  end if;

  if v_order.status::text <> 'reserved' then
    raise exception 'Only reserved orders can be edited';
  end if;

  if lower(coalesce(p_type, '')) not in ('regular', 'cod', 'pasabuy', 'pasabuy_cod') then
    raise exception 'Invalid reservation type';
  end if;

  v_items := public.normalize_reservation_items(p_items, p_item_name, p_item_code, p_category_name, p_quantity, p_price);

  v_total := round(public.items_subtotal(v_items) - coalesce(p_discount, 0), 2);
  if v_total < 0 or coalesce(p_shipping_fee, 0) < 0 or coalesce(p_discount, 0) < 0 then
    raise exception 'Invalid reservation totals';
  end if;
  v_grand_total := round(v_total + coalesce(p_shipping_fee, 0), 2);

  select
    coalesce(sum(op.amount) filter (where op.kind = 'downpayment'), 0),
    coalesce(sum(op.amount), 0)
  into v_current_downpayment, v_total_paid
  from public.order_payments op where op.order_id = p_order_id;

  if coalesce(p_downpayment, 0) < v_current_downpayment then
    raise exception 'Downpayment cannot be reduced because payment history is preserved';
  end if;
  if coalesce(p_downpayment, 0) > v_grand_total then
    raise exception 'Downpayment exceeds reservation total';
  end if;
  if v_total_paid > v_grand_total then
    raise exception 'Recorded payments exceed the edited reservation total';
  end if;

  v_payment_delta := round(coalesce(p_downpayment, 0) - v_current_downpayment, 2);
  if v_payment_delta > 0 and coalesce(p_downpayment_method, '') not in ('Cash', 'GCash', 'Maya', 'Bank Transfer', 'COD', 'Other') then
    raise exception 'A valid payment method is required for the additional downpayment';
  end if;

  v_customer_id := public.resolve_reservation_customer(p_fb_name, p_customer_name, p_customer_address, p_phone);

  update public.orders
  set customer_id = v_customer_id,
      total_amount = v_total,
      discount = coalesce(p_discount, 0),
      shipping_fee = coalesce(p_shipping_fee, 0),
      reservation_type = lower(p_type)
  where id = p_order_id;

  delete from public.order_items where order_id = p_order_id;
  perform public.insert_reservation_items(p_order_id, v_items);

  if v_payment_delta > 0 then
    insert into public.order_payments (order_id, kind, amount, payment_method, recorded_by, created_at)
    values (p_order_id, 'downpayment', v_payment_delta, p_downpayment_method, auth.uid(), now());
  end if;

  if v_total_paid + v_payment_delta >= v_grand_total and v_grand_total > 0 then
    perform public.mark_order_paid(p_order_id);
  end if;

  return p_order_id;
end $$;

grant execute on function public.create_reservation to authenticated;
grant execute on function public.update_reservation to authenticated;

-- ------------------------------------------------------------
-- 5. Atomic, idempotent import of one reservation
-- ------------------------------------------------------------
create or replace function public.import_reservation(
  p_import_key text,
  p_order_source text,
  p_fb_name text,
  p_customer_name text,
  p_customer_address text,
  p_phone text,
  p_items jsonb,
  p_discount numeric default 0,
  p_shipping_fee numeric default 0,
  p_downpayment numeric default 0,
  p_downpayment_method text default null,
  p_type text default 'regular'
)
returns table(order_id uuid, order_number text, duplicate boolean)
language plpgsql security definer set search_path = public
as $$
declare
  v_key text := nullif(btrim(coalesce(p_import_key, '')), '');
  v_source text := nullif(lower(btrim(coalesce(p_order_source, ''))), '');
  v_existing public.orders%rowtype;
  v_created record;
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_key is null or length(v_key) > 200 then
    raise exception 'Import key is required';
  end if;
  if v_source is not null and v_source not in ('live', 'chat') then
    raise exception 'Order source must be live or chat';
  end if;

  perform pg_advisory_xact_lock(hashtext('public.orders.import_key:' || v_key));

  select * into v_existing from public.orders o
  where o.import_key = v_key and o.archived_at is null
  order by o.created_at
  limit 1;
  if found then
    return query select v_existing.id, v_existing.order_number, true;
    return;
  end if;

  select * into v_created from public.create_reservation(
    p_fb_name, p_customer_name, p_customer_address, p_phone,
    null, null, null, 1, 0,
    p_discount, p_shipping_fee, p_downpayment, p_downpayment_method, p_type, p_items
  );

  update public.orders set import_key = v_key, order_source = v_source where id = v_created.order_id;

  return query select v_created.order_id, v_created.order_number, false;
end $$;

grant execute on function public.import_reservation(text, text, text, text, text, text, jsonb, numeric, numeric, numeric, text, text) to authenticated;

-- Which of these import keys already created an active order (for the preview).
create or replace function public.find_imported_orders(p_import_keys text[])
returns table(import_key text, order_id uuid, order_number text, created_at timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  select distinct on (o.import_key) o.import_key, o.id, o.order_number, o.created_at
  from public.orders o
  where o.archived_at is null and o.import_key = any(p_import_keys)
  order by o.import_key, o.created_at;
$$;

grant execute on function public.find_imported_orders(text[]) to authenticated;

-- ------------------------------------------------------------
-- 6. Order search (runs with the caller's RLS)
-- ------------------------------------------------------------
-- p_statuses: statuses whose label matches the term (computed by the app).
-- p_status / p_from / p_to: the page's own filters, applied first.
create or replace function public.search_order_ids(
  p_term text,
  p_statuses text[] default '{}',
  p_status text default null,
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns setof uuid
language sql
stable
security invoker
set search_path = public
as $$
  with term as (
    select '%' || replace(replace(replace(btrim(coalesce(p_term, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pat
  )
  select o.id
  from public.orders o
  left join public.customers c on c.id = o.customer_id
  cross join term t
  where o.archived_at is null
    and btrim(coalesce(p_term, '')) <> ''
    and (p_status is null or o.status::text = p_status)
    and (p_from is null or o.created_at >= p_from)
    and (p_to is null or o.created_at < p_to)
    and (
      o.order_number ilike t.pat
      or c.name ilike t.pat
      or c.fb_name ilike t.pat
      or c.phone ilike t.pat
      or o.status::text = any(coalesce(p_statuses, '{}'))
      or exists (
        select 1
        from public.order_items oi
        left join public.products p on p.id = oi.product_id
        where oi.order_id = o.id
          and (
            coalesce(oi.item_name, p.name) ilike t.pat
            or (case when oi.item_name is not null then oi.item_code else p.sku end) ilike t.pat
          )
      )
    );
$$;

grant execute on function public.search_order_ids(text, text[], text, timestamptz, timestamptz) to authenticated;

-- ------------------------------------------------------------
-- 7. View Order editing
-- ------------------------------------------------------------
create or replace function public.update_order_item(
  p_item_id uuid,
  p_item_code text,
  p_item_name text,
  p_quantity integer,
  p_unit_price numeric
)
returns table(order_id uuid, grand_total numeric, total_paid numeric, remaining_balance numeric)
language plpgsql security definer set search_path = public
as $$
declare
  v_item public.order_items%rowtype;
  v_order public.orders%rowtype;
  v_name text := public.clean_text(p_item_name);
  v_code text := public.clean_text(p_item_code);
  v_product_id uuid;
  v_paid numeric;
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select * into v_item from public.order_items where id = p_item_id;
  if not found then raise exception 'Item not found'; end if;

  select * into v_order from public.orders
  where id = v_item.order_id and archived_at is null
  for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.status::text not in ('reserved', 'paid', 'booked') then
    raise exception 'Items can only be changed before the order ships';
  end if;

  if v_name is null then raise exception 'Item name is required'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Quantity must be greater than zero'; end if;
  if p_unit_price is null or p_unit_price < 0 then raise exception 'Price cannot be negative'; end if;

  v_product_id := public.resolve_order_item_product(v_name, v_code, null, p_unit_price);

  update public.order_items
  set product_id = v_product_id,
      item_name = v_name,
      item_code = v_code,
      quantity = p_quantity,
      unit_price = round(p_unit_price, 2)
  where id = p_item_id;

  perform public.recalculate_order_total(v_order.id);

  insert into public.order_status_history (order_id, from_status, to_status, changed_by, notes)
  values (
    v_order.id, v_order.status, v_order.status, auth.uid(),
    format('Item edited: %s%s ×%s @ %s (was %s%s ×%s @ %s)',
      v_name, coalesce(' [' || v_code || ']', ''), p_quantity, round(p_unit_price, 2),
      coalesce(v_item.item_name, '—'), coalesce(' [' || v_item.item_code || ']', ''), v_item.quantity, v_item.unit_price)
  );

  select * into v_order from public.orders where id = v_order.id;
  select coalesce(sum(op.amount), 0) into v_paid from public.order_payments op where op.order_id = v_order.id;
  return query select
    v_order.id,
    round(v_order.total_amount + coalesce(v_order.shipping_fee, 0), 2),
    v_paid,
    greatest(round(v_order.total_amount + coalesce(v_order.shipping_fee, 0) - v_paid, 2), 0);
end $$;

grant execute on function public.update_order_item(uuid, text, text, integer, numeric) to authenticated;

create or replace function public.delete_order_item(p_item_id uuid)
returns table(order_id uuid, grand_total numeric, total_paid numeric, remaining_balance numeric)
language plpgsql security definer set search_path = public
as $$
declare
  v_item public.order_items%rowtype;
  v_order public.orders%rowtype;
  v_count integer;
  v_paid numeric;
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select * into v_item from public.order_items where id = p_item_id;
  if not found then raise exception 'Item not found'; end if;

  select * into v_order from public.orders
  where id = v_item.order_id and archived_at is null
  for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.status::text not in ('reserved', 'paid', 'booked') then
    raise exception 'Items can only be changed before the order ships';
  end if;

  select count(*) into v_count from public.order_items oi where oi.order_id = v_order.id;
  if v_count <= 1 then
    raise exception 'An order must keep at least one item';
  end if;

  delete from public.order_items where id = p_item_id;

  perform public.recalculate_order_total(v_order.id);

  insert into public.order_status_history (order_id, from_status, to_status, changed_by, notes)
  values (
    v_order.id, v_order.status, v_order.status, auth.uid(),
    format('Item removed: %s%s ×%s @ %s',
      coalesce(v_item.item_name, '—'), coalesce(' [' || v_item.item_code || ']', ''), v_item.quantity, v_item.unit_price)
  );

  select * into v_order from public.orders where id = v_order.id;
  select coalesce(sum(op.amount), 0) into v_paid from public.order_payments op where op.order_id = v_order.id;
  return query select
    v_order.id,
    round(v_order.total_amount + coalesce(v_order.shipping_fee, 0), 2),
    v_paid,
    greatest(round(v_order.total_amount + coalesce(v_order.shipping_fee, 0) - v_paid, 2), 0);
end $$;

grant execute on function public.delete_order_item(uuid) to authenticated;

-- Sets the total downpayment of an order. Existing downpayment rows are
-- adjusted in place (with an audit note); balance payments are never touched.
create or replace function public.set_order_downpayment(
  p_order_id uuid,
  p_amount numeric,
  p_payment_method text default null
)
returns table(order_id uuid, grand_total numeric, total_paid numeric, remaining_balance numeric)
language plpgsql security definer set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_amount numeric := round(coalesce(p_amount, -1), 2);
  v_method text := nullif(btrim(coalesce(p_payment_method, '')), '');
  v_total numeric;
  v_dp_sum numeric;
  v_other numeric;
  v_dp_count integer;
  v_latest public.order_payments%rowtype;
  v_new_latest numeric;
  v_paid numeric;
  v_stamp text := to_char(now() at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI');
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_amount < 0 then
    raise exception 'Downpayment cannot be negative';
  end if;
  if v_method is not null and v_method not in ('Cash', 'GCash', 'Maya', 'Bank Transfer', 'COD', 'Other') then
    raise exception 'Select a valid payment method';
  end if;

  select * into v_order from public.orders where id = p_order_id and archived_at is null for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.status::text = 'cancelled' then
    raise exception 'Payments cannot be changed on cancelled orders';
  end if;

  v_total := round(v_order.total_amount + coalesce(v_order.shipping_fee, 0), 2);
  select
    coalesce(sum(op.amount) filter (where op.kind = 'downpayment'), 0),
    coalesce(sum(op.amount) filter (where op.kind <> 'downpayment'), 0),
    count(*) filter (where op.kind = 'downpayment')
  into v_dp_sum, v_other, v_dp_count
  from public.order_payments op where op.order_id = p_order_id;

  if round(v_amount + v_other, 2) > v_total then
    raise exception 'Downpayment cannot exceed the remaining balance';
  end if;

  if v_amount <> v_dp_sum then
    if v_dp_count = 0 then
      if v_method is null then
        raise exception 'A valid payment method is required for the downpayment';
      end if;
      insert into public.order_payments (order_id, kind, amount, payment_method, notes, recorded_by, created_at)
      values (p_order_id, 'downpayment', v_amount, v_method,
              format('[%s] Downpayment set from View Order', v_stamp), auth.uid(), now());
    else
      select * into v_latest from public.order_payments op
      where op.order_id = p_order_id and op.kind = 'downpayment'
      order by op.created_at desc, op.id desc
      limit 1;

      v_new_latest := round(v_latest.amount + (v_amount - v_dp_sum), 2);
      if v_new_latest < 0 then
        raise exception 'Several downpayment records exist; edit them individually in Payments';
      end if;

      update public.order_payments
      set amount = v_new_latest,
          payment_method = coalesce(v_method, payment_method),
          notes = concat_ws(' | ', nullif(btrim(coalesce(notes, '')), ''),
                    format('[%s] Downpayment changed from %s to %s', v_stamp, v_dp_sum, v_amount))
      where id = v_latest.id;
    end if;
  end if;

  perform public.sync_order_payment_status(p_order_id);

  select coalesce(sum(op.amount), 0) into v_paid from public.order_payments op where op.order_id = p_order_id;
  return query select p_order_id, v_total, v_paid, greatest(round(v_total - v_paid, 2), 0);
end $$;

grant execute on function public.set_order_downpayment(uuid, numeric, text) to authenticated;

notify pgrst, 'reload schema';
