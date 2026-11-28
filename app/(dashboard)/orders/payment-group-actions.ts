"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { fetchInvoiceGroup } from "@/lib/supabase/queries";
import { getPaymentPosition } from "@/lib/utils/payment-status";
import { PAYMENT_METHODS } from "@/lib/utils/payment-validation";
import { formatCurrency } from "@/lib/utils/format";

/**
 * Payments for a combined invoice. The entries on the invoice are always
 * worked out here on the server (same FB Name, same stage — see
 * lib/utils/invoice-group.ts), never taken from the browser, and the
 * record_group_payment function (migration 0037) splits the amount over them.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PaymentGroupEntry {
  id: string;
  orderNumber: string;
  label: string;
  total: number;
  paid: number;
  balance: number;
}

export type PaymentGroupResult =
  | {
      ok: true;
      fbName: string;
      /** Entries that can take a payment, oldest first. */
      entries: PaymentGroupEntry[];
      /** Every entry on the invoice (some may already be fully paid). */
      entryCount: number;
      total: number;
      paid: number;
      balance: number;
    }
  | { ok: false; message: string };

async function loadGroupEntries(orderId: string) {
  const group = await fetchInvoiceGroup(orderId);
  if (!group) return null;
  const entries = group.entries.filter((entry) => entry.status !== "cancelled");
  return { group, entries };
}

/** The combined invoice an order belongs to, with each entry's balance. */
export async function loadPaymentGroup(orderId: string): Promise<PaymentGroupResult> {
  if (!UUID_PATTERN.test(orderId)) return { ok: false, message: "Invalid order id." };
  try {
    const loaded = await loadGroupEntries(orderId);
    if (!loaded) return { ok: false, message: "This order no longer exists." };
    const { group, entries } = loaded;
    const rows = entries.map((entry) => {
      const money = getPaymentPosition(entry);
      return {
        id: entry.id,
        orderNumber: entry.order_number,
        label:
          (entry.items ?? [])
            .map((item) => `${item.product?.sku ? `[${item.product.sku}] ` : ""}${item.product?.name ?? "Item"}`)
            .join(", ") || "—",
        total: money.grandTotal,
        paid: money.totalPaid,
        balance: money.balance,
      };
    });
    const sum = (pick: (row: PaymentGroupEntry) => number) =>
      Math.round(rows.reduce((total, row) => total + pick(row), 0) * 100) / 100;
    return {
      ok: true,
      fbName: group.primary.customer?.fb_name?.trim() || "",
      entries: rows.filter((row) => row.balance > 0),
      entryCount: rows.length,
      total: sum((row) => row.total),
      paid: sum((row) => row.paid),
      balance: sum((row) => row.balance),
    };
  } catch {
    return { ok: false, message: "Could not load the invoice balance." };
  }
}

export type InvoicePaymentResult =
  | { ok: true; message: string; remainingBalance: number; allocations: { orderNumber: string; amount: number }[] }
  | { ok: false; message: string };

function paymentGroupError(error: { code?: string; message?: string } | null): string {
  const message = error?.message ?? "";
  if (error?.code === "42501" || /not authorized|row-level security/i.test(message)) {
    return "You are not authorized to record payments.";
  }
  if (/function .*record_group_payment|could not find the function/i.test(message)) {
    return "Combined payments are not set up in the database yet. Apply migration 0037 first.";
  }
  const exceed = /combined remaining balance of ([\d.]+)/i.exec(message);
  if (exceed) return `The amount cannot be more than the invoice balance of ${formatCurrency(Number(exceed[1]))}.`;
  if (/exceed.*remaining balance/i.test(message)) return "The amount cannot be more than the remaining balance.";
  if (/greater than zero/i.test(message)) return "Enter an amount greater than zero.";
  if (/valid payment method/i.test(message)) return "Select a valid payment method.";
  if (/cancelled orders/i.test(message)) return "Payments cannot be recorded for cancelled orders.";
  if (/one customer/i.test(message)) return "A combined payment must be for one customer.";
  if (/not found/i.test(message)) return "This order no longer exists. Refresh and try again.";
  return "Could not record the payment. Please try again.";
}

/**
 * Records one payment for the whole invoice `orderId` is on. With a single
 * entry this is a normal payment on that order.
 */
export async function recordInvoicePayment(
  orderId: string,
  input: { amount: number; method: string; reference?: string; notes?: string }
): Promise<InvoicePaymentResult> {
  if (!UUID_PATTERN.test(orderId)) return { ok: false, message: "Invalid order id." };
  const amount = Math.round(Number(input.amount) * 100) / 100;
  const method = String(input.method ?? "").trim();
  const reference = String(input.reference ?? "").trim();
  const notes = String(input.notes ?? "").trim();
  if (!Number.isFinite(amount) || amount < 0) return { ok: false, message: "Enter a valid amount." };
  if (!(PAYMENT_METHODS as readonly string[]).includes(method)) return { ok: false, message: "Select a payment method." };
  if (reference.length > 100) return { ok: false, message: "Reference must be 100 characters or fewer." };
  if (notes.length > 1000) return { ok: false, message: "Notes must be 1,000 characters or fewer." };

  let loaded;
  try {
    loaded = await loadGroupEntries(orderId);
  } catch {
    return { ok: false, message: "Could not load the invoice balance." };
  }
  if (!loaded) return { ok: false, message: "This order no longer exists." };

  // The order itself, plus every other entry on its invoice that still owes money (oldest first).
  const ids = loaded.entries
    .filter((entry) => entry.id === orderId || getPaymentPosition(entry).balance > 0)
    .map((entry) => entry.id);
  const numbers = new Map(loaded.entries.map((entry) => [entry.id, entry.order_number]));

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_group_payment", {
    p_order_ids: ids,
    p_amount: amount,
    p_payment_method: method,
    p_reference_number: reference || null,
    p_notes: notes || null,
  });
  if (error) return { ok: false, message: paymentGroupError(error) };

  const rows = (data ?? []) as { order_id: string; amount: number; remaining_balance: number; fully_paid: boolean }[];
  const allocations = rows.map((row) => ({ orderNumber: numbers.get(row.order_id) ?? "", amount: Number(row.amount) }));

  for (const path of ["/orders/reserved", "/orders/paid", "/orders/booking", "/orders/shipped", "/orders", "/collections", "/dashboard"]) {
    revalidatePath(path);
  }
  for (const id of ids) {
    revalidatePath(`/orders/${id}`);
    revalidatePath(`/orders/${id}/invoice`);
  }

  const after = await loadPaymentGroup(orderId);
  const remainingBalance = after.ok ? after.balance : 0;
  const spread = allocations.length > 1 ? ` across ${allocations.length} entries` : "";
  return {
    ok: true,
    allocations,
    remainingBalance,
    message:
      remainingBalance > 0
        ? `Payment of ${formatCurrency(amount)} recorded${spread}. Invoice balance: ${formatCurrency(remainingBalance)}.`
        : `Payment of ${formatCurrency(amount)} recorded${spread}. The invoice is now fully paid.`,
  };
}
