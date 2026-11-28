-- ============================================================
-- reset_business_data.sql
--
-- PERMANENTLY DELETES the order data (Reserved, Paid, Booked, Shipped,
-- Branch Collect, Completed/Claimed, Cancelled, RTO — every order, archived
-- ones included), plus all customers and products.
-- This is NOT a migration. Run it by hand in the Supabase SQL Editor, only on
-- the project you want to clean. There is no undo: take a backup first
-- (Dashboard → Database → Backups).
--
-- DELETED (every row):
--   orders and everything belonging to them:
--     order_items, order_payments, payment_evidence (metadata),
--     order_status_history, collections, sold_moissanite rows of an order
--   customers
--   products
--
-- KEPT:
--   user accounts and roles (auth.users, public.profiles)
--   categories
--   commissions (their link to a deleted order is cleared automatically)
--   moissanite_skus, and sold_moissanite rows that are not tied to an order
--   all tables, columns, functions, RLS policies, and migrations
--
-- Proof-of-payment IMAGES are files in Storage, not table rows. Supabase does
-- not allow deleting them with SQL; empty them in the Dashboard:
--   Storage → payment-evidence → select all → Delete.
-- ============================================================

-- 1) Preview: rows that will be deleted / kept.
select 'orders (all stages)' as data, count(*) as rows_to_delete from public.orders
union all select 'order_items', count(*) from public.order_items
union all select 'order_payments', count(*) from public.order_payments
union all select 'payment_evidence', count(*) from public.payment_evidence
union all select 'order_status_history', count(*) from public.order_status_history
union all select 'collections', count(*) from public.collections
union all select 'sold_moissanite (of orders)', count(*) from public.sold_moissanite where order_id is not null
union all select 'customers', count(*) from public.customers
union all select 'products', count(*) from public.products;

-- 2) Delete in one transaction (all or nothing), children before parents.
begin;

delete from public.payment_evidence;
delete from public.order_payments;
delete from public.order_status_history;
delete from public.collections;
delete from public.sold_moissanite where order_id is not null;
delete from public.order_items;
delete from public.orders;      -- commissions.related_order_id is set to null (kept)
delete from public.customers;
delete from public.products;

commit;

-- 3) Check: deleted data is 0; kept data is still there.
select 'orders' as data, count(*) as rows_now from public.orders
union all select 'order_items', count(*) from public.order_items
union all select 'order_payments', count(*) from public.order_payments
union all select 'customers', count(*) from public.customers
union all select 'products', count(*) from public.products
union all select 'categories (kept)', count(*) from public.categories
union all select 'commissions (kept)', count(*) from public.commissions
union all select 'moissanite_skus (kept)', count(*) from public.moissanite_skus
union all select 'user accounts (kept)', count(*) from public.profiles;
