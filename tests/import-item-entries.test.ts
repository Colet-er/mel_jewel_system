import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { Order, OrderStatus } from "@/types";
import {
  buildReservationsFromCsv,
  buildReservationsFromRows,
  importFingerprint,
  readImportFile,
} from "@/lib/utils/reservation-import";
import { normalizeOrderItems } from "@/lib/utils/order-items";
import { buildInvoiceGroup, invoiceStage } from "@/lib/utils/invoice-group";
import { buildInvoiceSummary } from "@/lib/utils/invoice";

/**
 * Requirement: every item row is its own entry (order) in the management
 * tables — never merged by FB Name, customer name, or item name. Only the
 * invoice compiles the entries of one FB Name, with each item on its own line.
 */

const HEADER = "FB Name,Item Description,Code,Qty,Unit Price";

const JAM_ROWS = [
  "Jam Test,Moissanite Ring,R001,1,500",
  "Jam Test,Gold Necklace,N001,1,1000",
  "Jam Test,Silver Ring,R002,1,750",
  "Jam Test,Diamond Pendant,P001,1,2000",
  "Jam Test,Moissanite Ring,R003,1,500",
];

describe("import: separate entries", () => {
  it("1. five rows with the same FB Name become five separate entries", () => {
    const { reservations } = buildReservationsFromCsv([HEADER, ...JAM_ROWS].join("\n"));
    expect(reservations).toHaveLength(5);
    expect(reservations.map((r) => [r.fbName, r.input.items?.length, r.input.items?.[0].itemName, r.total])).toEqual([
      ["Jam Test", 1, "Moissanite Ring", 500],
      ["Jam Test", 1, "Gold Necklace", 1000],
      ["Jam Test", 1, "Silver Ring", 750],
      ["Jam Test", 1, "Diamond Pendant", 2000],
      ["Jam Test", 1, "Moissanite Ring", 500],
    ]);
  });

  it("2. identical FB Name and identical item rows stay separate entries with distinct import keys", () => {
    const csv = [HEADER, "Maria,Pearl studs,PS-1,1,300", "Maria,Pearl studs,PS-1,1,300", "Maria,Pearl studs,PS-1,1,300"].join("\n");
    const entries = buildReservationsFromCsv(csv).reservations;
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.occurrence)).toEqual([1, 2, 3]);
    expect(new Set(entries.map((e) => importFingerprint(e.input, e.occurrence))).size).toBe(3);
  });

  it("imports 55 identically named rows as 55 entries, in file order, with their own values", () => {
    const lines = [HEADER];
    for (let i = 1; i <= 55; i++) lines.push(`Jam Test,Moissanite Ring,MR-${i},${(i % 3) + 1},${i % 2 ? 750.5 : 500}`);
    lines.splice(21, 0, "Ana Cruz,Moissanite Ring,,1,500");
    const entries = buildReservationsFromCsv(lines.join("\n")).reservations;
    const jam = entries.filter((e) => e.fbName === "Jam Test");
    expect(jam).toHaveLength(55);
    jam.forEach((entry, i) => {
      expect(entry.errors).toEqual([]);
      expect(entry.input.items).toEqual([
        { itemName: "Moissanite Ring", itemCode: `MR-${i + 1}`, quantity: ((i + 1) % 3) + 1, unitPrice: (i + 1) % 2 ? 750.5 : 500 },
      ]);
    });
    expect(entries.filter((e) => e.fbName === "Ana Cruz")).toHaveLength(1);
  });

  it("keeps same-name entries with different codes, quantities, and prices distinct", () => {
    const csv = [HEADER, "Maria,Ring,A1,1,100", "Maria,Ring,A2,2,100", "Maria,Ring,A1,1,250"].join("\n");
    const items = buildReservationsFromCsv(csv).reservations.map((r) => r.input.items![0]);
    expect(items.map((i) => [i.itemCode, i.quantity, i.unitPrice])).toEqual([
      ["A1", 1, 100],
      ["A2", 2, 100],
      ["A1", 1, 250],
    ]);
  });

  it("re-importing the same file finds the same keys; one more identical row is one new entry", () => {
    const three = [HEADER, "Maria,Ring,,1,100", "Maria,Ring,,1,100", "Maria,Ring,,1,100"].join("\n");
    const keys = (csv: string) =>
      buildReservationsFromCsv(csv).reservations.map((r) => importFingerprint(r.input, r.occurrence));
    const first = keys(three);
    const second = keys(`${three}\nMaria,Ring,,1,100`);
    expect(second.slice(0, 3)).toEqual(first);
    expect(first).not.toContain(second[3]);
  });

  it("keeps all rows under a merged FB Name cell in an .xlsx file as separate entries", async () => {
    const rows: string[][] = [["FB Name", "Item Description", "Code", "Qty", "Unit Price"]];
    for (let i = 1; i <= 52; i++) rows.push([i === 1 ? "Jam Test" : "", "Moissanite Ring", `C${i}`, "1", "500"]);
    const { sheets } = await readImportFile("live.xlsx", buildXlsx(rows));
    const entries = buildReservationsFromRows(sheets[0].rows).reservations;
    expect(entries).toHaveLength(52);
    expect(entries.every((e) => e.fbName === "Jam Test" && e.errors.length === 0)).toBe(true);
    expect(entries.map((e) => e.input.items![0].itemCode)).toEqual(rows.slice(1).map((r) => r[2]));
  });
});

/* ------------------------------------------------------------------ */
/* Invoice consolidation                                               */
/* ------------------------------------------------------------------ */

let seq = 0;
function entry(fbName: string, code: string, name: string, amount: number, extra: Partial<Order> = {}): Order {
  seq += 1;
  return {
    id: `order-${seq}`,
    order_number: `2026-1128${String(seq).padStart(2, "0")}`,
    status: "reserved" as OrderStatus,
    customer_id: null,
    total_amount: amount,
    discount: 0,
    shipping_fee: 0,
    notes: null,
    reserved_until: null,
    paid_at: null,
    archived_at: null,
    created_at: `2026-11-28T0${Math.min(seq, 9)}:${String(seq).padStart(2, "0")}:00Z`,
    updated_at: "2026-11-28T00:00:00Z",
    customer: { name: "Jam Testname", fb_name: fbName, phone: "09236458766", address: "425 Constabulary Road" },
    items: [{ id: `item-${seq}`, quantity: 1, unit_price: amount, line_total: amount, product: { name, sku: code, cost: 0 } }],
    payments: [],
    ...extra,
  };
}

function jamEntries(): Order[] {
  return [
    entry("Jam Test", "R001", "Moissanite Ring", 500),
    entry("Jam Test", "N001", "Gold Necklace", 1000),
    entry("Jam Test", "R002", "Silver Ring", 750),
    entry("Jam Test", "P001", "Diamond Pendant", 2000),
    entry("Jam Test", "R003", "Moissanite Ring", 500),
  ];
}

describe("invoice: compile one FB Name's entries", () => {
  it("3 + 4. compiles the five entries into one invoice with every item on its own line", () => {
    const entries = jamEntries();
    const group = buildInvoiceGroup(entries[2], entries);
    expect(group.entries).toHaveLength(5);
    const summary = buildInvoiceSummary(group.combined);
    expect(summary.items.map((i) => [i.sku, i.name, i.amount])).toEqual([
      ["R001", "Moissanite Ring", 500],
      ["N001", "Gold Necklace", 1000],
      ["R002", "Silver Ring", 750],
      ["P001", "Diamond Pendant", 2000],
      ["R003", "Moissanite Ring", 500],
    ]);
    expect(summary.totalAmount).toBe(4750);
    expect(summary.fbName).toBe("Jam Test");
    expect(group.combined.customer?.address).toBe("425 Constabulary Road");
  });

  it("5. never mixes different FB Names (or similar ones) into the invoice", () => {
    const entries = [...jamEntries(), entry("Jam Tester", "X1", "Other", 999), entry("Ana", "X2", "Other", 999)];
    const group = buildInvoiceGroup(entries[0], entries);
    expect(group.entries.every((e) => e.customer?.fb_name === "Jam Test")).toBe(true);
    expect(buildInvoiceSummary(group.combined).totalAmount).toBe(4750);
  });

  it("matches FB Names regardless of case and spacing", () => {
    const entries = [entry("Jam Test", "A", "One", 100), entry("  jam   TEST ", "B", "Two", 200)];
    expect(buildInvoiceGroup(entries[0], entries).entries).toHaveLength(2);
  });

  it("keeps stages apart: open (reserved + paid) entries are billed together, shipped/cancelled/archived ones are not", () => {
    const open = entry("Jam Test", "A", "Reserved one", 100);
    const paid = entry("Jam Test", "B", "Paid one", 200, { status: "paid" });
    const shipped = entry("Jam Test", "C", "Shipped one", 300, { status: "shipped" });
    const cancelled = entry("Jam Test", "D", "Cancelled one", 400, { status: "cancelled" });
    const archived = entry("Jam Test", "E", "Archived one", 500, { archived_at: "2026-11-28T00:00:00Z" });
    const all = [open, paid, shipped, cancelled, archived];
    expect(buildInvoiceGroup(open, all).entries.map((e) => e.id)).toEqual([open.id, paid.id]);
    expect(buildInvoiceGroup(shipped, all).entries.map((e) => e.id)).toEqual([shipped.id]);
    expect(buildInvoiceGroup(cancelled, all).entries.map((e) => e.id)).toEqual([cancelled.id]);
    expect(invoiceStage("paid")).toBe(invoiceStage("reserved"));
  });

  it("an entry without an FB Name is invoiced on its own", () => {
    const a = entry("", "A", "One", 100);
    const b = entry("", "B", "Two", 200);
    expect(buildInvoiceGroup(a, [a, b]).entries).toEqual([a]);
  });

  it("7. totals, discounts, shipping, and payments add up while staying tied to their own entries", () => {
    const a = entry("Jam Test", "A", "One", 900, {
      discount: 100,
      shipping_fee: 50,
      payments: [{ id: "p1", kind: "downpayment", amount: 300 }],
    });
    const b = entry("Jam Test", "B", "Two", 500, { payments: [{ id: "p2", kind: "balance", amount: 500 }] });
    // total_amount is already net of the discount (items 1,000 − 100 = 900).
    a.items = [{ id: "ia", quantity: 1, unit_price: 1000, line_total: 1000, product: { name: "One", sku: "A", cost: 0 } }];
    const group = buildInvoiceGroup(a, [a, b]);
    const summary = buildInvoiceSummary(group.combined);
    expect(summary.subtotal).toBe(1500);
    expect(summary.discount).toBe(100);
    expect(summary.shippingFee).toBe(50);
    expect(summary.totalAmount).toBe(1450);
    expect(summary.totalPaid).toBe(800);
    expect(summary.amountDue).toBe(650);
    expect(group.combined.payments?.map((p) => p.id)).toEqual(["p1", "p2"]);
    // The entries themselves are untouched.
    expect(a.payments).toHaveLength(1);
    expect(b.items).toHaveLength(1);
  });

  it("6. building the invoice never changes the individual entries", () => {
    const entries = jamEntries();
    const before = JSON.stringify(entries);
    buildInvoiceGroup(entries[0], entries);
    expect(JSON.stringify(entries)).toBe(before);
  });
});

describe("display keeps every line", () => {
  it("shows 55 identical lines as 55 rows in saved order", () => {
    const saved = Array.from({ length: 55 }, (_, i) => ({
      id: `line-${i}`,
      sort_order: 54 - i, // stored out of order on purpose
      item_name: "Moissanite Ring",
      item_code: `MR-${54 - i}`,
      product: { name: "Moissanite Ring", sku: null },
    }));
    const shown = normalizeOrderItems(saved);
    expect(shown).toHaveLength(55);
    expect(shown.map((line) => line.product?.sku)).toEqual(Array.from({ length: 55 }, (_, i) => `MR-${i}`));
  });
});

/** Minimal .xlsx with inline strings (enough for the reader). */
function buildXlsx(rows: string[][]): Uint8Array {
  const col = (i: number) => String.fromCharCode(65 + i);
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const sheet = `<worksheet><sheetData>${rows
    .map(
      (r, ri) =>
        `<row r="${ri + 1}">${r
          .map((v, ci) => (v === "" ? "" : `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`))
          .join("")}</row>`
    )
    .join("")}</sheetData></worksheet>`;
  const files: Record<string, string> = {
    "xl/workbook.xml": `<workbook xmlns:r="r"><sheets><sheet name="Live" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": sheet,
  };
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const n = Buffer.from(name);
    const raw = Buffer.from(content);
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    parts.push(local, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const size = central.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, ...central, end]));
}
