import { describe, expect, it } from "vitest";
import {
  buildReservationsFromCsv,
  buildReservationsFromRows,
  cleanCell,
  decodeTextFile,
  detectDelimiter,
  importFingerprint,
  normalizeMethod,
  normalizePhone,
  normalizeSource,
  normalizeType,
  parseMoney,
  parseQuantity,
  readImportFile,
} from "@/lib/utils/reservation-import";

const byName = (csv: string) =>
  Object.fromEntries(buildReservationsFromCsv(csv).reservations.map((r) => [r.fbName, r]));

const entriesOf = (csv: string, fbName: string) =>
  buildReservationsFromCsv(csv).reservations.filter((r) => r.fbName === fbName);

describe("import: rows are never silently dropped", () => {
  it("keeps rows whose FB Name cell is blank under a merged/filled cell (fill-down) and reports it", () => {
    const csv = [
      "FB Name,Item Description,Code,Qty,Unit Price",
      "Maria S.,Ring,A1,1,500",
      ",Necklace,A2,1,800",
      ",Earrings,A3,2,250",
      "Ana,Bracelet,B1,1,900",
    ].join("\n");
    const { reservations } = buildReservationsFromCsv(csv);
    expect(reservations).toHaveLength(4);
    const maria = reservations.filter((r) => r.fbName === "Maria S.");
    expect(maria.map((r) => r.lines)).toEqual([[2], [3], [4]]);
    expect(maria.map((r) => r.input.items?.[0].itemCode)).toEqual(["A1", "A2", "A3"]);
    expect(maria.map((r) => r.input.amount)).toEqual([500, 800, 500]);
    expect(maria.every((r) => r.errors.length === 0)).toBe(true);
    expect(maria[1].notes.join(" ")).toMatch(/Row 3 had no FB Name; it belongs to Maria S\./);
  });

  it("does not carry an FB Name across a blank row", () => {
    const csv = ["FB Name,Item Description,Unit Price", "Maria,Ring,500", "", ",Necklace,800"].join("\n");
    const { reservations } = buildReservationsFromCsv(csv);
    const orphan = reservations.find((r) => r.fbName === "—");
    expect(orphan?.errors[0]).toMatch(/Row 4: FB Name is required/);
    expect(reservations.filter((r) => r.fbName === "Maria")).toHaveLength(1);
  });

  it("supports a block layout (FB name on its own row, items below) without creating an empty entry", () => {
    const csv = [
      "FB Name,Item Description,Unit Price,Phone",
      "Jam Test,,,09236458766",
      ",Moissanite ring,500,",
      ",Pearl studs,300,",
    ].join("\n");
    const jam = entriesOf(csv, "Jam Test");
    expect(jam).toHaveLength(2);
    expect(jam.every((entry) => entry.errors.length === 0)).toBe(true);
    expect(jam.map((entry) => entry.input.phone)).toEqual(["09236458766", "09236458766"]);
  });

  it("reports money placed on a row without an item", () => {
    const csv = ["FB Name,Item Description,Unit Price,Downpayment", "Jam Test,,,200", ",Ring,500,"].join("\n");
    const errors = buildReservationsFromCsv(csv).reservations.flatMap((r) => r.errors);
    expect(errors.join(" ")).toMatch(/Row 2: Downpayment given on a row without an item/);
  });

  it("reports row numbers that match the sheet even with blank rows and a title row", () => {
    const csv = [
      "LIVE SELLING – NOV 28",
      "",
      "FB Name,Item Description,Qty,Unit Price",
      "Maria,Ring,1,500",
      "",
      "Ana,Ring,0,500",
    ].join("\n");
    const result = buildReservationsFromCsv(csv);
    expect(result.headerRow).toBe(3);
    expect(result.dataRowCount).toBe(2);
    const ana = result.reservations.find((r) => r.fbName === "Ana");
    expect(ana?.lines).toEqual([6]);
    expect(ana?.errors[0]).toMatch(/^Row 6: Qty "0"/);
  });

  it("a bad row fails only its own entry and lists every problem", () => {
    const csv = ["FB Name,Item Description,Qty,Unit Price", "Maria,Ring,1,500", "Maria,,1,abc"].join("\n");
    const [good, bad] = entriesOf(csv, "Maria");
    expect(good.errors).toEqual([]);
    expect(bad.errors).toHaveLength(2);
    expect(bad.errors.join(" ")).toMatch(/Row 3: Item Description is required/);
    expect(bad.errors.join(" ")).toMatch(/Row 3: Unit Price "abc"/);
  });

  it("reads downpayment and type from each entry's own row", () => {
    const csv = [
      "FB Name,Item Description,Unit Price,Downpayment,Order Type",
      "Maria,Ring,500,200,Regular",
      "Maria,Necklace,800,300,COD",
      "Maria,Studs,100,,",
    ].join("\n");
    const maria = entriesOf(csv, "Maria");
    expect(maria.map((e) => [e.input.downpayment, e.input.type])).toEqual([
      [200, "regular"],
      [300, "cod"],
      [0, "regular"],
    ]);
    expect(maria.every((e) => e.errors.length === 0)).toBe(true);
  });

  it("flags different contact details for the same customer instead of guessing", () => {
    const csv = ["FB Name,Item Description,Unit Price,Phone", "Maria,Ring,500,09171111111", "Maria,Necklace,800,09182222222"].join("\n");
    const maria = entriesOf(csv, "Maria");
    expect(maria.every((e) => /Phone for Maria differs between rows/.test(e.errors[0] ?? ""))).toBe(true);
  });

  it("accepts the same contact details repeated on every row", () => {
    const csv = [
      "FB Name,Item Description,Unit Price,Address",
      "Maria,Ring,500,Unit 5 Main St",
      "Maria,Necklace,800,unit 5  main st",
    ].join("\n");
    const maria = entriesOf(csv, "Maria");
    expect(maria.every((e) => e.errors.length === 0)).toBe(true);
    expect(maria[1].input.customerAddress).toBe("Unit 5 Main St");
  });

  it("skips (and reports) a totals row instead of importing it as a customer", () => {
    const csv = ["FB Name,Item Description,Unit Price", "Maria,Ring,500", "TOTAL,,500"].join("\n");
    const result = buildReservationsFromCsv(csv);
    expect(result.reservations.map((r) => r.fbName)).toEqual(["Maria"]);
    expect(result.skipped[0]).toMatchObject({ line: 3 });
  });

  it("treats FB names that differ only by case, spacing, NBSP or zero-width characters as one customer", () => {
    const csv = [
      "FB Name,Item Description,Unit Price",
      "Maria  Santos,Ring,500",
      "maria santos,Necklace,800",
      "​Maria Santos ,Earrings,100",
    ].join("\n");
    const { reservations } = buildReservationsFromCsv(csv);
    expect(reservations).toHaveLength(3);
    expect(reservations.every((r) => r.fbName === "Maria Santos")).toBe(true);
  });
});

describe("import: column mapping", () => {
  it("prefers Unit Price over Amount and reports unused columns", () => {
    const csv = ["FB Name,Item,Qty,Amount,Price,Remarks", "Maria,Ring,2,1000,500,rush"].join("\n");
    const result = buildReservationsFromCsv(csv);
    expect(result.reservations[0].input.items?.[0].unitPrice).toBe(500);
    expect(result.reservations[0].input.amount).toBe(1000);
    expect(result.ignoredColumns).toEqual(["Amount", "Remarks"]);
    expect(result.mapping.map((m) => m.label)).toEqual(["FB Name", "Item Description", "Qty", "Unit Price"]);
  });

  it("understands common header spellings", () => {
    const csv = [
      "Facebook Name:,Product Name,Item Code,Pcs,SRP,Contact No.,Complete Address,Recipient Name,DP,MOP",
      "Maria,Ring,A1,2,500,0917 123 4567,\"Blk 1, Lot 2\",Maria Santos,300,g-cash",
    ].join("\n");
    const maria = byName(csv).Maria;
    expect(maria.errors).toEqual([]);
    expect(maria.input).toMatchObject({
      customerName: "Maria Santos",
      phone: "0917 123 4567",
      customerAddress: "Blk 1, Lot 2",
      downpayment: 300,
      downpaymentMethod: "GCash",
    });
    expect(maria.input.items?.[0]).toMatchObject({ itemCode: "A1", quantity: 2, unitPrice: 500 });
  });

  it("reads semicolon-separated files (Excel in some regional settings)", () => {
    const csv = "FB Name;Item Description;Unit Price\nMaria;Ring;1500";
    expect(detectDelimiter(csv)).toBe(";");
    expect(buildReservationsFromCsv(csv).reservations[0].input.amount).toBe(1500);
  });

  it("honours an Excel sep= line", () => {
    const csv = "sep=;\nFB Name;Item Description;Unit Price\nMaria;Ring, gold;1500";
    const maria = byName(csv).Maria;
    expect(maria.input.items?.[0].itemName).toBe("Ring, gold");
  });
});

describe("import: value parsing", () => {
  it("parses money in common formats", () => {
    expect(parseMoney("₱1,500.00", 0)).toBe(1500);
    expect(parseMoney("P 1500", 0)).toBe(1500);
    expect(parseMoney("PHP1,250.50", 0)).toBe(1250.5);
    expect(parseMoney("1500 pesos", 0)).toBe(1500);
    expect(parseMoney("-", 7)).toBe(0);
    expect(parseMoney("", 7)).toBe(7);
    expect(parseMoney("abc", 0)).toBeNaN();
  });

  it("parses quantities", () => {
    expect(parseQuantity("2")).toBe(2);
    expect(parseQuantity("2 pcs")).toBe(2);
    expect(parseQuantity("x3")).toBe(3);
    expect(parseQuantity("2.0")).toBe(2);
    expect(parseQuantity("")).toBe(1);
    expect(parseQuantity("1.5")).toBeNaN();
  });

  it("normalises order type, source, and method spellings", () => {
    expect(normalizeType("Pasabuy-COD")).toBe("pasabuy_cod");
    expect(normalizeType("Regular COD")).toBe("cod");
    expect(normalizeType("layaway")).toBeNull();
    expect(normalizeSource("FB LIVE")).toBe("live");
    expect(normalizeSource("Messenger")).toBe("chat");
    expect(normalizeSource("Facebook")).toBeUndefined();
    expect(normalizeMethod("G Cash")).toBe("GCash");
    expect(normalizeMethod("PayMaya")).toBe("Maya");
    expect(normalizeMethod("bitcoin")).toBeNull();
  });

  it("restores the leading 0 Excel drops and rejects scientific-notation phones", () => {
    expect(normalizePhone("9171234567")).toMatchObject({ value: "09171234567" });
    expect(normalizePhone("9.17123E+11").error).toMatch(/converted to a number by Excel/);
    expect(normalizePhone("+63 917 123 4567")).toMatchObject({ value: "+63 917 123 4567", note: null });
  });

  it("joins multi-line cells and normalises spaces", () => {
    expect(cleanCell("  Blk 1\r\nLot 2  Brgy  3 ")).toBe("Blk 1, Lot 2 Brgy 3");
  });
});

describe("import: file decoding", () => {
  it("decodes Excel's ANSI (Windows-1252) CSV without corrupting ñ / é", () => {
    // "FB Name,Item Description,Unit Price\nPeña,Café ring,100" in Windows-1252
    const text = "FB Name,Item Description,Unit Price\nPeña,Café ring,100";
    const bytes = Uint8Array.from(text, (ch) => ch.charCodeAt(0));
    const decoded = decodeTextFile(bytes);
    expect(decoded.encoding).toBe("windows-1252");
    expect(decoded.text).toContain("Peña");
    expect(decoded.text).toContain("Café");
  });

  it("decodes UTF-8 with BOM and UTF-16LE (Excel 'Unicode text')", () => {
    const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("Peña")]);
    expect(decodeTextFile(utf8)).toEqual({ text: "Peña", encoding: "utf-8" });
    const utf16 = new Uint8Array([0xff, 0xfe, 0x50, 0x00, 0xf1, 0x00]);
    expect(decodeTextFile(utf16)).toEqual({ text: "Pñ", encoding: "utf-16le" });
  });

  it("reads a tab-separated text file through readImportFile", async () => {
    const bytes = new TextEncoder().encode("FB Name\tItem Description\tUnit Price\nMaria\tRing\t500");
    const { sheets, detail } = await readImportFile("live.txt", bytes);
    expect(detail).toMatch(/tab-separated/);
    expect(buildReservationsFromRows(sheets[0].rows).reservations[0].input.amount).toBe(500);
  });

  it("rejects old .xls files with guidance", async () => {
    await expect(readImportFile("old.xls", new Uint8Array([1]))).rejects.toThrow(/Save As/);
  });
});

describe("import fingerprint (duplicate detection)", () => {
  const csv = ["FB Name,Item Description,Code,Qty,Unit Price,Downpayment,Phone", "Maria,Ring,A1,1,500,200,0917"].join("\n");
  const base = buildReservationsFromCsv(csv).reservations[0].input;

  it("is the same for the same entry regardless of case and spacing", () => {
    const again = buildReservationsFromCsv(
      ["FB Name,Item Description,Code,Qty,Unit Price,Downpayment", "maria ,ring ,a1,1,500.00,200"].join("\n")
    ).reservations[0].input;
    expect(importFingerprint(again)).toBe(importFingerprint(base));
  });

  it("ignores contact-detail corrections so a fixed file is still recognised", () => {
    expect(importFingerprint({ ...base, phone: "0999", customerAddress: "New address" })).toBe(importFingerprint(base));
  });

  it("changes when the item, amounts, or the customer change", () => {
    expect(importFingerprint({ ...base, downpayment: 300 })).not.toBe(importFingerprint(base));
    expect(importFingerprint({ ...base, fbName: "Ana" })).not.toBe(importFingerprint(base));
    expect(importFingerprint({ ...base, items: [{ itemName: "Studs", quantity: 1, unitPrice: 500 }] })).not.toBe(
      importFingerprint(base)
    );
  });

  it("numbers identical entries so each keeps its own key", () => {
    const rows = buildReservationsFromCsv(
      ["FB Name,Item Description,Unit Price", "Maria,Ring,500", "Ana,Ring,500", "Maria,Ring,500", "Maria,Ring,500"].join("\n")
    ).reservations;
    expect(rows.map((r) => [r.fbName, r.occurrence])).toEqual([
      ["Maria", 1],
      ["Ana", 1],
      ["Maria", 2],
      ["Maria", 3],
    ]);
    const keys = rows.map((r) => importFingerprint(r.input, r.occurrence));
    expect(new Set(keys).size).toBe(4);
  });
});
