import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Order, OrderPayment, OrderStatus } from "@/types";
import { classifySettlement, itemEntryCount } from "@/lib/utils/settlement";
import { bookingCompanions, canBook, canShip, nextShippedStage, shippingCompanions } from "@/lib/utils/workflow";
import { NAV_GROUPS } from "@/lib/utils/navigation";

let seq = 0;
function order(extra: Partial<Order> = {}): Order {
  seq += 1;
  return {
    id: `o-${seq}`,
    order_number: `2026-1128${String(seq).padStart(2, "0")}`,
    status: "shipped" as OrderStatus,
    customer_id: null,
    total_amount: 1000,
    shipping_fee: 0,
    discount: 0,
    notes: null,
    reserved_until: null,
    paid_at: null,
    archived_at: null,
    created_at: "2026-11-28T01:00:00Z",
    updated_at: "2026-11-28T01:00:00Z",
    customer: { name: "Jam Testname", fb_name: "Jam Test" },
    items: [{ id: `i-${seq}`, quantity: 1, unit_price: 1000, line_total: 1000, product: { name: "Ring", sku: "R1", cost: 0 } }],
    payments: [],
    ...extra,
  };
}

const pay = (amount: number, method: string, created_at = "2026-11-28T02:00:00Z"): OrderPayment => ({
  id: `p-${amount}-${method}-${created_at}`,
  order_id: "x",
  kind: "balance",
  amount,
  payment_method: method,
  reference_number: null,
  notes: null,
  recorded_by: null,
  created_at,
});

describe("Completed page: payment classification from the actual payment records", () => {
  it("FULLY PAID when everything was paid before completion, with no COD collection", () => {
    expect(classifySettlement(order({ status: "completed", payments: [pay(1000, "GCash")] }))).toBe("fully_paid");
  });

  it("COD when the balance was collected at the branch (COD payment)", () => {
    const claimed = order({
      status: "claimed",
      branch_collect_at: "2026-11-29T00:00:00Z",
      payments: [pay(300, "GCash", "2026-11-28T00:00:00Z"), pay(700, "COD", "2026-11-30T00:00:00Z")],
    });
    expect(classifySettlement(claimed)).toBe("cod");
  });

  it("COD when the final payment was recorded after the order went to Branch Collect, whatever the method", () => {
    const claimed = order({
      status: "claimed",
      branch_collect_at: "2026-11-29T00:00:00Z",
      payments: [pay(300, "GCash", "2026-11-28T00:00:00Z"), pay(700, "Cash", "2026-11-30T00:00:00Z")],
    });
    expect(classifySettlement(claimed)).toBe("cod");
  });

  it("does not call a claimed order COD just because it was claimed", () => {
    const claimed = order({ status: "claimed", payments: [pay(1000, "Bank Transfer", "2026-11-20T00:00:00Z")] });
    expect(classifySettlement(claimed)).toBe("fully_paid");
  });

  it("never shows an unpaid balance as paid (legacy claimed orders)", () => {
    expect(classifySettlement(order({ status: "claimed", payments: [pay(400, "GCash")] }))).toBe("with_balance");
  });

  it("ignores ₱0 COD entries", () => {
    expect(classifySettlement(order({ status: "completed", payments: [pay(0, "COD"), pay(1000, "GCash")] }))).toBe("fully_paid");
  });
});

describe("Booked page: number of items", () => {
  it("counts individual entries, so 50 identical items count as 50", () => {
    const items = Array.from({ length: 50 }, (_, i) => ({
      id: `line-${i}`,
      quantity: 1,
      unit_price: 100,
      line_total: 100,
      product: { name: "Moissanite Ring", sku: null, cost: 0 },
    }));
    expect(itemEntryCount(order({ items }))).toBe(50);
    expect(itemEntryCount(order({ items: [] }))).toBe(0);
  });
});

describe("workflow eligibility", () => {
  it("books paid, RTO, and reservations with a payment only", () => {
    expect(canBook(order({ status: "paid" }))).toBe(true);
    expect(canBook(order({ status: "rto" }))).toBe(true);
    expect(canBook(order({ status: "reserved", payments: [pay(100, "GCash")] }))).toBe(true);
    expect(canBook(order({ status: "reserved" }))).toBe(false);
    expect(canBook(order({ status: "shipped" }))).toBe(false);
    expect(canShip(order({ status: "booked" }))).toBe(true);
    expect(canShip(order({ status: "paid" }))).toBe(false);
  });

  it("shipped orders go to Completed only when fully paid, otherwise to Branch Collect", () => {
    expect(nextShippedStage(order({ payments: [pay(1000, "GCash")] }))).toBe("completed");
    expect(nextShippedStage(order({ payments: [pay(400, "GCash")] }))).toBe("branch_collect");
    expect(nextShippedStage(order({ status: "booked" }))).toBeNull();
  });

  it("offers the same customer's bookable entries for one LBC booking, never another customer's", () => {
    const primary = order({ status: "paid" });
    const sibling = order({ status: "reserved", payments: [pay(100, "GCash")] });
    const unpaid = order({ status: "reserved" });
    const other = order({ status: "paid", customer: { name: "X", fb_name: "Jam Tester" } });
    const rto = order({ status: "rto" });
    expect(bookingCompanions(primary, [primary, sibling, unpaid, other, rto]).map((e) => e.id)).toEqual([sibling.id]);
  });

  it("offers only booked entries with the same booking ref when shipping", () => {
    const primary = order({ status: "booked", booking_reference: "LBC1" });
    const same = order({ status: "booked", booking_reference: " lbc1 " });
    const different = order({ status: "booked", booking_reference: "LBC2" });
    const shipped = order({ status: "shipped", booking_reference: "LBC1" });
    expect(shippingCompanions(primary, [primary, same, different, shipped]).map((e) => e.id)).toEqual([same.id]);
    expect(shippingCompanions(order({ status: "booked" }), [same])).toEqual([]);
  });
});

describe("pages and navigation", () => {
  const items = NAV_GROUPS.flatMap((group) => group.items);
  it("renames Booking to Booked and Claimed to Completed", () => {
    expect(items.find((i) => i.href === "/orders/booking")?.label).toBe("Booked");
    expect(items.find((i) => i.href === "/orders/completed")?.label).toBe("Completed");
    expect(items.some((i) => i.label === "Booking" || i.label === "Claimed")).toBe(false);
  });

  it("the Paid page menu has no Book Order; the Shipped menu has no direct Claim", () => {
    const menu = readFileSync(join(process.cwd(), "components", "orders", "status-manage-menu.tsx"), "utf8");
    expect(menu).not.toMatch(/>\s*Book Order\s*</);
    expect(menu).not.toContain("Claim Order");
  });

  it("the Shipped table shows Booking Ref No. and no Item or Details column", () => {
    const view = readFileSync(join(process.cwd(), "components", "orders", "status-orders-view.tsx"), "utf8");
    const shipped = view.slice(view.indexOf('if (kind === "shipped") {'), view.indexOf('if (kind === "booked") {'));
    expect(shipped).toContain("bookingRefColumn");
    expect(shipped).toContain("trackingColumn");
    expect(shipped).not.toContain("itemColumn");
    expect(shipped).not.toContain("details");
    const booked = view.slice(view.indexOf('if (kind === "booked") {'), view.indexOf('if (kind === "branch_collect") {'));
    expect(booked).toContain("itemCountColumn");
    expect(booked).not.toContain("itemColumn,");
    expect(view).toContain('header: "Number of Items"');
  });
});

describe("0035/0036 migration contract", () => {
  const m35 = readFileSync(join(process.cwd(), "supabase", "migrations", "0035_completed_branch_collect_statuses.sql"), "utf8");
  const m36 = readFileSync(join(process.cwd(), "supabase", "migrations", "0036_booking_shipping_workflow.sql"), "utf8");
  const fn = (name: string) => {
    const start = m36.indexOf(`create or replace function public.${name}(`);
    expect(start, name).toBeGreaterThan(-1);
    return m36.slice(start, m36.indexOf("$$;", m36.indexOf("$$", start) + 2));
  };

  it("keeps booking reference, tracking number, and claim code in separate fields", () => {
    expect(m35).toContain("add column if not exists booking_reference text");
    expect(m35).not.toMatch(/drop column|drop table/i);
    expect(fn("book_order")).toContain("booking_reference = v_ref");
    expect(fn("book_order")).not.toMatch(/tracking_number = v_ref|claim_code/);
    expect(fn("ship_order")).toContain("tracking_number = v_tracking");
    expect(fn("ship_order")).not.toMatch(/booking_reference\s*=/);
  });

  it("enforces each transition and its requirement in the database", () => {
    expect(fn("book_order")).toContain("Booking reference number is required");
    expect(fn("ship_order")).toContain("Tracking number is required");
    expect(fn("ship_order")).toContain("rec.status::text <> 'booked'");
    expect(fn("mark_order_completed")).toContain("move it to Branch Collect instead");
    expect(fn("mark_order_branch_collect")).toContain("mark it as Completed instead");
    expect(fn("claim_branch_collect_order")).toContain("rec.status::text <> 'branch_collect'");
    expect(fn("claim_branch_collect_order")).toContain("'balance', v_balance, 'COD'");
    expect(fn("mark_order_booked")).toContain("raise exception 'Booking reference number is required'");
    expect(fn("mark_order_claimed")).toContain("Collect the remaining balance before claiming");
  });

  it("writes status history for every transition", () => {
    for (const name of ["book_order", "ship_order", "mark_order_completed", "mark_order_branch_collect", "claim_branch_collect_order"]) {
      expect(fn(name)).toContain("insert into public.order_status_history");
    }
  });
});

describe("Paid page: Book Selected", () => {
  const view = readFileSync(join(process.cwd(), "components", "orders", "status-orders-view.tsx"), "utf8");
  const bar = readFileSync(join(process.cwd(), "components", "orders", "bulk-selection.tsx"), "utf8");
  const dialogs = readFileSync(join(process.cwd(), "components", "orders", "workflow-dialogs.tsx"), "utf8");

  it("sits next to Cancel Selected on the Paid page only", () => {
    expect(view).toContain('paid: ["book", "cancel"]');
    expect(view).toContain('booked: ["cancel"]');
    expect(bar).toContain('label: "Book Selected"');
  });

  it("asks for a Booking Reference Number for every customer and books through bookOrders", () => {
    expect(dialogs).toContain("export function BulkBookingDialog");
    expect(dialogs).toContain("Enter the Booking Reference Number for");
    expect(dialogs).toContain("await bookOrders(group.entries.map((entry) => entry.id), refs[group.key])");
    expect(dialogs).toContain("disabled={isPending || missing.length > 0}");
  });
});

describe("after booking from View Order", () => {
  const card = readFileSync(join(process.cwd(), "components", "orders", "order-summary-card.tsx"), "utf8");
  const dialogs = readFileSync(join(process.cwd(), "components", "orders", "workflow-dialogs.tsx"), "utf8");
  const view = readFileSync(join(process.cwd(), "components", "orders", "status-orders-view.tsx"), "utf8");

  it("returns to the Paid page (RTO re-bookings return to RTO) and shows the result there", () => {
    expect(card).toContain('returnTo={order.status === "rto" ? "/orders/rto" : "/orders/paid"}');
    expect(dialogs).toContain("router.push(`${returnTo}?notice=${encodeURIComponent(result.message)}`)");
    expect(view).toContain('typeof params.notice === "string"');
  });

  it("stays on View Order when some entries could not be booked", () => {
    const book = dialogs.slice(dialogs.indexOf("export function BookingDialog"), dialogs.indexOf("export function ShipmentDialog"));
    expect(book.indexOf("if (result.failed.length > 0)")).toBeLessThan(book.indexOf("router.push("));
  });
});
