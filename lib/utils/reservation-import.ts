/**
 * Spreadsheet (Excel .xlsx / CSV) → reservation conversion for the import
 * flow on the Reserved page. Pure functions (no I/O) so they run in the
 * browser and in tests.
 *
 * Rules
 * - Each item row is its own entry: one order with its own status, payment,
 *   and date. Entries are never merged — not by FB Name, customer, or item
 *   name. Entries with the same FB Name are combined only on the invoice.
 * - The header row is detected (title rows above it are allowed) and every
 *   source column is either mapped to a field or reported as ignored.
 * - A row with a blank FB Name directly under a row that has one (merged
 *   cells / "same as above") belongs to that customer; this is reported as a
 *   note. After a fully blank row nothing is carried down.
 * - Downpayment, discount, shipping fee, order type, source, and payment
 *   method are read from each entry's own row. Contact details (customer
 *   name, phone, address) belong to the customer and may be on any one of
 *   that FB Name's rows; different values are an error rather than a guess.
 * - Every failed or skipped row is reported with its row number.
 */

import type { ReservationInput, ReservationLineItemInput, ReservationType } from "@/types";
import { PAYMENT_METHODS } from "@/lib/utils/payment-validation";
import { round2, validateReservationInput } from "@/lib/utils/reservation-validation";

/** Columns in the downloadable (blank) template. */
export const RESERVATION_IMPORT_HEADERS = [
  "FB Name",
  "Item Description",
  "Code",
  "Qty",
  "Unit Price",
  "Downpayment",
  "Order Type",
  "Order Source",
] as const;

/** Optional columns that are also understood. */
export const RESERVATION_IMPORT_OPTIONAL_HEADERS = [
  "Customer Name",
  "Phone",
  "Address",
  "Discount",
  "Shipping Fee",
  "Payment Method",
] as const;

/**
 * Method recorded for an imported downpayment when the file has no
 * "Payment Method" column (the template doesn't include one).
 */
export const DEFAULT_IMPORT_PAYMENT_METHOD = "Other";

/** Upper bound for one file; the UI sends them to the server in small batches. */
export const MAX_IMPORT_RESERVATIONS = 1000;

/** Rows scanned from the top when looking for the header row. */
const HEADER_SEARCH_ROWS = 15;

export type ImportField =
  | "fbName"
  | "customerName"
  | "phone"
  | "address"
  | "code"
  | "description"
  | "qty"
  | "unitPrice"
  | "discount"
  | "shippingFee"
  | "downpayment"
  | "paymentMethod"
  | "type"
  | "source";

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  fbName: "FB Name",
  customerName: "Customer Name",
  phone: "Phone",
  address: "Address",
  code: "Code",
  description: "Item Description",
  qty: "Qty",
  unitPrice: "Unit Price",
  discount: "Discount",
  shippingFee: "Shipping Fee",
  downpayment: "Downpayment",
  paymentMethod: "Payment Method",
  type: "Order Type",
  source: "Order Source",
};

/** Accepted header spellings, most specific first (earlier wins). */
const HEADER_ALIASES: Record<ImportField, string[]> = {
  fbName: ["fb name", "fbname", "facebook name", "fb account", "fb/ig name", "customer fb", "fb", "facebook", "miner", "miner name", "buyer", "buyer name"],
  customerName: ["customer name", "recipient name", "receiver name", "full name", "recipient", "receiver", "customer", "name"],
  phone: ["phone", "phone number", "phone no", "contact number", "contact no", "contact #", "contact", "mobile", "mobile number", "mobile no", "cellphone", "cp", "cp no"],
  address: ["complete address", "full address", "shipping address", "delivery address", "address"],
  code: ["code", "item code", "product code", "sku", "item no", "item #", "item number"],
  description: ["item description", "description", "item name", "product name", "item", "items", "product"],
  qty: ["qty", "quantity", "pcs", "no of pcs"],
  unitPrice: ["unit price", "price", "selling price", "srp", "amount"],
  discount: ["discount", "less"],
  shippingFee: ["shipping fee", "shipping", "delivery fee", "sf"],
  downpayment: ["downpayment", "down payment", "dp", "dp amount", "deposit"],
  paymentMethod: ["payment method", "mode of payment", "mop", "method"],
  type: ["order type", "reservation type", "type"],
  source: ["order source", "source", "miner type"],
};

const ORDER_FIELDS: ImportField[] = [
  "customerName",
  "phone",
  "address",
  "discount",
  "shippingFee",
  "downpayment",
  "paymentMethod",
  "type",
  "source",
];

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

/** Removes zero-width characters and normalises every kind of space. */
export function cleanCell(value: string | undefined | null): string {
  return (value ?? "")
    .replace(/[​-‍⁠﻿]/g, "")
    .replace(/[  -   　\t]/g, " ")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .filter(Boolean)
    .join(", ")
    .trim();
}

/** Grouping/compare key: case-insensitive, single spaces. */
export function nameKey(value: string): string {
  return cleanCell(value).toLowerCase();
}

function normalizeHeader(value: string): string {
  return cleanCell(value)
    .toLowerCase()
    .replace(/[_]+/g, " ")
    .replace(/[.:*]+/g, " ")
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}

/* ------------------------------------------------------------------ */
/* File decoding                                                       */
/* ------------------------------------------------------------------ */

export interface DecodedText {
  text: string;
  encoding: "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";
}

/**
 * Decodes CSV bytes. Excel's "CSV (Comma delimited)" is saved in the Windows
 * ANSI code page, not UTF-8, so reading it as UTF-8 turns ñ/é into "�".
 */
export function decodeTextFile(bytes: Uint8Array): DecodedText {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

/** Picks the delimiter used by the first line (comma, semicolon, or tab). */
export function detectDelimiter(text: string): string {
  const firstLine = text.replace(/^﻿/, "").split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  const sep = /^sep=(.)$/i.exec(firstLine.trim());
  if (sep) return sep[1];
  let inQuotes = false;
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch] += 1;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ",";
}

/**
 * RFC 4180-style parser keeping blank rows, so row numbers match the sheet
 * (row 1 = first record). Handles quotes, escaped quotes, delimiters and
 * newlines inside quotes, CRLF, BOM, and an Excel "sep=;" first line.
 */
export function parseCsvGrid(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let src = text.replace(/^﻿/, "");
  if (/^sep=.\r?\n/i.test(src)) src = src.replace(/^sep=.\r?\n/i, "");

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Parsed CSV without blank rows (kept for existing callers). */
export function parseCsv(text: string): string[][] {
  return parseCsvGrid(text).filter((r) => r.some((cell) => cell.trim() !== ""));
}

/* ------------------------------------------------------------------ */
/* Value parsing                                                       */
/* ------------------------------------------------------------------ */

/** "₱1,500.00" / "P 1500" / "1500 pesos" / "" → number. "-" (Excel zero) → 0. */
export function parseMoney(raw: string | undefined, fallback: number): number {
  let value = cleanCell(raw).toLowerCase();
  if (value === "") return fallback;
  if (/^[-–—]$/.test(value)) return 0;
  value = value.replace(/^(php|₱|p)\s*/i, "").replace(/\s*(php|pesos?)$/i, "").replace(/[₱,\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(value)) return Number.NaN;
  return Number(value);
}

/** "2", "2 pcs", "x2", "2x", "2.0" → 2. Anything else → NaN. */
export function parseQuantity(raw: string | undefined): number {
  const value = cleanCell(raw).toLowerCase().replace(/,/g, "");
  if (value === "") return 1;
  const match = /^(?:x\s*)?(\d+(?:\.0+)?)\s*(?:x|pcs?|pieces?|pc)?$/.exec(value);
  return match ? Number(match[1]) : Number.NaN;
}

function lettersOnly(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, "");
}

export function normalizeType(raw: string): ReservationType | null {
  const value = lettersOnly(raw);
  if (value === "" || value === "regular" || value === "reg") return "regular";
  if (value === "pasabuy") return "pasabuy";
  if (value === "pasabuycod") return "pasabuy_cod";
  if (value === "cod" || value === "regularcod" || value === "cashondelivery") return "cod";
  return null;
}

/** Live / Chat, or null when blank. Returns undefined for an unrecognised value. */
export function normalizeSource(raw: string): "live" | "chat" | null | undefined {
  const value = cleanCell(raw).toLowerCase();
  if (value === "") return null;
  if (/\blive\b/.test(value)) return "live";
  if (/\bchat\b|messenger|\bpm\b/.test(value)) return "chat";
  return undefined;
}

export function normalizeMethod(raw: string): string | null {
  const value = lettersOnly(raw);
  if (!value) return "";
  if (value === "paymaya") return "Maya";
  if (value === "bank" || value === "banktransfer") return "Bank Transfer";
  if (value === "others") return "Other";
  return PAYMENT_METHODS.find((method) => lettersOnly(method) === value) ?? null;
}

/** Cleans a phone cell; flags Excel's scientific-notation damage. */
export function normalizePhone(raw: string): { value: string; note: string | null; error: string | null } {
  const value = cleanCell(raw);
  if (value === "") return { value: "", note: null, error: null };
  if (/^\d(\.\d+)?e\+?\d+$/i.test(value)) {
    return {
      value,
      note: null,
      error: `Phone "${value}" was converted to a number by Excel. Format the Phone column as Text and enter it again.`,
    };
  }
  // Excel drops the leading 0 of a mobile number stored as a number (9171234567).
  if (/^9\d{9}$/.test(value)) {
    return { value: `0${value}`, note: `Phone ${value} → 0${value} (leading 0 restored)`, error: null };
  }
  return { value, note: null, error: null };
}

/* ------------------------------------------------------------------ */
/* Building reservations                                               */
/* ------------------------------------------------------------------ */

export interface ImportedReservation {
  /** Stable id for this entry within the file (used by the UI). */
  clientKey: string;
  /** Sheet row number(s) (row 1 = first row of the file) of this entry. */
  lines: number[];
  /**
   * 1 for the first entry with this exact content (FB name, item, code, qty,
   * price, …), 2 for the second identical one, and so on. Identical rows are
   * separate entries; this keeps their import keys distinct.
   */
  occurrence: number;
  fbName: string;
  input: ReservationInput;
  /** Grand total (items − discount + shipping) for the preview. */
  total: number;
  /** Every problem found. Non-empty → the reservation is not imported. */
  errors: string[];
  /** Non-blocking remarks (carried-down FB names, restored phone zeros). */
  notes: string[];
  /** First error (kept for existing callers), or null. */
  error: string | null;
}

export interface SkippedImportRow {
  line: number;
  reason: string;
}

export interface ColumnMapping {
  field: ImportField;
  label: string;
  header: string;
  column: number;
}

export interface ReservationImportResult {
  reservations: ImportedReservation[];
  /** Rows that were deliberately not imported (e.g. a totals row). */
  skipped: SkippedImportRow[];
  /** File-level problems (missing headers, empty file, too many rows). */
  fileError: string | null;
  /** 1-based header row, when found. */
  headerRow: number | null;
  mapping: ColumnMapping[];
  /** Non-empty header cells that are not imported. */
  ignoredColumns: string[];
  /** Non-blank rows below the header. */
  dataRowCount: number;
}

function emptyResult(fileError: string): ReservationImportResult {
  return {
    reservations: [],
    skipped: [],
    fileError,
    headerRow: null,
    mapping: [],
    ignoredColumns: [],
    dataRowCount: 0,
  };
}

function mapHeaderRow(row: string[]): Partial<Record<ImportField, number>> {
  const headers = row.map(normalizeHeader);
  const used = new Set<number>();
  const mapping: Partial<Record<ImportField, number>> = {};
  // Required fields first so e.g. "Item" is not taken by a looser alias.
  const order: ImportField[] = ["fbName", "description", "unitPrice", "code", "qty", ...ORDER_FIELDS];
  for (const field of order) {
    for (const alias of HEADER_ALIASES[field]) {
      const index = headers.findIndex((header, i) => header === alias && !used.has(i));
      if (index >= 0) {
        mapping[field] = index;
        used.add(index);
        break;
      }
    }
  }
  return mapping;
}

const REQUIRED: ImportField[] = ["fbName", "description", "unitPrice"];

function isBlankRow(row: string[] | undefined): boolean {
  return !row || row.every((cell) => cleanCell(cell) === "");
}

interface GroupRow {
  line: number;
  cells: string[];
  carried: boolean;
}

/** Builds reservations from a sheet grid (row 0 = sheet row 1). */
export function buildReservationsFromRows(grid: string[][]): ReservationImportResult {
  const nonBlank = grid.filter((row) => !isBlankRow(row));
  if (nonBlank.length < 2) {
    return emptyResult("The file has no data rows. Use the template and add one item per row.");
  }

  // Header row: first row (near the top) that has all required columns.
  let headerIndex = -1;
  let best: { index: number; mapping: Partial<Record<ImportField, number>> } | null = null;
  for (let i = 0; i < Math.min(grid.length, HEADER_SEARCH_ROWS + 1); i++) {
    if (isBlankRow(grid[i])) continue;
    const mapping = mapHeaderRow(grid[i]);
    const score = Object.keys(mapping).length;
    if (!best || score > Object.keys(best.mapping).length) best = { index: i, mapping };
    if (REQUIRED.every((field) => mapping[field] !== undefined)) {
      headerIndex = i;
      best = { index: i, mapping };
      break;
    }
  }

  if (headerIndex < 0 || !best) {
    const found = best?.mapping ?? {};
    const missing = REQUIRED.filter((field) => found[field] === undefined).map((field) => IMPORT_FIELD_LABELS[field]);
    return emptyResult(`Missing required column(s): ${missing.join(", ")}.`);
  }

  const columnIndex = best.mapping;
  const headerCells = grid[headerIndex];
  const mapping: ColumnMapping[] = (Object.entries(columnIndex) as [ImportField, number][])
    .sort((a, b) => a[1] - b[1])
    .map(([field, column]) => ({ field, label: IMPORT_FIELD_LABELS[field], header: cleanCell(headerCells[column]), column }));
  const mappedColumns = new Set(Object.values(columnIndex));
  const ignoredColumns = headerCells
    .map((cell, index) => ({ cell: cleanCell(cell), index }))
    .filter(({ cell, index }) => cell !== "" && !mappedColumns.has(index))
    .map(({ cell }) => cell);

  const cell = (row: string[], field: ImportField) => {
    const index = columnIndex[field];
    return index === undefined ? "" : cleanCell(row[index]);
  };
  const hasItemData = (row: string[]) =>
    cell(row, "description") !== "" || cell(row, "unitPrice") !== "" || cell(row, "code") !== "";

  const groups = new Map<string, { fbName: string; rows: GroupRow[] }>();
  const skipped: SkippedImportRow[] = [];
  const orphanErrors: ImportedReservation[] = [];
  let dataRowCount = 0;
  let carryFb: string | null = null;

  for (let i = headerIndex + 1; i < grid.length; i++) {
    const row = grid[i];
    const line = i + 1;
    if (isBlankRow(row)) {
      carryFb = null;
      continue;
    }
    dataRowCount += 1;
    let fbName = cell(row, "fbName");
    let carried = false;

    if (fbName && /^(sub\s*)?total\b|^grand\s*total\b/i.test(fbName) && cell(row, "description") === "") {
      skipped.push({ line, reason: `Row ${line} looks like a totals row ("${fbName}") and was not imported.` });
      carryFb = null;
      continue;
    }

    if (!fbName) {
      if (carryFb) {
        fbName = carryFb;
        carried = true;
      } else {
        orphanErrors.push({
          clientKey: `row-${line}`,
          lines: [line],
          occurrence: 1,
          fbName: "—",
          input: emptyInput(),
          total: 0,
          errors: [`Row ${line}: FB Name is required.`],
          notes: [],
          error: `Row ${line}: FB Name is required.`,
        });
        continue;
      }
    }

    carryFb = fbName;
    const key = nameKey(fbName);
    const group = groups.get(key) ?? { fbName, rows: [] };
    group.rows.push({ line, cells: row, carried });
    groups.set(key, group);
  }

  // Contact details belong to the customer (one per FB Name): take the value
  // given on any of that customer's rows; different values are an error.
  interface Contact {
    customerName: string;
    address: string;
    phone: ReturnType<typeof normalizePhone>;
    errors: string[];
    carriedLines: number[];
  }
  const contacts = new Map<string, Contact>();
  for (const [key, group] of groups) {
    const errors: string[] = [];
    const contactValue = (field: ImportField, compare: (value: string) => string = nameKey) => {
      const seen: { value: string; line: number }[] = [];
      for (const r of group.rows) {
        const value = cell(r.cells, field);
        if (value !== "" && !seen.some((s) => compare(s.value) === compare(value))) seen.push({ value, line: r.line });
      }
      if (seen.length > 1) {
        errors.push(
          `${IMPORT_FIELD_LABELS[field]} for ${group.fbName} differs between rows (${seen.map((s) => `"${s.value}" on row ${s.line}`).join(", ")}). A customer has one ${IMPORT_FIELD_LABELS[field].toLowerCase()}; enter it once or make the rows match.`
        );
      }
      return seen[0]?.value ?? "";
    };
    const phone = normalizePhone(contactValue("phone", (v) => v.replace(/\D/g, "") || nameKey(v)));
    if (phone.error) errors.push(phone.error);
    contacts.set(key, {
      customerName: contactValue("customerName"),
      address: contactValue("address"),
      phone,
      errors,
      carriedLines: group.rows.filter((r) => r.carried).map((r) => r.line),
    });
  }

  // Every item row is its own entry (its own order), in file order. Rows with
  // the same FB Name are only combined later, on the invoice.
  const ORDER_LEVEL: ImportField[] = ["discount", "shippingFee", "downpayment", "paymentMethod", "type", "source"];
  const reservations: ImportedReservation[] = [];
  const occurrences = new Map<string, number>();

  for (const [key, group] of groups) {
    const contact = contacts.get(key)!;
    for (const r of group.rows) {
      const isItemRow = hasItemData(r.cells) || cell(r.cells, "qty") !== "";
      if (!isItemRow) {
        // A customer-only row (block layout). Money/type on it has no entry to belong to.
        const stray = ORDER_LEVEL.filter((field) => cell(r.cells, field) !== "");
        if (stray.length > 0) {
          reservations.push({
            clientKey: `row-${r.line}`,
            lines: [r.line],
            occurrence: 1,
            fbName: group.fbName,
            input: emptyInput(),
            total: 0,
            errors: [
              `Row ${r.line}: ${stray.map((f) => IMPORT_FIELD_LABELS[f]).join(", ")} given on a row without an item. Put ${stray.length === 1 ? "it" : "them"} on the item's row.`,
            ],
            notes: [],
            error: null,
          });
          reservations[reservations.length - 1].error = reservations[reservations.length - 1].errors[0];
        }
        continue;
      }

      const errors: string[] = [...contact.errors];
      const notes: string[] = [];
      if (r.carried) notes.push(`Row ${r.line} had no FB Name; it belongs to ${group.fbName} (row above).`);
      if (contact.phone.note) notes.push(contact.phone.note);

      const description = cell(r.cells, "description");
      const qtyRaw = cell(r.cells, "qty");
      const priceRaw = cell(r.cells, "unitPrice");
      const quantity = parseQuantity(qtyRaw);
      const unitPrice = parseMoney(priceRaw, Number.NaN);
      if (!description) errors.push(`Row ${r.line}: Item Description is required.`);
      if (!Number.isInteger(quantity) || quantity < 1) {
        errors.push(`Row ${r.line}: Qty "${qtyRaw}" must be a whole number of at least 1.`);
      }
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        errors.push(
          priceRaw === ""
            ? `Row ${r.line}: Unit Price is required.`
            : `Row ${r.line}: Unit Price "${priceRaw}" must be a number (0 or more).`
        );
      }
      const item: ReservationLineItemInput = {
        itemName: description,
        itemCode: cell(r.cells, "code") || undefined,
        quantity: Number.isFinite(quantity) ? quantity : 1,
        unitPrice: Number.isFinite(unitPrice) ? round2(unitPrice) : 0,
      };

      const discountRaw = cell(r.cells, "discount");
      const shippingRaw = cell(r.cells, "shippingFee");
      const downpaymentRaw = cell(r.cells, "downpayment");
      const typeRaw = cell(r.cells, "type");
      const sourceRaw = cell(r.cells, "source");
      const methodRaw = cell(r.cells, "paymentMethod");
      const discount = parseMoney(discountRaw, 0);
      const shippingFee = parseMoney(shippingRaw, 0);
      const downpayment = parseMoney(downpaymentRaw, 0);
      const type = normalizeType(typeRaw);
      const source = normalizeSource(sourceRaw);
      const method = normalizeMethod(methodRaw);

      if (!Number.isFinite(discount) || discount < 0) errors.push(`Row ${r.line}: Discount "${discountRaw}" must be a number (0 or more).`);
      if (!Number.isFinite(shippingFee) || shippingFee < 0) errors.push(`Row ${r.line}: Shipping Fee "${shippingRaw}" must be a number (0 or more).`);
      if (!Number.isFinite(downpayment) || downpayment < 0) errors.push(`Row ${r.line}: Downpayment "${downpaymentRaw}" must be a number (0 or more).`);
      if (source === undefined) errors.push(`Row ${r.line}: Order Source "${sourceRaw}" is not valid. Use Live or Chat, or leave it blank.`);
      if (type === null) errors.push(`Row ${r.line}: Order Type "${typeRaw}" is not valid. Use Regular, Regular COD, Pasabuy, or Pasabuy COD.`);
      if (method === null) errors.push(`Row ${r.line}: Payment Method "${methodRaw}" is not valid. Use ${PAYMENT_METHODS.join(", ")}.`);

      const subtotal = round2(item.quantity * item.unitPrice);
      const safeDp = Number.isFinite(downpayment) && downpayment >= 0 ? round2(downpayment) : 0;
      const input: ReservationInput = {
        fbName: group.fbName,
        customerName: contact.customerName,
        customerAddress: contact.address,
        phone: contact.phone.value,
        items: [item],
        amount: subtotal,
        discount: Number.isFinite(discount) && discount >= 0 ? round2(discount) : 0,
        shippingFee: Number.isFinite(shippingFee) && shippingFee >= 0 ? round2(shippingFee) : 0,
        downpayment: safeDp,
        downpaymentMethod: method || (safeDp > 0 ? DEFAULT_IMPORT_PAYMENT_METHOD : ""),
        type: type ?? "regular",
        orderSource: source ?? null,
      };

      if (errors.length === 0) {
        const validation = validateReservationInput(input);
        if (validation) errors.push(`Row ${r.line}: ${validation}`);
      }

      const fingerprint = importFingerprint(input);
      const occurrence = (occurrences.get(fingerprint) ?? 0) + 1;
      occurrences.set(fingerprint, occurrence);

      reservations.push({
        clientKey: `row-${r.line}`,
        lines: [r.line],
        occurrence,
        fbName: group.fbName,
        input,
        total: round2(subtotal - input.discount + input.shippingFee),
        errors,
        notes,
        error: errors[0] ?? null,
      });
    }
  }

  // Entries and orphan rows in sheet order.
  const all = [...reservations, ...orphanErrors].sort((a, b) => a.lines[0] - b.lines[0]);
  const result: ReservationImportResult = {
    reservations: all,
    skipped,
    fileError: null,
    headerRow: headerIndex + 1,
    mapping,
    ignoredColumns,
    dataRowCount,
  };
  if (reservations.length > MAX_IMPORT_RESERVATIONS) {
    result.fileError = `This file has ${reservations.length} entries. Import at most ${MAX_IMPORT_RESERVATIONS} at a time.`;
  }
  return result;
}

/** CSV text → reservations (delimiter auto-detected). */
export function buildReservationsFromCsv(text: string): ReservationImportResult {
  return buildReservationsFromRows(parseCsvGrid(text));
}

export interface ImportSheet {
  name: string;
  rows: string[][];
}

export interface ReadImportFileResult {
  sheets: ImportSheet[];
  /** Human note about how the file was read (encoding, delimiter). */
  detail: string;
}

/** Reads .xlsx / .csv / .tsv / .txt bytes into sheet grids. */
export async function readImportFile(fileName: string, bytes: Uint8Array): Promise<ReadImportFileResult> {
  const lower = fileName.toLowerCase();
  if (/\.(xlsx|xlsm)$/.test(lower)) {
    const { readXlsx } = await import("@/lib/utils/xlsx");
    const sheets = await readXlsx(bytes);
    return { sheets, detail: `Excel workbook · ${sheets.length} sheet${sheets.length === 1 ? "" : "s"}` };
  }
  if (/\.xls$/.test(lower)) {
    throw new Error("Old .xls files are not supported. In Excel use File → Save As → Excel Workbook (.xlsx) or CSV UTF-8.");
  }
  if (/\.(csv|tsv|txt)$/.test(lower)) {
    const decoded = decodeTextFile(bytes);
    const delimiter = detectDelimiter(decoded.text);
    const label = delimiter === "\t" ? "tab" : delimiter === ";" ? "semicolon" : delimiter === "," ? "comma" : `"${delimiter}"`;
    return {
      sheets: [{ name: fileName, rows: parseCsvGrid(decoded.text, delimiter) }],
      detail: `CSV · ${decoded.encoding === "windows-1252" ? "Windows (ANSI) text" : decoded.encoding.toUpperCase()} · ${label}-separated`,
    };
  }
  throw new Error("Choose an Excel (.xlsx) or CSV file.");
}

/**
 * Content fingerprint of one imported reservation. The server hashes it into
 * orders.import_key so importing the same customer + items again is detected
 * as a duplicate. Contact details are left out on purpose: correcting a phone
 * number in the file and re-importing must still be recognised.
 */
export function importFingerprint(input: ReservationInput, occurrence = 1): string {
  const items = (input.items ?? [])
    .map((item) =>
      [nameKey(item.itemName), nameKey(item.itemCode ?? ""), Math.trunc(item.quantity), round2(item.unitPrice).toFixed(2)].join("|")
    )
    .sort();
  return [
    "v1",
    nameKey(input.fbName ?? "") || nameKey(input.customerName ?? ""),
    input.type,
    input.orderSource ?? "",
    round2(input.discount).toFixed(2),
    round2(input.shippingFee).toFixed(2),
    round2(input.downpayment).toFixed(2),
    ...items,
    // Identical entries in one file are separate entries (#2, #3, …).
    ...(occurrence > 1 ? [`#${occurrence}`] : []),
  ].join("\n");
}

function emptyInput(): ReservationInput {
  return {
    customerName: "",
    customerAddress: "",
    phone: "",
    items: [],
    amount: 0,
    discount: 0,
    shippingFee: 0,
    downpayment: 0,
    downpaymentMethod: "",
    type: "regular",
  };
}
