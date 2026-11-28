/**
 * Payment status shown on View Order, the Paid page, and the invoice.
 *
 * It is derived only from money: the order's grand total (items − discount +
 * shipping fee, i.e. orders.total_amount + orders.shipping_fee) compared with
 * the sum of recorded payments. The lifecycle status (reserved / paid / booked /
 * shipped / …) is a separate thing and is shown separately.
 */

export type PaymentStatus = "fully_paid" | "paid_with_balance" | "unpaid";

const EPSILON = 0.005;

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  fully_paid: "Fully Paid",
  paid_with_balance: "Paid with Balance",
  unpaid: "Unpaid",
};

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export interface PaymentPosition {
  grandTotal: number;
  totalPaid: number;
  balance: number;
  status: PaymentStatus;
}

export function getPaymentStatus(grandTotal: number, totalPaid: number): PaymentStatus {
  const total = Number.isFinite(grandTotal) ? grandTotal : 0;
  const paid = Number.isFinite(totalPaid) ? totalPaid : 0;
  if (paid > EPSILON && paid >= total - EPSILON) return "fully_paid";
  if (paid > EPSILON) return "paid_with_balance";
  return "unpaid";
}

/**
 * Money picture of an order. `totalAmount` is orders.total_amount, which the
 * database already stores net of the discount, so the discount must NOT be
 * subtracted again here.
 */
export function getPaymentPosition(order: {
  total_amount: number | string;
  shipping_fee?: number | string | null;
  payments?: { amount: number | string }[] | null;
}): PaymentPosition {
  const grandTotal = round2(Number(order.total_amount) + Number(order.shipping_fee ?? 0));
  const totalPaid = round2((order.payments ?? []).reduce((sum, payment) => sum + Number(payment.amount), 0));
  return {
    grandTotal,
    totalPaid,
    balance: Math.max(round2(grandTotal - totalPaid), 0),
    status: getPaymentStatus(grandTotal, totalPaid),
  };
}

/**
 * Order statuses whose name or payment label contains the search term, so a
 * search for "fully paid", "with balance", "reserved", "shipped"… also matches
 * by status. Used by the order search RPC.
 */
export function statusesMatchingTerm(term: string): string[] {
  const value = term.trim().toLowerCase();
  if (value.length < 3) return [];
  const labels: Record<string, string[]> = {
    reserved: ["reserved", "unpaid", "paid with balance", "with balance", "with downpayment"],
    paid: ["paid", "fully paid"],
    booked: ["booked", "booking"],
    shipped: ["shipped"],
    branch_collect: ["branch collect"],
    claimed: ["claimed", "completed"],
    completed: ["completed"],
    cancelled: ["cancelled", "canceled"],
    rto: ["rto", "return to origin"],
  };
  return Object.entries(labels)
    .filter(([, names]) => names.some((name) => name.includes(value) || value === name))
    .map(([status]) => status);
}
