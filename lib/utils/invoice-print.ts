/**
 * Printing an invoice.
 *
 * The invoice is copied into a dedicated container (#invoice-print-root) right
 * before printing, and everything else on the page is removed from print with
 * `display: none` (see the print rules in app/globals.css). The copy is in the
 * normal document flow with no fixed height or overflow clipping, so a long
 * invoice continues onto as many pages as it needs: the item table header is
 * repeated on each page, rows are not split across pages, and pages are
 * numbered.
 *
 * Works for the Print button and for the browser's own Print (Ctrl+P), which
 * both fire `beforeprint`.
 */

export const PRINT_ROOT_ID = "invoice-print-root";
export const PRINTING_CLASS = "printing-invoice";

/** Puts a print-ready copy of `source` on the page. Returns false when there is nothing to print. */
export function prepareInvoicePrint(source: HTMLElement | null, doc: Document = document): boolean {
  if (!source) return false;
  cleanupInvoicePrint(doc);

  const copy = source.cloneNode(true) as HTMLElement;
  copy.removeAttribute("id");
  copy.classList.add("invoice-print-copy");
  // Screen-only controls (edit/delete payment buttons, notices).
  copy.querySelectorAll(".invoice-actions").forEach((node) => node.remove());
  // Lazy images that were never scrolled into view would print blank.
  copy.querySelectorAll("img").forEach((img) => {
    img.loading = "eager";
    img.removeAttribute("loading");
  });

  const root = doc.createElement("div");
  root.id = PRINT_ROOT_ID;
  root.appendChild(copy);
  doc.body.appendChild(root);
  doc.documentElement.classList.add(PRINTING_CLASS);
  return true;
}

export function cleanupInvoicePrint(doc: Document = document): void {
  doc.getElementById(PRINT_ROOT_ID)?.remove();
  doc.documentElement.classList.remove(PRINTING_CLASS);
}
