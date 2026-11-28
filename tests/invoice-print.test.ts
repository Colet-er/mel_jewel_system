// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { PRINTING_CLASS, PRINT_ROOT_ID, cleanupInvoicePrint, prepareInvoicePrint } from "@/lib/utils/invoice-print";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function mountInvoice(rows: number) {
  document.body.innerHTML = `
    <div id="app"><p>Dashboard</p></div>
    <div id="invoice-document" class="overflow-hidden">
      <table><thead><tr><th>Code</th></tr></thead>
        <tbody>${Array.from({ length: rows }, (_, i) => `<tr><td>MR-${i + 1}</td></tr>`).join("")}</tbody>
      </table>
      <span class="invoice-actions"><button>Edit payment</button></span>
      <img src="proof.png" loading="lazy" alt="proof" />
    </div>`;
  return document.getElementById("invoice-document");
}

afterEach(() => cleanupInvoicePrint());

describe("invoice printing", () => {
  it("puts a full copy of a long invoice on the page for printing", () => {
    const source = mountInvoice(120);
    expect(prepareInvoicePrint(source)).toBe(true);
    const root = document.getElementById(PRINT_ROOT_ID)!;
    expect(root.parentElement).toBe(document.body);
    expect(root.querySelectorAll("tbody tr")).toHaveLength(120);
    expect(root.querySelector("thead")).not.toBeNull();
    expect(document.documentElement.classList.contains(PRINTING_CLASS)).toBe(true);
  });

  it("drops screen-only controls, avoids duplicate ids, and loads images eagerly", () => {
    prepareInvoicePrint(mountInvoice(3));
    const copy = document.getElementById(PRINT_ROOT_ID)!.firstElementChild!;
    expect(copy.classList.contains("invoice-print-copy")).toBe(true);
    expect(copy.getAttribute("id")).toBeNull();
    expect(copy.querySelector(".invoice-actions")).toBeNull();
    expect(copy.querySelector("img")?.getAttribute("loading")).toBeNull();
    // The on-screen invoice is untouched.
    expect(document.querySelector("#invoice-document .invoice-actions")).not.toBeNull();
  });

  it("replaces an earlier copy and cleans up after printing", () => {
    const source = mountInvoice(2);
    prepareInvoicePrint(source);
    prepareInvoicePrint(source);
    expect(document.querySelectorAll(`#${PRINT_ROOT_ID}`)).toHaveLength(1);
    cleanupInvoicePrint();
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
    expect(document.documentElement.classList.contains(PRINTING_CLASS)).toBe(false);
    expect(prepareInvoicePrint(null)).toBe(false);
  });

  it("print styles let the invoice run onto more pages instead of clipping it", () => {
    const css = readFileSync(join(process.cwd(), "app", "globals.css"), "utf8");
    const print = css.slice(css.indexOf("@media print"));
    expect(print).toContain("html.printing-invoice body > *:not(#invoice-print-root)");
    expect(print).toContain("display: table-header-group");
    expect(print).toContain("break-inside: avoid");
    expect(print).toContain("overflow: visible !important");
    expect(print).toContain('counter(page) " of " counter(pages)');
    // The old rules pinned the invoice to one page (absolute + inset) and hid the app with visibility.
    expect(print).not.toMatch(/#invoice-document\s*\{[^}]*position:\s*absolute/);
    expect(print).not.toContain("visibility: hidden");
  });
});
