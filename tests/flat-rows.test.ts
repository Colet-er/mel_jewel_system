import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { flattenOrderItems, markFirstOfOrder, sumOncePerOrder, type FlatItem } from "@/lib/utils/item-rows";
import { getShippingDetails } from "@/lib/utils/invoice";
import { validateCustomerInput } from "@/lib/utils/customer-validation";

interface TestOrder {
  id: string;
  fbName: string;
  date: string;
  dp: number;
  balance: number;
  items: FlatItem[];
}

const item = (name: string, amount: number, code: string | null = null): FlatItem => ({ code, name, quantity: 1, amount });
const order = (id: string, fbName: string, items: FlatItem[], dp = 0, balance = 0): TestOrder => ({
  id,
  fbName,
  date: "2026-11-28",
  dp,
  balance,
  items,
});

describe("ONE ITEM = ONE ROW", () => {
  it("1. one FB Name with 2 different items gives 2 rows, each repeating the FB Name and date", () => {
    const rows = flattenOrderItems(
      [order("o1", "TESTNAME", [item("MOISSANITE NECKLACE", 2000, "CIRCLE"), item("MOISSANITE EARRINGS", 1999.96, "HEART")], 0, 3999.96)],
      (o) => o.items
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.order.fbName, r.order.date, r.item.code, r.item.name, r.item.amount])).toEqual([
      ["TESTNAME", "2026-11-28", "CIRCLE", "MOISSANITE NECKLACE", 2000],
      ["TESTNAME", "2026-11-28", "HEART", "MOISSANITE EARRINGS", 1999.96],
    ]);
    // Both rows point at the same reservation (Manage opens the right order).
    expect(new Set(rows.map((r) => r.order.id))).toEqual(new Set(["o1"]));
  });

  it.each([10, 50])("2–3. one FB Name with %i items gives %i rows", (n) => {
    const items = Array.from({ length: n }, (_, i) => item(`Item ${i + 1}`, 100));
    expect(flattenOrderItems([order("o1", "Jam Test", items)], (o) => o.items)).toHaveLength(n);
  });

  it("4. five identical item names stay five rows", () => {
    const items = Array.from({ length: 5 }, () => item("Moissanite Ring", 500));
    const rows = flattenOrderItems([order("o1", "Jam Test", items)], (o) => o.items);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((r) => r.key)).size).toBe(5);
  });

  it("5. different FB Names with identical item names are separate rows", () => {
    const rows = flattenOrderItems(
      [order("o1", "Ana", [item("Ring", 500)]), order("o2", "Maria", [item("Ring", 500)])],
      (o) => o.items
    );
    expect(rows.map((r) => r.order.fbName)).toEqual(["Ana", "Maria"]);
  });

  it("6. order money is shown and summed once per order, never per item row", () => {
    const orders = [
      order("o1", "TESTNAME", [item("A", 2000), item("B", 1999.96)], 500, 3499.96),
      order("o2", "Ana", [item("C", 300)], 0, 300),
    ];
    const rows = flattenOrderItems(orders, (o) => o.items);
    expect(rows.map((r) => r.firstOfOrder)).toEqual([true, false, true]);
    expect(sumOncePerOrder(rows, (o) => o.balance)).toBe(3799.96);
    expect(sumOncePerOrder(rows, (o) => o.dp)).toBe(500);
    // Item amounts add up per item.
    expect(rows.reduce((sum, r) => sum + r.item.amount, 0)).toBeCloseTo(4299.96, 2);
  });

  it("re-marks the first row of each order after sorting by item", () => {
    const rows = flattenOrderItems([order("o1", "X", [item("B", 1), item("A", 1)])], (o) => o.items);
    const sorted = markFirstOfOrder([...rows].sort((a, b) => a.item.name.localeCompare(b.item.name)));
    expect(sorted.map((r) => [r.item.name, r.firstOfOrder])).toEqual([
      ["A", true],
      ["B", false],
    ]);
  });

  it("no table in the app merges cells across rows", () => {
    const files = (function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : path.endsWith(".tsx") ? [path] : [];
      });
    })(join(process.cwd(), "components")).concat(
      (function walk(dir: string): string[] {
        return readdirSync(dir).flatMap((name) => {
          const path = join(dir, name);
          return statSync(path).isDirectory() ? walk(path) : path.endsWith(".tsx") ? [path] : [];
        });
      })(join(process.cwd(), "app"))
    );
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/rowSpan|spanGroup|groupKey/);
    }
  });
});

describe("recipient name may be blank", () => {
  it("is allowed when an FB Name identifies the customer", () => {
    expect(validateCustomerInput({ name: "", fbName: "Jam Test" })).toBeNull();
    expect(validateCustomerInput({ name: "", fbName: "" })).toMatch(/FB name or a recipient name/);
  });

  it("shows as not provided on the invoice instead of the FB Name", () => {
    expect(getShippingDetails({ name: "", phone: "0917", address: "Addr" }).name).toBeNull();
  });

  it("the database stores it as NULL for new customers with an FB Name (0039)", () => {
    const sql = readFileSync(join(process.cwd(), "supabase", "migrations", "0039_optional_recipient_name.sql"), "utf8");
    expect(sql).toContain("alter table public.customers alter column name drop not null;");
    expect(sql).toContain("coalesce(v_name, case when v_fb is null then 'Guest Customer' end)");
    expect(sql).not.toMatch(/coalesce\(v_name, v_fb/);
  });
});
