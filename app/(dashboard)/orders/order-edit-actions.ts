"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { round2 } from "@/lib/utils/reservation-validation";
import { PAYMENT_METHODS } from "@/lib/utils/payment-validation";
import { validateOrderItemEdit } from "@/lib/utils/order-edit-validation";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OrderEditResult =
  | { ok: true; grandTotal: number; totalPaid: number; remainingBalance: number }
  | { ok: false; message: string };

interface MoneyRow {
  order_id: string;
  grand_total: number;
  total_paid: number;
  remaining_balance: number;
}

/** Maps errors raised by the 0033 editing RPCs to staff-facing messages. */
function editErrorMessage(error: { code?: string; message?: string } | null, fallback: string): string {
  const message = error?.message ?? "";
  if (error?.code === "42501" || /not authorized|row-level security/i.test(message)) {
    return "You are not authorized to change this order.";
  }
  if (/function .* does not exist|could not find the function/i.test(message)) {
    return "Order editing is not set up in the database yet. Apply migration 0033 first.";
  }
  if (/before the order ships/i.test(message)) return "Items can only be changed before the order is shipped.";
  if (/at least one item/i.test(message)) return "An order must keep at least one item. Cancel the order instead.";
  if (/Recorded payments exceed/i.test(message)) {
    return "The new total would be lower than the payments already recorded. Edit or delete a payment first.";
  }
  if (/Discount cannot exceed/i.test(message)) return "The order's discount would be larger than the items' total.";
  if (/Downpayment cannot exceed/i.test(message)) return "The downpayment cannot be more than the order's remaining amount.";
  if (/Several downpayment records/i.test(message)) {
    return "This order has several downpayment records. Edit or delete them one by one in the Payments section.";
  }
  if (/payment method is required/i.test(message)) return "Select a payment method for the downpayment.";
  if (/valid payment method/i.test(message)) return "Select a valid payment method.";
  if (/cancelled orders/i.test(message)) return "Cancelled orders cannot be changed.";
  if (/Item not found|Order not found/i.test(message)) return "This order or item no longer exists. Refresh and try again.";
  if (/foreign key/i.test(message)) return "This item is linked to another record and cannot be removed.";
  return fallback;
}

function revalidateOrder(orderId: string) {
  revalidatePath(`/orders/${orderId}`);
  revalidatePath(`/orders/${orderId}/invoice`);
  revalidatePath("/orders/reserved");
  revalidatePath("/orders/paid");
  revalidatePath("/orders/booking");
  revalidatePath("/orders");
  revalidatePath("/dashboard");
}

function toResult(data: unknown): OrderEditResult | null {
  const row = (data as MoneyRow[] | null)?.[0];
  if (!row) return null;
  revalidateOrder(row.order_id);
  return {
    ok: true,
    grandTotal: Number(row.grand_total),
    totalPaid: Number(row.total_paid),
    remainingBalance: Number(row.remaining_balance),
  };
}

/** Edits one order line (code, description, qty, unit price); totals are recalculated in the database. */
export async function updateOrderItem(
  itemId: string,
  input: { itemCode: string; itemName: string; quantity: number; unitPrice: number }
): Promise<OrderEditResult> {
  if (!UUID_PATTERN.test(itemId)) return { ok: false, message: "Invalid item id." };
  const validation = validateOrderItemEdit(input);
  if (validation) return { ok: false, message: validation };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("update_order_item", {
    p_item_id: itemId,
    p_item_code: input.itemCode.trim() || null,
    p_item_name: input.itemName.trim(),
    p_quantity: Math.floor(input.quantity),
    p_unit_price: round2(input.unitPrice),
  });
  if (error) return { ok: false, message: editErrorMessage(error, "Could not save the item. Please try again.") };
  return toResult(data) ?? { ok: false, message: "Could not save the item. Please try again." };
}

/** Removes one order line; the order total and balance are recalculated. */
export async function deleteOrderItem(itemId: string): Promise<OrderEditResult> {
  if (!UUID_PATTERN.test(itemId)) return { ok: false, message: "Invalid item id." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("delete_order_item", { p_item_id: itemId });
  if (error) return { ok: false, message: editErrorMessage(error, "Could not remove the item. Please try again.") };
  return toResult(data) ?? { ok: false, message: "Could not remove the item. Please try again." };
}

/**
 * Sets the order's total downpayment. Existing downpayment records are
 * adjusted in place with an audit note; balance payments are not touched.
 */
export async function setOrderDownpayment(
  orderId: string,
  rawAmount: number,
  rawMethod: string
): Promise<OrderEditResult> {
  if (!UUID_PATTERN.test(orderId)) return { ok: false, message: "Invalid order id." };
  const amount = round2(Number(rawAmount));
  if (!Number.isFinite(amount) || amount < 0) return { ok: false, message: "Downpayment cannot be negative." };
  const method = rawMethod.trim();
  if (method && !(PAYMENT_METHODS as readonly string[]).includes(method)) {
    return { ok: false, message: "Select a valid payment method." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_order_downpayment", {
    p_order_id: orderId,
    p_amount: amount,
    p_payment_method: method || null,
  });
  if (error) return { ok: false, message: editErrorMessage(error, "Could not update the downpayment. Please try again.") };
  return toResult(data) ?? { ok: false, message: "Could not update the downpayment. Please try again." };
}
