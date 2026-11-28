-- ============================================================
-- Migration: 0039_optional_recipient_name.sql
-- Requires 0033.
--
-- Shipping details are optional: recipient name, contact number, and address
-- may all be empty (NULL). Phone and address were already nullable; the
-- recipient name (customers.name) was NOT NULL, so a new customer without a
-- recipient name got the FB Name copied into it and invoices showed the FB
-- Name as the recipient.
--
-- 1. customers.name may be NULL.
-- 2. A blank recipient name is stored as NULL (screens show "Not provided").
--    Only a customer with neither an FB Name nor a recipient name is still
--    called 'Guest Customer'.
-- 3. Existing empty names ('') become NULL. Other names are not changed.
-- Safe to re-run.
-- ============================================================

alter table public.customers alter column name drop not null;

update public.customers set name = null where name is not null and btrim(name) = '';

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
    values (
      -- Blank recipient name stays empty (NULL) when an FB Name identifies the customer.
      coalesce(v_name, case when v_fb is null then 'Guest Customer' end),
      v_fb, v_address, v_phone, auth.uid()
    )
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

revoke all on function public.resolve_reservation_customer(text, text, text, text) from public, anon, authenticated;
