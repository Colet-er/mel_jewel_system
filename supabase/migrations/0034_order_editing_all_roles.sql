-- ============================================================
-- Migration: 0034_order_editing_all_roles.sql
--
-- Editing orders is allowed for every role (developer, owner, admin, staff,
-- viewer). Before, the editing functions required is_staff_or_admin(), which
-- only admits owner/admin/staff.
--
-- Covered ("editing an existing order"):
--   update_reservation          Edit reservation form
--   update_order_item           View Order: edit an item
--   delete_order_item           View Order: delete an item
--   set_order_downpayment       View Order: edit the downpayment
--   update_order_payment        Edit a recorded payment (0027)
--   delete_order_payment        Delete a recorded payment (0027)
--   set_order_reservation_type  Change Regular / COD / Pasabuy (new, replaces
--                               the app's direct table update)
--   mark_order_paid             Called by update_reservation when an edit
--                               settles the balance; it only finalises when the
--                               payment ledger already covers the total.
--
-- Not changed: creating/importing reservations, recording new payments,
-- cancelling, archiving, booking, shipping, claiming, RTO, customers,
-- products, commissions, and all table RLS policies.
--
-- Requires 0027 and 0033. Safe to re-run.
-- ============================================================

-- Any signed-in user who has a profile role.
create or replace function public.can_edit_orders()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and public.current_user_role() is not null;
$$;

revoke execute on function public.can_edit_orders() from public, anon;
grant execute on function public.can_edit_orders() to authenticated;

-- Order type change as an RPC (the old direct UPDATE was limited by the
-- staff-only RLS policy on orders).
create or replace function public.set_order_reservation_type(p_order_id uuid, p_type text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := lower(btrim(coalesce(p_type, '')));
begin
  if not public.can_edit_orders() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_type not in ('regular', 'cod', 'pasabuy', 'pasabuy_cod') then
    raise exception 'Invalid reservation type';
  end if;

  update public.orders set reservation_type = v_type, updated_at = now()
  where id = p_order_id and archived_at is null;
  if not found then
    raise exception 'Order not found';
  end if;
  return p_order_id;
end $$;

grant execute on function public.set_order_reservation_type(uuid, text) to authenticated;

-- Swap the permission check inside the existing editing functions without
-- copying their bodies: each definition is re-created with
-- is_staff_or_admin() replaced by can_edit_orders(). Everything else
-- (validation, locking, recalculation, audit notes) stays exactly as is.
do $$
declare
  v_fn regprocedure;
  v_def text;
  v_patched text;
begin
  foreach v_fn in array array[
    'public.update_reservation(uuid, text, text, text, text, text, text, text, integer, numeric, numeric, numeric, numeric, text, text, jsonb)'::regprocedure,
    'public.update_order_item(uuid, text, text, integer, numeric)'::regprocedure,
    'public.delete_order_item(uuid)'::regprocedure,
    'public.set_order_downpayment(uuid, numeric, text)'::regprocedure,
    'public.update_order_payment(uuid, numeric, text, text, text)'::regprocedure,
    'public.delete_order_payment(uuid)'::regprocedure,
    'public.mark_order_paid(uuid)'::regprocedure
  ] loop
    v_def := pg_get_functiondef(v_fn);
    if position('public.can_edit_orders()' in v_def) > 0 then
      continue; -- already patched (re-run)
    end if;
    v_patched := replace(v_def, 'public.is_staff_or_admin()', 'public.can_edit_orders()');
    if v_patched = v_def then
      raise exception 'No staff/admin check found in %; not changed', v_fn;
    end if;
    execute v_patched;
  end loop;
end $$;

notify pgrst, 'reload schema';
