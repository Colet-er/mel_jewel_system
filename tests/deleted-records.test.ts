import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Order } from "@/types";
import { buildInvoiceGroup } from "@/lib/utils/invoice-group";
import { bookingCompanions, canBook } from "@/lib/utils/workflow";

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");

function order(id: string, extra: Partial<Order> = {}): Order {
  return {
    id,
    order_number: id,
    status: "paid",
    customer_id: null,
    total_amount: 500,
    notes: null,
    reserved_until: null,
    paid_at: null,
    archived_at: null,
    created_at: "2026-11-28T00:00:00Z",
    updated_at: "2026-11-28T00:00:00Z",
    customer: { name: "Jam", fb_name: "Jam Test" },
    items: [],
    payments: [],
    ...extra,
  };
}

describe("deleted (archived) orders never join active orders", () => {
  const active = order("a");
  const deleted = order("d", { archived_at: "2026-11-28T05:00:00Z" });

  it("are left off the combined invoice and its totals", () => {
    const group = buildInvoiceGroup(active, [active, deleted]);
    expect(group.entries.map((e) => e.id)).toEqual(["a"]);
    expect(Number(group.combined.total_amount)).toBe(500);
  });

  it("are never offered for booking together with active entries", () => {
    expect(canBook(deleted)).toBe(false);
    expect(bookingCompanions(active, [active, deleted])).toEqual([]);
  });

  it("every order list and lookup filters out deleted orders", () => {
    const queries = read("lib", "supabase", "queries.ts");
    // fetchOrders, pending downpayments, status counts (x2), fetchOrderById, invoice group.
    expect((queries.match(/\.is\("archived_at", null\)/g) ?? []).length).toBeGreaterThanOrEqual(6);
    expect(read("components", "orders", "reservation-form.tsx")).toContain('.is("archived_at", null)');
  });
});

describe("0038: deleted records stay deleted", () => {
  const sql = read("supabase", "migrations", "0038_deleted_records_stay_deleted.sql");

  it("a re-import does not re-create an entry whose order was deleted", () => {
    const fn = sql.slice(sql.indexOf("create function public.import_reservation("), sql.indexOf("create function public.find_imported_orders("));
    expect(fn).toContain("order by (o.archived_at is null) desc, o.created_at");
    expect(fn).not.toMatch(/where o\.import_key = v_key and o\.archived_at is null/);
    expect(fn).toContain("v_existing.archived_at is not null");
    expect(sql).toContain("returns table(import_key text, order_id uuid, order_number text, created_at timestamptz, deleted boolean)");
  });

  it("new order lines only link to active, non-deleted products", () => {
    const fn = sql.slice(sql.indexOf("create or replace function public.resolve_order_item_product("));
    expect(fn).toContain("lower(btrim(p.sku)) = lower(v_code) and p.is_active and not p.is_archived");
    expect(fn).not.toContain("order by (p.is_active and not p.is_archived) desc");
    expect(fn).not.toMatch(/is_archived\s*=\s*false/);
    expect(sql).not.toMatch(/update public\.(orders|products|customers)[\s\S]*?archived_at\s*=\s*null/i);
  });

  it("the import UI says when an entry was skipped because it was deleted", () => {
    const ui = read("components", "orders", "import-reservations-button.tsx");
    expect(ui).toContain("was deleted; not added back");
    expect(ui).toContain("Add it back as a new order");
  });
});
