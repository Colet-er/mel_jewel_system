/**
 * Invoice consolidation.
 *
 * Orders ("entries") are stored and listed separately, but an invoice compiles
 * every entry of the same FB Name that is at the same stage:
 *   - open:    reserved + paid (unpaid and partly/fully paid entries are billed together)
 *   - booked, shipped, claimed, rto: each on its own
 *   - cancelled: never combined (a cancelled entry's invoice shows only itself)
 * Archived entries are never included (the query filters them).
 *
 * Each entry's items stay individual lines on the invoice; nothing is merged
 * by item name. Different FB Names are never combined.
 */

import type { Order, OrderStatus } from "@/types";

export type InvoiceStage = "open" | "booked" | "shipped" | "branch_collect" | "claimed" | "completed" | "rto" | "cancelled";

export function invoiceStage(status: OrderStatus): InvoiceStage {
  if (status === "reserved" || status === "paid") return "open";
  return status;
}

/** Statuses that are billed together with an entry in `stage`. */
export function invoiceStageStatuses(stage: InvoiceStage): OrderStatus[] {
  return stage === "open" ? ["reserved", "paid"] : [stage];
}

/** FB name compare key: case-insensitive, single spaces; null when blank. */
export function fbNameKey(value: string | null | undefined): string | null {
  const key = (value ?? "").replace(/[​-‍﻿]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  return key === "" ? null : key;
}

/** Whether `candidate` belongs on the same invoice as `primary`. */
export function belongsOnInvoice(primary: Order, candidate: Order): boolean {
  if (candidate.id === primary.id) return true;
  if (candidate.archived_at) return false;
  if (primary.status === "cancelled" || candidate.status === "cancelled") return false;
  const key = fbNameKey(primary.customer?.fb_name);
  if (!key || fbNameKey(candidate.customer?.fb_name) !== key) return false;
  return invoiceStage(candidate.status) === invoiceStage(primary.status);
}

function byCreation(a: Order, b: Order): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return (a.order_number ?? "").localeCompare(b.order_number ?? "");
}

export interface InvoiceGroup {
  /** The entry the invoice was opened from. */
  primary: Order;
  /** Every entry on the invoice, oldest first (always includes primary). */
  entries: Order[];
  /** One Order-shaped object holding all entries' items and payments, for the invoice view. */
  combined: Order;
}

/**
 * Builds the invoice for `primary` from the candidate entries. Candidates that
 * do not belong (other FB Name, other stage, cancelled, archived) are ignored,
 * so a broad query can never leak another customer's items onto the invoice.
 */
export function buildInvoiceGroup(primary: Order, candidates: Order[]): InvoiceGroup {
  const seen = new Set<string>();
  const entries = [primary, ...candidates]
    .filter((order) => {
      if (seen.has(order.id) || !belongsOnInvoice(primary, order)) return false;
      seen.add(order.id);
      return true;
    })
    .sort(byCreation);

  const sum = (pick: (order: Order) => number) =>
    Math.round(entries.reduce((total, order) => total + pick(order), 0) * 100) / 100;

  const combined: Order = {
    ...primary,
    // Invoice date = when the first entry on it was recorded.
    created_at: entries[0]?.created_at ?? primary.created_at,
    total_amount: sum((order) => Number(order.total_amount)),
    discount: sum((order) => Number(order.discount ?? 0)),
    shipping_fee: sum((order) => Number(order.shipping_fee ?? 0)),
    // Each entry's items in its own saved order, entries oldest first. No merging.
    items: entries.flatMap((order) => order.items ?? []),
    payments: entries.flatMap((order) => order.payments ?? []),
  };

  return { primary, entries, combined };
}
