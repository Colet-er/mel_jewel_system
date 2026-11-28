/**
 * Which workflow step an entry is ready for, and which other entries of the
 * same customer travel in the same parcel. The database enforces the same
 * rules (migration 0036); these drive what the UI offers.
 */

import type { Order } from "@/types";
import { formatCurrency } from "@/lib/utils/format";
import { getPaymentPosition } from "@/lib/utils/payment-status";
import { fbNameKey } from "@/lib/utils/invoice-group";

export interface RelatedEntryInfo {
  id: string;
  label: string;
  detail: string;
}

/** Paid, RTO (re-booking), or a reservation with at least a downpayment. */
export function canBook(order: Order): boolean {
  if (order.archived_at) return false;
  if (order.status === "paid" || order.status === "rto") return true;
  return order.status === "reserved" && getPaymentPosition(order).totalPaid > 0;
}

export function canShip(order: Order): boolean {
  return !order.archived_at && order.status === "booked";
}

/** Shipped orders move on by balance: none → Completed, some → Branch Collect. */
export function nextShippedStage(order: Order): "completed" | "branch_collect" | null {
  if (order.status !== "shipped") return null;
  return getPaymentPosition(order).balance > 0.005 ? "branch_collect" : "completed";
}

export function describeEntry(order: Order): RelatedEntryInfo {
  const items = (order.items ?? [])
    .map((item) => `${item.product?.sku ? `[${item.product.sku}] ` : ""}${item.product?.name ?? "Item"}`)
    .join(", ");
  return {
    id: order.id,
    label: items || "—",
    detail: `Order ${order.order_number} · ${formatCurrency(getPaymentPosition(order).grandTotal)}`,
  };
}

function sameCustomer(a: Order, b: Order): boolean {
  const key = fbNameKey(a.customer?.fb_name);
  return key !== null && key === fbNameKey(b.customer?.fb_name);
}

/** Other entries of this customer that can be booked in the same LBC booking. */
export function bookingCompanions(primary: Order, entries: Order[]): RelatedEntryInfo[] {
  return entries
    .filter((entry) => entry.id !== primary.id && sameCustomer(primary, entry) && canBook(entry))
    // An RTO re-booking and a first booking are different parcels.
    .filter((entry) => (entry.status === "rto") === (primary.status === "rto"))
    .map(describeEntry);
}

/** Other booked entries with the same booking reference (same parcel). */
export function shippingCompanions(primary: Order, entries: Order[]): RelatedEntryInfo[] {
  const ref = primary.booking_reference?.trim().toLowerCase();
  if (!ref) return [];
  return entries
    .filter(
      (entry) =>
        entry.id !== primary.id &&
        canShip(entry) &&
        sameCustomer(primary, entry) &&
        entry.booking_reference?.trim().toLowerCase() === ref
    )
    .map(describeEntry);
}
