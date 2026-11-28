-- ============================================================
-- Migration: 0035_completed_branch_collect_statuses.sql
--
-- New lifecycle stages and the booking reference field. Kept separate from
-- 0036 because new enum values must be committed before functions or
-- updates use them.
--
--   shipped --(fully paid)----> completed
--   shipped --(balance due)---> branch_collect --(claimed + COD collected)--> claimed
--
-- Columns (all nullable, nothing is backfilled here):
--   orders.booking_reference  Reference from the LBC booking system (entered on BOOK)
--   orders.branch_collect_at  When the order moved to Branch Collect
--   orders.completed_at       When a fully paid shipped order was marked Completed
-- tracking_number (0028) and claim_code (0031) stay separate fields.
-- Safe to re-run.
-- ============================================================

do $$
declare
  v_value text;
begin
  if exists (select 1 from pg_type where typname = 'order_status') then
    foreach v_value in array array['branch_collect', 'completed'] loop
      if not exists (
        select 1 from pg_enum
        where enumlabel = v_value
          and enumtypid = (select oid from pg_type where typname = 'order_status')
      ) then
        execute format('alter type public.order_status add value %L', v_value);
      end if;
    end loop;
  end if;
end $$;

-- Legacy text-status installs: widen the check constraint.
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'orders_status_check' and conrelid = 'public.orders'::regclass
  ) then
    alter table public.orders drop constraint orders_status_check;
    alter table public.orders
      add constraint orders_status_check
      check (status::text in ('reserved', 'paid', 'booked', 'shipped', 'branch_collect', 'claimed', 'completed', 'cancelled', 'rto'))
      not valid;
    alter table public.orders validate constraint orders_status_check;
  end if;
end $$;

alter table public.orders add column if not exists booking_reference text;
alter table public.orders add column if not exists branch_collect_at timestamptz;
alter table public.orders add column if not exists completed_at timestamptz;

comment on column public.orders.booking_reference is 'Booking reference number from the LBC booking system. Not the tracking number or claim code.';
comment on column public.orders.branch_collect_at is 'When the shipped order (with a balance due) moved to Branch Collect.';
comment on column public.orders.completed_at is 'When the fully paid shipped order was marked Completed.';

create index if not exists idx_orders_booking_reference on public.orders (booking_reference) where booking_reference is not null;
