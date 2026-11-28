/**
 * Minimal, dependency-free .xlsx reader for the reservation import.
 *
 * An .xlsx file is a ZIP archive of XML parts. This reads the ZIP central
 * directory, inflates entries with the platform DecompressionStream
 * ("deflate-raw", available in all current browsers and Node 18+), and turns
 * each worksheet into a string[][] grid. Only cell values are read — styles,
 * formulas (their cached results are used), and charts are ignored.
 */

export interface XlsxSheet {
  name: string;
  rows: string[][];
}

const textDecoder = new TextDecoder("utf-8");

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function readZipDirectory(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory record: signature 0x06054b50, within the last 64 KB.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("This file is not a valid .xlsx workbook.");

  const entryCount = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const entries = new Map<string, ZipEntry>();

  for (let i = 0; i < entryCount; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error("The workbook's file directory is damaged.");
    }
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const name = textDecoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.set(name, { name, method, compressedSize, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This browser cannot open .xlsx files. Save the sheet as CSV and import that instead.");
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readEntry(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const local = entry.localHeaderOffset;
  if (view.getUint32(local, true) !== 0x04034b50) throw new Error("The workbook is damaged.");
  const nameLength = view.getUint16(local + 26, true);
  const extraLength = view.getUint16(local + 28, true);
  const start = local + 30 + nameLength + extraLength;
  const raw = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return textDecoder.decode(raw);
  if (entry.method === 8) return textDecoder.decode(await inflateRaw(raw));
  throw new Error("The workbook uses an unsupported compression method.");
}

/** Decodes XML character entities and the OOXML `_xHHHH_` escape. */
export function decodeXmlText(value: string): string {
  return value
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, code: string) => {
      const lower = code.toLowerCase();
      if (lower === "amp") return "&";
      if (lower === "lt") return "<";
      if (lower === "gt") return ">";
      if (lower === "quot") return '"';
      if (lower === "apos") return "'";
      const point = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(point) ? String.fromCodePoint(point) : match;
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? decodeXmlText(match[1]) : null;
}

/** Text of an <si> / <is> node: all <t> runs, skipping phonetic (<rPh>) runs. */
function runText(xml: string): string {
  const withoutPhonetic = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let text = "";
  const pattern = /<t\b[^>]*?\/>|<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(withoutPhonetic))) text += match[1] ?? "";
  return decodeXmlText(text);
}

export function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const pattern = /<si\b[^>]*?\/>|<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) strings.push(runText(match[1] ?? ""));
  return strings;
}

/** "AB12" → 27 (zero-based column index). */
export function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/i.exec(reference)?.[0].toUpperCase() ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** Numbers come back as their shortest exact text ("1500", "0.5"); avoids "1.5E3". */
function numberText(raw: string): string {
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw;
  if (Number.isInteger(value) && Math.abs(value) < Number.MAX_SAFE_INTEGER) return String(value);
  return String(Math.round(value * 1e9) / 1e9);
}

export function parseWorksheet(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  const rowPattern = /<row\b([^>]*?)\/>|<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  let nextRow = 0;

  while ((rowMatch = rowPattern.exec(xml))) {
    const rowAttrs = rowMatch[1] ?? rowMatch[2] ?? "";
    const rowNumber = Number(attribute(`<row ${rowAttrs}>`, "r"));
    const rowIndex = Number.isFinite(rowNumber) && rowNumber > 0 ? rowNumber - 1 : nextRow;
    nextRow = rowIndex + 1;
    const cells: string[] = [];
    const body = rowMatch[3] ?? "";

    const cellPattern = /<c\b([^>]*?)\/>|<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch: RegExpExecArray | null;
    let nextColumn = 0;
    while ((cellMatch = cellPattern.exec(body))) {
      const attrs = cellMatch[1] ?? cellMatch[2] ?? "";
      const inner = cellMatch[3] ?? "";
      const tag = `<c ${attrs}>`;
      const ref = attribute(tag, "r");
      const col = ref ? columnIndex(ref) : nextColumn;
      nextColumn = col + 1;
      const type = attribute(tag, "t") ?? "n";
      const rawValue = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];

      let value = "";
      if (type === "s") {
        value = sharedStrings[Number(rawValue)] ?? "";
      } else if (type === "inlineStr") {
        value = runText(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? "");
      } else if (type === "str" || type === "e") {
        value = rawValue !== undefined ? decodeXmlText(rawValue) : "";
        if (type === "e") value = "";
      } else if (type === "b") {
        value = rawValue === "1" ? "TRUE" : rawValue === "0" ? "FALSE" : "";
      } else {
        value = rawValue !== undefined ? numberText(decodeXmlText(rawValue)) : "";
      }

      while (cells.length < col) cells.push("");
      cells[col] = value;
    }

    while (rows.length < rowIndex) rows.push([]);
    rows[rowIndex] = cells;
  }

  return rows;
}

function resolvePath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== ".") parts.push(segment);
  }
  return parts.join("/");
}

/** Reads every worksheet of an .xlsx file, in workbook order. */
export async function readXlsx(buffer: ArrayBuffer | Uint8Array): Promise<XlsxSheet[]> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const entries = readZipDirectory(bytes);
  const read = async (path: string) => {
    const entry = entries.get(path);
    return entry ? readEntry(bytes, entry) : null;
  };

  const workbook = await read("xl/workbook.xml");
  if (!workbook) throw new Error("This file is not an Excel workbook (.xlsx).");
  const rels = (await read("xl/_rels/workbook.xml.rels")) ?? "";
  const sharedXml = await read("xl/sharedStrings.xml");
  const sharedStrings = sharedXml ? parseSharedStrings(sharedXml) : [];

  const targets = new Map<string, string>();
  for (const match of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attribute(match[0], "Id");
    const target = attribute(match[0], "Target");
    if (id && target) targets.set(id, resolvePath("xl/workbook.xml", target));
  }

  const sheets: XlsxSheet[] = [];
  for (const match of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attribute(match[0], "name") ?? `Sheet${sheets.length + 1}`;
    const relId = attribute(match[0], "r:id");
    const state = attribute(match[0], "state");
    if (state === "hidden" || state === "veryHidden") continue;
    const path = (relId && targets.get(relId)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const xml = await read(path);
    if (xml) sheets.push({ name, rows: parseWorksheet(xml, sharedStrings) });
  }

  if (sheets.length === 0) throw new Error("The workbook has no readable worksheets.");
  return sheets;
}
