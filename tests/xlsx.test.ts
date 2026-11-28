import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { columnIndex, decodeXmlText, parseSharedStrings, parseWorksheet, readXlsx } from "@/lib/utils/xlsx";
import { buildReservationsFromRows, readImportFile } from "@/lib/utils/reservation-import";

/** Builds a minimal ZIP (deflate or stored) the way Excel writes .xlsx parts. */
function buildZip(files: Record<string, string>, method: 0 | 8 = 8): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(encoder.encode(name));
    const raw = Buffer.from(encoder.encode(content));
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}

const WORKBOOK = `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>
<sheet name="Hidden" sheetId="3" state="hidden" r:id="rId3"/>
<sheet name="Live Nov 28" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const RELS = `<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId3" Type="worksheet" Target="worksheets/sheet3.xml"/></Relationships>`;
const SHARED = `<sst><si><t>FB Name</t></si><si><t>Item Description</t></si><si><t>Unit Price</t></si><si><t>Phone</t></si>
<si><r><t>Pe</t></r><r><t xml:space="preserve">ña &amp; Co</t></r><rPh><t>ぺ</t></rPh></si><si><t>Ring</t></si><si><t>Necklace</t></si></sst>`;
// Title row 1, header row 3, merged FB cell (B5 empty), numeric phone without the leading 0.
const SHEET = `<worksheet><sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>LIVE SELLING</t></is></c></row>
<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="D3" t="s"><v>3</v></c></row>
<row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4" t="s"><v>5</v></c><c r="C4"><v>1500</v></c><c r="D4"><v>9171234567</v></c></row>
<row r="5"><c r="A5" s="2"/><c r="B5" t="s"><v>6</v></c><c r="C5"><v>799.5</v></c></row>
<row r="6" spans="1:4"/>
</sheetData></worksheet>`;

const FILES = {
  "[Content_Types].xml": "<Types/>",
  "xl/workbook.xml": WORKBOOK,
  "xl/_rels/workbook.xml.rels": RELS,
  "xl/sharedStrings.xml": SHARED,
  "xl/worksheets/sheet1.xml": SHEET,
  "xl/worksheets/sheet3.xml": "<worksheet><sheetData/></worksheet>",
};

describe("xlsx reader", () => {
  it("parses column letters and XML text", () => {
    expect(columnIndex("A1")).toBe(0);
    expect(columnIndex("Z9")).toBe(25);
    expect(columnIndex("AB12")).toBe(27);
    expect(decodeXmlText("a &amp; b &#241; &#x00e9; _x000D_")).toBe("a & b ñ é \r");
    expect(parseSharedStrings(SHARED)[4]).toBe("Peña & Co");
  });

  it("keeps row positions and handles self-closing rows/cells", () => {
    const rows = parseWorksheet(SHEET, parseSharedStrings(SHARED));
    expect(rows[0]).toEqual(["LIVE SELLING"]);
    expect(rows[1]).toEqual([]);
    expect(rows[3]).toEqual(["Peña & Co", "Ring", "1500", "9171234567"]);
    expect(rows[4]).toEqual(["", "Necklace", "799.5"]);
    expect(rows).toHaveLength(6);
  });

  it.each([8, 0] as const)("reads a workbook (compression method %s), skipping hidden sheets", async (method) => {
    const sheets = await readXlsx(buildZip(FILES, method));
    expect(sheets.map((sheet) => sheet.name)).toEqual(["Live Nov 28"]);
    expect(sheets[0].rows[3][0]).toBe("Peña & Co");
  });

  it("imports the workbook end to end without losing the merged-cell item", async () => {
    const { sheets } = await readImportFile("live.xlsx", buildZip(FILES));
    const result = buildReservationsFromRows(sheets[0].rows);
    expect(result.headerRow).toBe(3);
    // Two item rows → two separate entries for the same customer.
    expect(result.reservations).toHaveLength(2);
    expect(result.reservations.every((entry) => entry.fbName === "Peña & Co" && entry.errors.length === 0)).toBe(true);
    expect(result.reservations.map((entry) => entry.input.items?.[0].itemName)).toEqual(["Ring", "Necklace"]);
    expect(result.reservations.map((entry) => entry.input.amount)).toEqual([1500, 799.5]);
    // The phone on the first row belongs to the customer, so both entries carry it.
    expect(result.reservations.map((entry) => entry.input.phone)).toEqual(["09171234567", "09171234567"]);
  });

  it("rejects files that are not workbooks", async () => {
    await expect(readXlsx(new TextEncoder().encode("not a zip"))).rejects.toThrow(/not a valid .xlsx/);
  });
});
