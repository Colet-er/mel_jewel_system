import { describe, expect, it } from "vitest";
import { normalizeOrderItems, prependItem } from "@/lib/utils/order-items";
import { getPaymentPosition, getPaymentStatus, statusesMatchingTerm } from "@/lib/utils/payment-status";
import { lineTotal, validateOrderItemEdit } from "@/lib/utils/order-edit-validation";
import { buildCustomerSearchFilter, phonePattern, sanitizeSearchTerm } from "@/lib/utils/customer-search";
import { manilaDayRange, manilaToday, parseDayParam } from "@/lib/utils/date-filter";
import { getShippingDetails } from "@/lib/utils/invoice";

describe("order items", () => {
  it("adds new items at the top, keeping the others in order", () => {
    expect(prependItem(["a", "b"], "new")).toEqual(["new", "a", "b"]);
  });

  it("orders lines by sort_order and keeps fetch order for ties/legacy rows", () => {
    const items = normalizeOrderItems([
      { id: "c", sort_order: 2 },
      { id: "x" },
      { id: "a", sort_order: 0 },
      { id: "b", sort_order: 1 },
    ]);
    expect(items.map((item) => item.id)).toEqual(["a", "b", "c", "x"]);
  });

  it("shows each line's saved description/code even if the product was renamed", () => {
    const [line, legacy] = normalizeOrderItems([
      { id: "1", sort_order: 0, item_name: "Moissanite Ring", item_code: "A1", product: { name: "Renamed", sku: "A3", cost: 5 } },
      { id: "2", sort_order: 1, item_name: null, product: { name: "Old Product", sku: "Z1" } },
    ]);
    expect(line.product).toEqual({ name: "Moissanite Ring", sku: "A1", cost: 5 });
    expect(legacy.product).toEqual({ name: "Old Product", sku: "Z1" });
  });

  it("treats a line saved without a code as having no code", () => {
    const [line] = normalizeOrderItems([{ id: "1", item_name: "Ring", item_code: null, product: { name: "Ring", sku: "OTHER" } }]);
    expect(line.product?.sku).toBeNull();
  });
});

describe("payment status", () => {
  it("labels orders by money only", () => {
    expect(getPaymentStatus(1000, 1000)).toBe("fully_paid");
    expect(getPaymentStatus(1000, 1000.004)).toBe("fully_paid");
    expect(getPaymentStatus(1000, 500)).toBe("paid_with_balance");
    expect(getPaymentStatus(1000, 0)).toBe("unpaid");
    expect(getPaymentStatus(0, 0)).toBe("unpaid");
  });

  it("does not subtract the discount twice (total_amount is already net)", () => {
    // items 1,200 − discount 200 = total_amount 1,000; + shipping 100 = 1,100
    const money = getPaymentPosition({ total_amount: 1000, shipping_fee: 100, payments: [{ amount: 600 }] });
    expect(money).toEqual({ grandTotal: 1100, totalPaid: 600, balance: 500, status: "paid_with_balance" });
  });

  it("maps search terms to statuses", () => {
    expect(statusesMatchingTerm("fully paid")).toEqual(["paid"]);
    expect(statusesMatchingTerm("with balance")).toEqual(["reserved"]);
    expect(statusesMatchingTerm("shipped")).toEqual(["shipped"]);
    expect(statusesMatchingTerm("ri")).toEqual([]);
    expect(statusesMatchingTerm("Maria")).toEqual([]);
  });
});

describe("order item edit validation", () => {
  const valid = { itemCode: "TEST", itemName: "Moissanite rings", quantity: 2, unitPrice: 250 };
  it("accepts a valid line and computes its total", () => {
    expect(validateOrderItemEdit(valid)).toBeNull();
    expect(lineTotal(3, 333.33)).toBe(999.99);
    expect(lineTotal(2, 250)).toBe(500);
  });
  it("rejects bad values", () => {
    expect(validateOrderItemEdit({ ...valid, itemName: " " })).toMatch(/required/);
    expect(validateOrderItemEdit({ ...valid, itemName: "<b>" })).toMatch(/cannot contain/);
    expect(validateOrderItemEdit({ ...valid, quantity: 0 })).toMatch(/at least 1/);
    expect(validateOrderItemEdit({ ...valid, quantity: 1.5 })).toMatch(/whole number/);
    expect(validateOrderItemEdit({ ...valid, unitPrice: -1 })).toMatch(/negative/);
    expect(validateOrderItemEdit({ ...valid, unitPrice: Number.NaN })).toMatch(/negative/);
  });
});

describe("customer search", () => {
  it("removes characters that break the PostgREST filter (commas in addresses)", () => {
    expect(sanitizeSearchTerm("425 Constabulary Road, Veterans (Village)")).toBe("425 Constabulary Road Veterans Village");
    const filter = buildCustomerSearchFilter("Road, Veterans");
    expect(filter).toBe(
      "name.ilike.%Road Veterans%,fb_name.ilike.%Road Veterans%,phone.ilike.%Road Veterans%,address.ilike.%Road Veterans%"
    );
  });

  it("matches phone numbers regardless of formatting and 0 / +63 prefix", () => {
    expect(phonePattern("0923 645-8766")).toBe("%9%2%3%6%4%5%8%7%6%6%");
    expect(phonePattern("+63 923 645 8766")).toBe("%9%2%3%6%4%5%8%7%6%6%");
    expect(buildCustomerSearchFilter("09236458766")).toContain("phone.ilike.%9%2%3%6%4%5%8%7%6%6%");
    // Words with a number do not get the loose phone pattern.
    expect(buildCustomerSearchFilter("Unit 5432")).not.toContain("%5%4%3%2%");
    expect(buildCustomerSearchFilter("  ")).toBeNull();
  });
});

describe("date filter", () => {
  it("accepts only real calendar days", () => {
    expect(parseDayParam("2026-11-14")).toBe("2026-11-14");
    expect(parseDayParam("2026-02-30")).toBeNull();
    expect(parseDayParam("14/11/2026")).toBeNull();
    expect(parseDayParam(undefined)).toBeNull();
  });

  it("uses Manila day boundaries", () => {
    expect(manilaDayRange("2026-11-14")).toEqual({
      start: "2026-11-13T16:00:00.000Z",
      end: "2026-11-14T16:00:00.000Z",
    });
    expect(manilaToday(new Date("2026-11-13T17:00:00Z"))).toBe("2026-11-14");
  });
});

describe("shipping details", () => {
  it("returns recorded values and null for missing ones", () => {
    expect(getShippingDetails({ name: "Jam Testname", phone: " 09236458766 ", address: "" })).toEqual({
      name: "Jam Testname",
      phone: "09236458766",
      address: null,
    });
    expect(getShippingDetails({ name: "Guest Customer" }).name).toBeNull();
    expect(getShippingDetails(null)).toEqual({ name: null, phone: null, address: null });
  });
});
