import type { Order } from "@/types";
import { formatCurrency, formatDate } from "@/lib/utils/format";
import { isCodType, isPasabuyType } from "@/lib/utils/reservation-type";

/**
 * Single source of truth for invoice templates and payment-message copy.
 * Template selection is derived from order type + the payment ledger
 * (valid order_payments records only) — never from UI text.
 */

export const BUSINESS_NAME = "DAILY PEARLS PH";

export type InvoicePaymentState = "none" | "partial" | "fully-paid";

export type InvoiceTemplate =
  | "regular-initial"
  | "regular-downpayment"
  | "regular-full"
  | "pasabuy-initial"
  | "pasabuy-downpayment"
  | "pasabuy-full"
  | "cod";

export interface InvoiceItemLine {
  name: string;
  sku: string | null;
  quantity: number;
  amount: number;
}

export interface InvoiceSummary {
  customerName: string;
  /** FB name: the primary customer/order identifier, or null when not recorded. */
  fbName: string | null;
  date: string;
  items: InvoiceItemLine[];
  /** Item total before discounts (sum of line amounts). */
  subtotal: number;
  discount: number;
  shippingFee: number;
  /** Net order total: subtotal − discount + shipping fee. */
  totalAmount: number;
  downpayment: number;
  balancePayments: number;
  /** Every valid ledger payment recorded for this order. */
  totalPaid: number;
  /** Total Amount − valid payments, never negative. */
  amountDue: number;
}

export type InvoiceTransactionLabel =
  | "REGULAR"
  | "COD"
  | "CASH ON DELIVERY (COD)"
  | "PASABUY"
  | "FULLY PAID";

export type InvoiceStatusLabel =
  | "Reserved"
  | "Paid with Balance"
  | "Fully Paid"
  | "COD"
  | "Cancelled"
  | "Booked"
  | "Shipped";

export interface ShippingDetails {
  /** Recipient name, or null when not recorded. */
  name: string | null;
  phone: string | null;
  address: string | null;
}

/** Placeholder the database uses when a reservation had neither FB nor customer name. */
const PLACEHOLDER_NAMES = new Set(["guest customer"]);

/**
 * Recipient details for the invoice / View Order, from the order's customer
 * record. Blank values come back as null so screens can say "Not provided"
 * instead of showing an empty or substituted value.
 */
export function getShippingDetails(
  customer: { name?: string | null; phone?: string | null; address?: string | null } | null | undefined
): ShippingDetails {
  const clean = (value: string | null | undefined) => {
    const trimmed = (value ?? "").trim();
    return trimmed === "" || trimmed === "—" ? null : trimmed;
  };
  const name = clean(customer?.name);
  return {
    name: name && !PLACEHOLDER_NAMES.has(name.toLowerCase()) ? name : null,
    phone: clean(customer?.phone),
    address: clean(customer?.address),
  };
}

/** Sum of every recorded payment row — downpayments plus balances. */
export function totalValidPayments(order: Order): number {
  return (order.payments ?? []).reduce(
    (sum, payment) => sum + Number(payment.amount),
    0
  );
}

const EPSILON = 0.005;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Check if an order is configured as Cash on Delivery */
export function isCodOrder(order: Order): boolean {
  if (isCodType(order.reservation_type)) return true;
  return (order.payments ?? []).some(
    (p) => p.payment_method?.trim().toUpperCase() === "COD"
  );
}

/** Builds the full money/item picture of an order from real data. */
export function buildInvoiceSummary(order: Order): InvoiceSummary {
  const discount = Number(order.discount ?? 0);
  const shippingFee = Number(order.shipping_fee ?? 0);
  const items = (order.items ?? []).map((item) => {
    const storedLineTotal = Number(item.line_total);
    const amount = Number.isFinite(storedLineTotal)
      ? storedLineTotal
      : item.quantity * Number(item.unit_price);

    return {
      name: item.product?.name ?? "Item",
      sku: item.product?.sku ?? null,
      quantity: item.quantity,
      amount: round2(amount),
    };
  });
  const subtotal = round2(
    items.reduce((sum, item) => sum + item.amount, 0)
  );
  const totalAmount = round2(subtotal + shippingFee - discount);
  const downpayment = round2(
    (order.payments ?? [])
      .filter((payment) => payment.kind === "downpayment")
      .reduce((sum, payment) => sum + Number(payment.amount), 0)
  );
  const balancePayments = round2(
    (order.payments ?? [])
      .filter((payment) => payment.kind === "balance")
      .reduce((sum, payment) => sum + Number(payment.amount), 0)
  );
  const totalPaid = round2(downpayment + balancePayments);

  return {
    customerName: order.customer?.name ?? "—",
    fbName: order.customer?.fb_name?.trim() || null,
    date: formatDate(order.created_at),
    items,
    subtotal,
    discount,
    shippingFee,
    totalAmount,
    downpayment,
    balancePayments,
    totalPaid,
    amountDue: Math.max(round2(totalAmount - totalPaid), 0),
  };
}

/**
 * Transaction wording is derived from reservation type and payment balance.
 * If an order is COD and not fully paid yet, the footer/transaction label is COD.
 */
export function getInvoiceTransactionLabel(
  order: Order,
  summary = buildInvoiceSummary(order)
): InvoiceTransactionLabel {
  const isCod = isCodOrder(order);
  const isNotFullyPaid = summary.amountDue > EPSILON;
  const paymentState = detectPaymentState(summary);

  if (isCod && isNotFullyPaid) {
    return "COD";
  }
  if (paymentState === "fully-paid") {
    return "FULLY PAID";
  }
  if (isCod) {
    return "COD";
  }
  if (isPasabuyType(order.reservation_type)) {
    return "PASABUY";
  }
  return "REGULAR";
}

/** Lifecycle status takes precedence, then the real payment/type state. */
export function getInvoiceStatusLabel(
  order: Order,
  summary = buildInvoiceSummary(order)
): InvoiceStatusLabel {
  if (order.status === "cancelled") return "Cancelled";
  if (order.status === "booked") return "Booked";
  if (order.status === "shipped") return "Shipped";

  const isCod = isCodOrder(order);
  const isNotFullyPaid = summary.amountDue > EPSILON;
  const paymentState = detectPaymentState(summary);

  if (isCod && isNotFullyPaid) {
    return "COD";
  }
  if ((order.status === "paid" || paymentState === "fully-paid") && !isNotFullyPaid) {
    return "Fully Paid";
  }
  if (paymentState === "partial") return "Paid with Balance";
  return "Reserved";
}

/**
 * Payment state comes strictly from valid payment records compared
 * against the grand total — not from status text or UI labels.
 */
export function detectPaymentState(summary: InvoiceSummary): InvoicePaymentState {
  if (summary.totalPaid >= summary.totalAmount - EPSILON) {
    return summary.totalAmount > 0 || summary.totalPaid > 0 ? "fully-paid" : "none";
  }
  if (summary.totalPaid > EPSILON) return "partial";
  return "none";
}

/** Order type + payment state → the template to render/copy. */
export function resolveInvoiceTemplate(order: Order): InvoiceTemplate {
  const isCod = isCodOrder(order);
  const summary = buildInvoiceSummary(order);
  const isNotFullyPaid = summary.amountDue > EPSILON;

  if (isCod && isNotFullyPaid) return "cod";

  const state = detectPaymentState(summary);
  const type = order.reservation_type ?? "regular";
  const prefix = isPasabuyType(type) ? "pasabuy" : "regular";
  if (state === "fully-paid") return `${prefix}-full` as InvoiceTemplate;
  if (state === "partial") return `${prefix}-downpayment` as InvoiceTemplate;
  if (isCod) return "cod";
  return `${prefix}-initial` as InvoiceTemplate;
}

/* ------------------------------------------------------------------ */
/* Fixed copy messages (verbatim business-approved texts).            */
/* ------------------------------------------------------------------ */

export const REGULAR_COPY_MESSAGES = {
  initial:
    "💖 PAYMENT REMINDER\n\nTo process your order, we require a minimum downpayment of ₱500 before we can ship your item. Full payment is appreciated.\n\n🚚 Free shipping is available via LBC only. If you prefer a different courier, the corresponding shipping fee will apply.\n\nThank you! We look forward to processing your order.",
  downpayment:
    "Thank you for your downpayment. We have successfully received your payment and your order is now confirmed for processing.\n\nYour remaining balance will be payable upon delivery (Cash on Delivery/COD). Once your order has been shipped, we will send you the tracking number for your reference.\n\nThank you for choosing Daily Pearls PH. We truly appreciate your trust and support! 💖",
  full: "Thank you! We have successfully received your full payment.\n\nYour order is now confirmed and will be prepared for shipment. Once your parcel has been dispatched, we will send you the tracking number for your reference.\n\nThank you for choosing Daily Pearls PH. We sincerely appreciate your trust and support, and we hope you enjoy your purchase! 💖",
} as const;

export const REGULAR_COPY_BUTTONS = [
  { id: "initial", label: "Initial Invoice", message: REGULAR_COPY_MESSAGES.initial },
  { id: "downpayment", label: "Downpayment", message: REGULAR_COPY_MESSAGES.downpayment },
  { id: "full", label: "Full Payment", message: REGULAR_COPY_MESSAGES.full },
] as const;

/* ------------------------------------------------------------------ */
/* Contextual (auto-selected) messages with real order data.          */
/* ------------------------------------------------------------------ */

function pasabuyHeader(summary: InvoiceSummary): string {
  const lines = [
    summary.fbName ? `FB Name: ${summary.fbName}` : `Customer: ${summary.customerName}`,
    `Date: ${summary.date}`,
    ...summary.items.map(
      (item) =>
        `Item: ${item.name}${item.sku ? ` (${item.sku})` : ""} × ${item.quantity} — ${formatCurrency(item.amount)}`
    ),
  ];
  return lines.join("\n");
}

function buildPasabuyInitialMessage(summary: InvoiceSummary): string {
  return [
    "🛍️ PASABUY ORDER SUMMARY",
    "",
    pasabuyHeader(summary),
    "",
    `Total Amount to Pay: ${formatCurrency(summary.totalAmount)}`,
    "",
    REGULAR_COPY_MESSAGES.initial,
  ].join("\n");
}

function buildPasabuyDownpaymentMessage(summary: InvoiceSummary): string {
  return [
    "✅ DOWNPAYMENT RECEIVED",
    "",
    pasabuyHeader(summary),
    "",
    `Total Amount: ${formatCurrency(summary.totalAmount)}`,
    `Less Payment: −${formatCurrency(summary.totalPaid)}`,
    `Remaining Balance / Amount to Pay: ${formatCurrency(summary.amountDue)}`,
    "",
    REGULAR_COPY_MESSAGES.downpayment,
  ].join("\n");
}

function buildPasabuyFullyPaidMessage(summary: InvoiceSummary): string {
  return [
    "🎉 PASABUY ORDER FULLY PAID",
    "",
    pasabuyHeader(summary),
    "",
    `Total Amount: ${formatCurrency(summary.totalAmount)}`,
    `Less Payment: −${formatCurrency(summary.totalPaid)}`,
    `Remaining Balance: ${formatCurrency(0)}`,
    "",
    REGULAR_COPY_MESSAGES.full,
  ].join("\n");
}

function buildCodMessage(summary: InvoiceSummary): string {
  return [
    "📦 COD ORDER SUMMARY",
    "",
    pasabuyHeader(summary),
    "",
    `Total Amount: ${formatCurrency(summary.totalAmount)}`,
    `Less Valid Payments: −${formatCurrency(summary.totalPaid)}`,
    `Amount Due (Cash on Delivery): ${formatCurrency(summary.amountDue)}`,
    "",
    `Please prepare ${formatCurrency(summary.amountDue)} upon delivery. Once your parcel has been dispatched, we will send you the tracking number for your reference.`,
    "",
    "Thank you for choosing Daily Pearls PH. We truly appreciate your trust and support! 💖",
  ].join("\n");
}

/** Message text for a template, using real invoice/payment data. */
export function getInvoiceMessage(
  template: InvoiceTemplate,
  summary: InvoiceSummary
): string {
  switch (template) {
    case "regular-initial":
      return REGULAR_COPY_MESSAGES.initial;
    case "regular-downpayment":
      return REGULAR_COPY_MESSAGES.downpayment;
    case "regular-full":
    case "pasabuy-full":
      return template === "pasabuy-full"
        ? buildPasabuyFullyPaidMessage(summary)
        : REGULAR_COPY_MESSAGES.full;
    case "pasabuy-initial":
      return buildPasabuyInitialMessage(summary);
    case "pasabuy-downpayment":
      return buildPasabuyDownpaymentMessage(summary);
    case "cod":
      return buildCodMessage(summary);
  }
}

/** Auto-selects the correct template for an order and returns its copy message. */
export function buildOrderMessage(order: Order): string {
  return getInvoiceMessage(resolveInvoiceTemplate(order), buildInvoiceSummary(order));
}
