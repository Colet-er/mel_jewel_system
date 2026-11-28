import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { allocatePayment, combinedBalance } from "@/lib/utils/payment-allocation";

const entries = [
  { id: "a", balance: 500 },
  { id: "b", balance: 800 },
  { id: "c", balance: 0 },
  { id: "d", balance: 750 },
];

describe("combined invoice payment split (mirrors record_group_payment)", () => {
  it("pays the oldest entries first, each up to its own balance", () => {
    expect(allocatePayment(entries, 1500)).toEqual([
      { id: "a", amount: 500, balanceAfter: 0 },
      { id: "b", amount: 800, balanceAfter: 0 },
      { id: "d", amount: 200, balanceAfter: 550 },
    ]);
  });

  it("skips fully paid entries and stops when the amount runs out", () => {
    expect(allocatePayment(entries, 300)).toEqual([{ id: "a", amount: 300, balanceAfter: 200 }]);
    expect(allocatePayment(entries, 0)).toEqual([]);
  });

  it("never allocates more than the combined balance and keeps centavos exact", () => {
    const shares = allocatePayment(entries, 99999);
    expect(shares.reduce((sum, s) => sum + s.amount, 0)).toBe(combinedBalance(entries));
    expect(allocatePayment([{ id: "x", balance: 0.1 }, { id: "y", balance: 0.2 }], 0.3)).toEqual([
      { id: "x", amount: 0.1, balanceAfter: 0 },
      { id: "y", amount: 0.2, balanceAfter: 0 },
    ]);
    expect(combinedBalance(entries)).toBe(2050);
  });
});

describe("combined payment wiring", () => {
  const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");

  it("every Record Payment button uses the combined-invoice form", () => {
    const form = read("components", "orders", "payment-form.tsx");
    expect(form).toContain("recordInvoicePayment(reservation.id");
    expect(form).toContain("loadPaymentGroup(reservation.id)");
    for (const file of ["invoice-view.tsx", "order-summary-card.tsx", "status-manage-menu.tsx", "reserved-items-view.tsx"]) {
      expect(read("components", "orders", file), file).toContain("<PaymentFormModal");
    }
    // The old per-entry picker on the invoice is gone.
    expect(read("components", "orders", "invoice-view.tsx")).not.toContain("EntryPicker");
  });

  it("the server works out the invoice entries itself (not from the browser)", () => {
    const actions = read("app", "(dashboard)", "orders", "payment-group-actions.ts");
    expect(actions).toContain("await loadGroupEntries(orderId)");
    expect(actions).toContain('supabase.rpc("record_group_payment"');
  });

  it("the database splits one payment atomically for one customer", () => {
    const sql = read("supabase", "migrations", "0037_combined_invoice_payment.sql");
    expect(sql).toContain("if not public.is_staff_or_admin() then");
    expect(sql).toContain("order by o.created_at, o.order_number");
    expect(sql).toContain("v_share := least(v_left, v_balance);");
    expect(sql).toContain("public.record_order_payment(v_order.id, v_share");
    expect(sql).toContain("A combined payment must be for one customer");
    expect(sql).toContain("combined remaining balance");
    expect(sql).not.toMatch(/delete from|drop /i);
  });
});
