-- ============================================================
-- Migration: 0037_combined_invoice_payment.sql
-- Requires 0029 (record_order_payment) and 0033 (clean_text) / 0036 (order_balance).
--
-- record_group_payment: one payment for a combined invoice (several entries of
-- one FB Name). The amount is split over the entries that still owe money,
-- oldest entry first, each entry receiving at most its own balance. Every
-- share is recorded through record_order_payment, so each entry keeps its own
-- payment row, balance, and paid/reserved status. All shares are written in
-- one transaction: if any share fails, nothing is recorded.
-- A single entry behaves exactly like record_order_payment.
-- Safe to re-run.
-- ============================================================

create or replace function public.record_group_payment(
  p_order_ids uuid[],
  p_amount numeric,
  p_payment_method text,
  p_reference_number text default null,
  p_notes text default null
)
returns table(order_id uuid, payment_id uuid, amount numeric, remaining_balance numeric, fully_paid boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_count integer;
  v_customers integer;
  v_total_balance numeric := 0;
  v_left numeric := round(coalesce(p_amount, -1), 2);
  v_order record;
  v_balance numeric;
  v_share numeric;
  v_note text;
  v_result record;
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select array_agg(distinct id) into v_ids from unnest(coalesce(p_order_ids, '{}')) as id where id is not null;
  v_count := coalesce(array_length(v_ids, 1), 0);
  if v_count = 0 then
    raise exception 'Select an order to record the payment for';
  end if;
  if v_count > 200 then
    raise exception 'Too many entries in one payment';
  end if;

  -- One entry: identical to recording it on that order.
  if v_count = 1 then
    return query
      select v_ids[1], r.payment_id, round(p_amount, 2), r.remaining_balance, r.fully_paid
      from public.record_order_payment(v_ids[1], p_amount, p_payment_method, p_reference_number, p_notes) r;
    return;
  end if;

  if v_left <= 0 then
    raise exception 'Payment amount must be greater than zero';
  end if;

  -- Lock every entry (stable order avoids deadlocks) and validate the group.
  perform 1 from public.orders o where o.id = any(v_ids) order by o.id for update;

  if (select count(*) from public.orders o where o.id = any(v_ids) and o.archived_at is null) <> v_count then
    raise exception 'Order not found';
  end if;
  if exists (select 1 from public.orders o where o.id = any(v_ids) and o.status::text = 'cancelled') then
    raise exception 'Payments cannot be recorded for cancelled orders';
  end if;

  select count(distinct lower(coalesce(public.clean_text(c.fb_name), o.id::text))) into v_customers
  from public.orders o left join public.customers c on c.id = o.customer_id
  where o.id = any(v_ids);
  if v_customers <> 1 then
    raise exception 'A combined payment must be for one customer (one FB Name)';
  end if;

  select coalesce(sum(greatest(public.order_balance(o.id), 0)), 0) into v_total_balance
  from public.orders o where o.id = any(v_ids);
  if v_left > round(v_total_balance, 2) then
    raise exception 'Payment amount cannot exceed the combined remaining balance of %', round(v_total_balance, 2);
  end if;

  v_note := concat_ws(' | ',
    nullif(btrim(coalesce(p_notes, '')), ''),
    format('Part of a combined payment of %s for %s entries', round(p_amount, 2), v_count));

  for v_order in
    select o.id from public.orders o
    where o.id = any(v_ids)
    order by o.created_at, o.order_number
  loop
    exit when v_left <= 0;
    v_balance := greatest(public.order_balance(v_order.id), 0);
    continue when v_balance <= 0;
    v_share := least(v_left, v_balance);

    select * into v_result
    from public.record_order_payment(v_order.id, v_share, p_payment_method, p_reference_number, v_note);

    v_left := round(v_left - v_share, 2);
    order_id := v_order.id;
    payment_id := v_result.payment_id;
    amount := v_share;
    remaining_balance := v_result.remaining_balance;
    fully_paid := v_result.fully_paid;
    return next;
  end loop;
end;
$$;

grant execute on function public.record_group_payment(uuid[], numeric, text, text, text) to authenticated;

notify pgrst, 'reload schema';
