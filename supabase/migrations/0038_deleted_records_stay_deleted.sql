-- ============================================================
-- Migration: 0038_deleted_records_stay_deleted.sql
-- Requires 0033.
--
-- Deleted (archived) orders and deleted catalog items must not come back as
-- active records:
--
-- 1. Imports: an entry whose order was deleted is NOT re-created when the same
--    file is imported again (e.g. to retry failed rows). Before, the
--    duplicate check ignored deleted orders, so they came back as new active
--    orders. import_reservation / find_imported_orders now also see deleted
--    orders and report them as deleted. Re-adding one is only possible with
--    the explicit "Import again as a new order" choice (a fresh key).
-- 2. Products: a new order line never links to a deleted (archived) or
--    inactive product. If only a deleted product has the item code, the line
--    uses an active product of the same name without a code, or a new one.
--    The line keeps its own code (order_items.item_code) either way.
--
-- No rows are changed. Safe to re-run.
-- ============================================================

-- 1. Import: deleted orders count as already imported ------------------------
drop function if exists public.import_reservation(text, text, text, text, text, text, jsonb, numeric, numeric, numeric, text, text);

create function public.import_reservation(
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
returns table(order_id uuid, order_number text, duplicate boolean, was_deleted boolean)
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

  -- Active orders first; a deleted one still blocks re-creating the entry.
  select * into v_existing from public.orders o
  where o.import_key = v_key
  order by (o.archived_at is null) desc, o.created_at
  limit 1;
  if found then
    return query select v_existing.id, v_existing.order_number, true, v_existing.archived_at is not null;
    return;
  end if;

  select * into v_created from public.create_reservation(
    p_fb_name, p_customer_name, p_customer_address, p_phone,
    null, null, null, 1, 0,
    p_discount, p_shipping_fee, p_downpayment, p_downpayment_method, p_type, p_items
  );

  update public.orders set import_key = v_key, order_source = v_source where id = v_created.order_id;

  return query select v_created.order_id, v_created.order_number, false, false;
end $$;

grant execute on function public.import_reservation(text, text, text, text, text, text, jsonb, numeric, numeric, numeric, text, text) to authenticated;

drop function if exists public.find_imported_orders(text[]);

create function public.find_imported_orders(p_import_keys text[])
returns table(import_key text, order_id uuid, order_number text, created_at timestamptz, deleted boolean)
language sql
stable
security invoker
set search_path = public
as $$
  select distinct on (o.import_key)
    o.import_key, o.id, o.order_number, o.created_at, o.archived_at is not null
  from public.orders o
  where o.import_key = any(p_import_keys)
  order by o.import_key, (o.archived_at is null) desc, o.created_at;
$$;

grant execute on function public.find_imported_orders(text[]) to authenticated;

-- 2. Products: never attach a deleted/inactive product to a new order line ----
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
  v_code_taken boolean := false;
begin
  if v_category is not null then
    select c.id into v_category_id from public.categories c where lower(btrim(c.name)) = lower(v_category) limit 1;
    if v_category_id is null then
      insert into public.categories (name) values (v_category) returning id into v_category_id;
    end if;
  end if;

  if v_code is not null then
    select p.id into v_product_id
    from public.products p
    where lower(btrim(p.sku)) = lower(v_code) and p.is_active and not p.is_archived
    order by p.created_at
    limit 1;

    if v_product_id is not null then
      update public.products
      set name = v_name,
          category_id = coalesce(v_category_id, category_id),
          price = round(p_price, 2)
      where id = v_product_id;
      return v_product_id;
    end if;

    -- The code belongs to a deleted/inactive product: leave that product as it
    -- is (not revived) and do not reuse its code (the sku is unique).
    select exists (select 1 from public.products p where lower(btrim(p.sku)) = lower(v_code)) into v_code_taken;
    if not v_code_taken then
      insert into public.products (name, sku, category_id, price, cost, stock, is_active, is_archived, created_by)
      values (v_name, v_code, v_category_id, round(p_price, 2), 0, 0, true, false, auth.uid())
      returning id into v_product_id;
      return v_product_id;
    end if;
  end if;

  -- No usable code: an active product with this name, preferring one without a code.
  select p.id into v_product_id
  from public.products p
  where lower(btrim(p.name)) = lower(v_name) and p.is_active and not p.is_archived
  order by (p.sku is null) desc, p.created_at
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

  return v_product_id;
end $$;

revoke all on function public.resolve_order_item_product(text, text, text, numeric) from public, anon, authenticated;

notify pgrst, 'reload schema';
