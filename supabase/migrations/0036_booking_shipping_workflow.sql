-- ============================================================
-- Migration: 0036_booking_shipping_workflow.sql
-- Requires 0035 (new statuses/columns) and 0034 (can_edit_orders).
--
-- Workflow (each transition is one function; rules are enforced here, not
-- only in the UI; every change writes order_status_history):
--
--   PAID (or reserved with a payment, or RTO)
--     book_order(id, booking_reference)         -> BOOKED   (booking ref required)
--   BOOKED
--     ship_order(id, tracking_number)           -> SHIPPED  (tracking no. required)
--   SHIPPED
--     mark_order_completed(id)                  -> COMPLETED      (balance must be 0)
--     mark_order_branch_collect(id)             -> BRANCH_COLLECT (balance must be > 0)
--   BRANCH_COLLECT
--     claim_branch_collect_order(id, amount, ref) -> CLAIMED (shown on Completed);
--       the remaining balance is recorded as a COD payment in the same step,
--       so a claimed order is never left with an unpaid balance.
--
-- Old shortcuts are closed: mark_order_booked(uuid) needs a booking reference
-- (use book_order), and mark_order_claimed(uuid) only claims a Branch
-- Collect order that has nothing left to collect.
--
-- Backfill: shipped orders already labelled "Branch Collect" move to the
-- branch_collect stage (they leave Shipped and appear on Branch Collect).
-- No rows are deleted. Safe to re-run.
-- ============================================================

-- Remaining balance of an order (grand total − recorded payments).
create or replace function public.order_balance(p_order_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select round(o.total_amount + coalesce(o.shipping_fee, 0)
               - coalesce((select sum(op.amount) from public.order_payments op where op.order_id = o.id), 0), 2)
  from public.orders o
  where o.id = p_order_id;
$$;

revoke execute on function public.order_balance(uuid) from public, anon;
grant execute on function public.order_balance(uuid) to authenticated;

-- ------------------------------------------------------------
-- BOOK: Paid → Booked, booking reference required
-- ------------------------------------------------------------
create or replace function public.book_order(p_order_id uuid, p_booking_reference text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.orders%rowtype;
  v_ref text := nullif(btrim(coalesce(p_booking_reference, '')), '');
  v_paid numeric;
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized to book orders' using errcode = '42501';
  end if;
  if v_ref is null then
    raise exception 'Booking reference number is required';
  end if;
  if length(v_ref) > 100 then
    raise exception 'Booking reference number must be 100 characters or fewer';
  end if;

  select * into rec from public.orders where id = p_order_id and archived_at is null for update;
  if not found then
    raise exception 'Order % not found', p_order_id;
  end if;

  -- A repeated submit of the same booking is a no-op, not a second booking.
  if rec.status::text = 'booked' and rec.booking_reference is not distinct from v_ref then
    return p_order_id;
  end if;

  if rec.status::text not in ('paid', 'reserved', 'rto') then
    raise exception 'Only paid orders (or RTO orders being re-booked) can be booked';
  end if;
  if rec.status::text = 'reserved' then
    select coalesce(sum(amount), 0) into v_paid from public.order_payments where order_id = p_order_id;
    if v_paid <= 0 then
      raise exception 'A downpayment is required before booking';
    end if;
  end if;

  update public.orders
  set status = 'booked',
      booked_at = now(),
      booking_reference = v_ref,
      -- A re-booked RTO parcel gets a new tracking number when it ships again.
      tracking_number = case when rec.status::text = 'rto' then null else tracking_number end
  where id = p_order_id;

  insert into public.order_status_history (order_id, from_status, to_status, changed_by, notes)
  values (
    p_order_id, rec.status, 'booked', auth.uid(),
    case
      when rec.status::text = 'rto' then format('Re-booked from RTO · booking ref %s (previous booking ref %s, tracking %s)',
                                                 v_ref, coalesce(rec.booking_reference, '—'), coalesce(rec.tracking_number, '—'))
      else format('Booked · booking ref %s', v_ref)
    end
  );
  return p_order_id;
end;
$$;

grant execute on function public.book_order(uuid, text) to authenticated;

-- The old one-argument booking cannot skip the booking reference any more.
create or replace function public.mark_order_booked(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'Booking reference number is required';
end;
$$;

-- ------------------------------------------------------------
-- MARK AS SHIPPED: Booked → Shipped, tracking number required
-- ------------------------------------------------------------
create or replace function public.ship_order(p_order_id uuid, p_tracking_number text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.orders%rowtype;
  v_tracking text := nullif(btrim(coalesce(p_tracking_number, '')), '');
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized to ship orders' using errcode = '42501';
  end if;
  if v_tracking is null then
    raise exception 'Tracking number is required';
  end if;
  if length(v_tracking) > 100 then
    raise exception 'Tracking number must be 100 characters or fewer';
  end if;

  select * into rec from public.orders where id = p_order_id and archived_at is null for update;
  if not found then
    raise exception 'Order % not found', p_order_id;
  end if;

  if rec.status::text = 'shipped' and rec.tracking_number is not distinct from v_tracking then
    return p_order_id; -- repeated submit
  end if;
  if rec.status::text <> 'booked' then
    raise exception 'Only booked orders can be marked as shipped';
  end if;

  -- booking_reference is deliberately left unchanged.
  update public.orders
  set status = 'shipped',
      tracking_number = v_tracking,
      shipped_at = now()
  where id = p_order_id;

  insert into public.order_status_history (order_id, from_status, to_status, changed_by, notes)
  values (p_order_id, rec.status, 'shipped', auth.uid(),
          format('Shipped · tracking no. %s · booking ref %s', v_tracking, coalesce(rec.booking_reference, '—')));
  return p_order_id;
end;
$$;

grant execute on function public.ship_order(uuid, text) to authenticated;

-- ------------------------------------------------------------
-- SHIPPED → COMPLETED (fully paid only)
-- ------------------------------------------------------------
create or replace function public.mark_order_completed(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.orders%rowtype;
  v_balance numeric;
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized to complete orders' using errcode = '42501';
  end if;

  select * into rec from public.orders where id = p_order_id and archived_at is null for update;
  if not found then
    raise exception 'Order % not found', p_order_id;
  end if;
  if rec.status::text = 'completed' then
    return p_order_id;
  end if;
  if rec.status::text <> 'shipped' then
    raise exception 'Only shipped orders can be marked as completed';
  end if;

  v_balance := public.order_balance(p_order_id);
  if v_balance > 0.005 then
    raise exception 'This order has an outstanding balance of %; move it to Branch Collect instead', v_balance;
  end if;

  update public.orders
  set status = 'completed', completed_at = now(), paid_at = coalesce(paid_at, now())
  where id = p_order_id;

  insert into public.order_status_history (order_id, from_status, to_status, changed_by, notes)
  values (p_order_id, rec.status, 'completed', auth.uid(), 'Completed · fully paid');
  return p_order_id;
end;
$$;

grant execute on function public.mark_order_completed(uuid) to authenticated;

-- ------------------------------------------------------------
-- SHIPPED → BRANCH COLLECT (outstanding balance only)
-- ------------------------------------------------------------
create or replace function public.mark_order_branch_collect(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.orders%rowtype;
  v_balance numeric;
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized to update this order' using errcode = '42501';
  end if;

  select * into rec from public.orders where id = p_order_id and archived_at is null for update;
  if not found then
    raise exception 'Order % not found', p_order_id;
  end if;
  if rec.status::text = 'branch_collect' then
    return p_order_id;
  end if;
  if rec.status::text <> 'shipped' then
    raise exception 'Only shipped orders can be moved to Branch Collect';
  end if;

  v_balance := public.order_balance(p_order_id);
  if v_balance <= 0.005 then
    raise exception 'This order is fully paid; mark it as Completed instead';
  end if;

  -- booking_reference and tracking_number are kept as they are.
  update public.orders
  set status = 'branch_collect', branch_collect_at = now(), delivery_status = 'branch_collect'
  where id = p_order_id;

  insert into public.order_status_history (order_id, from_status, to_status, changed_by, notes)
  values (p_order_id, rec.status, 'branch_collect', auth.uid(), format('Branch Collect · balance to collect %s', v_balance));
  return p_order_id;
end;
$$;

grant execute on function public.mark_order_branch_collect(uuid) to authenticated;

-- ------------------------------------------------------------
-- BRANCH COLLECT → CLAIMED (shown on Completed)
-- p_collected_amount must equal the remaining balance; it is recorded as a
-- COD balance payment so the books show how the order was settled.
-- ------------------------------------------------------------
create or replace function public.claim_branch_collect_order(
  p_order_id uuid,
  p_collected_amount numeric,
  p_reference_number text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.orders%rowtype;
  v_balance numeric;
  v_collected numeric := round(coalesce(p_collected_amount, -1), 2);
begin
  if not public.can_edit_orders() then
    raise exception 'Not authorized to claim orders' using errcode = '42501';
  end if;

  select * into rec from public.orders where id = p_order_id and archived_at is null for update;
  if not found then
    raise exception 'Order % not found', p_order_id;
  end if;
  if rec.status::text = 'claimed' then
    return p_order_id; -- repeated submit
  end if;
  if rec.status::text <> 'branch_collect' then
    raise exception 'Only Branch Collect orders can be marked as claimed';
  end if;

  v_balance := greatest(public.order_balance(p_order_id), 0);
  if v_collected <> round(v_balance, 2) then
    raise exception 'The collected amount must equal the remaining balance of %', v_balance;
  end if;

  if v_balance > 0 then
    insert into public.order_payments (order_id, kind, amount, payment_method, reference_number, notes, recorded_by, created_at)
    values (p_order_id, 'balance', v_balance, 'COD', nullif(btrim(coalesce(p_reference_number, '')), ''),
            'Collected at branch when the parcel was claimed', auth.uid(), now());
  end if;

  update public.orders
  set status = 'claimed', claimed_at = now(), paid_at = coalesce(paid_at, now())
  where id = p_order_id;

  insert into public.order_status_history (order_id, from_status, to_status, changed_by, notes)
  values (p_order_id, rec.status, 'claimed', auth.uid(),
          case when v_balance > 0 then format('Claimed at branch · COD collected %s', v_balance)
               else 'Claimed at branch · nothing left to collect' end);
  return p_order_id;
end;
$$;

grant execute on function public.claim_branch_collect_order(uuid, numeric, text) to authenticated;

-- The old claim shortcut (Shipped → Claimed) is closed.
create or replace function public.mark_order_claimed(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.order_balance(p_order_id) > 0.005 then
    raise exception 'Collect the remaining balance before claiming; use the Branch Collect page';
  end if;
  return public.claim_branch_collect_order(p_order_id, 0, null);
end;
$$;

-- ------------------------------------------------------------
-- Tracking number corrections also on the new stages
-- ------------------------------------------------------------
create or replace function public.set_order_tracking_number(p_order_id uuid, p_tracking_number text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.orders%rowtype;
  v_tracking text := nullif(btrim(coalesce(p_tracking_number, '')), '');
begin
  if not public.is_staff_or_admin() then
    raise exception 'Not authorized to update tracking numbers' using errcode = '42501';
  end if;
  if v_tracking is not null and length(v_tracking) > 100 then
    raise exception 'Tracking number must be 100 characters or fewer';
  end if;

  select * into rec from public.orders where id = p_order_id and archived_at is null for update;
  if not found then
    raise exception 'Order % not found', p_order_id;
  end if;
  if rec.status::text not in ('booked', 'shipped', 'branch_collect', 'claimed', 'completed', 'rto') then
    raise exception 'Tracking numbers can only be set on booked or shipped orders';
  end if;
  if v_tracking is null and rec.status::text in ('shipped', 'branch_collect', 'claimed', 'completed') then
    raise exception 'A shipped order must keep its tracking number';
  end if;

  update public.orders set tracking_number = v_tracking where id = p_order_id;
  insert into public.order_status_history (order_id, from_status, to_status, changed_by, notes)
  values (p_order_id, rec.status, rec.status, auth.uid(),
          format('Tracking no. changed from %s to %s', coalesce(rec.tracking_number, '—'), coalesce(v_tracking, '—')));
  return p_order_id;
end;
$$;

-- ------------------------------------------------------------
-- Backfill: shipped orders labelled Branch Collect become that stage.
-- ------------------------------------------------------------
with moved as (
  update public.orders o
  set status = 'branch_collect',
      branch_collect_at = coalesce(o.branch_collect_at, o.updated_at, now())
  where o.status::text = 'shipped' and o.delivery_status = 'branch_collect' and o.archived_at is null
  returning o.id
)
insert into public.order_status_history (order_id, from_status, to_status, changed_by, notes)
select id, 'shipped', 'branch_collect', null, 'Moved to the Branch Collect stage (migration 0036; was labelled Branch Collect)'
from moved;

notify pgrst, 'reload schema';
