/**
 * How a completed transaction was settled, read from the actual payment
 * records — never assumed from the page or status alone.
 *
 * - "cod":         paid in full, and part of it was collected on delivery /
 *                  at the branch (a COD payment, or any payment recorded
 *                  after the order went to Branch Collect).
 * - "fully_paid":  paid in full before completion, with no COD collection.
 * - "with_balance": money is still owed (e.g. a legacy order claimed before
 *                  the Branch Collect step existed). Shown as-is, never as paid.
 */

import type { Order } from "@/types";
import { getPaymentPosition } from "@/lib/utils/payment-status";

export type Settlement = "fully_paid" | "cod" | "with_balance";

export const SETTLEMENT_LABELS: Record<Settlement, string> = {
  fully_paid: "Fully Paid",
  cod: "COD",
  with_balance: "With Balance",
};

export function classifySettlement(
  order: Pick<Order, "total_amount" | "shipping_fee" | "payments" | "branch_collect_at">
): Settlement {
  const money = getPaymentPosition(order);
  if (money.balance > 0.005) return "with_balance";

  const branchAt = order.branch_collect_at ? Date.parse(order.branch_collect_at) : null;
  const collectedOnDelivery = (order.payments ?? []).some((payment) => {
    if (Number(payment.amount) <= 0) return false;
    if ((payment.payment_method ?? "").toUpperCase() === "COD") return true;
    return branchAt !== null && payment.created_at ? Date.parse(payment.created_at) >= branchAt : false;
  });
  return collectedOnDelivery ? "cod" : "fully_paid";
}

/** Number of individual item entries (lines) on an order — identical names are counted separately. */
export function itemEntryCount(order: Pick<Order, "items">): number {
  return (order.items ?? []).length;
}
