/**
 * Validation utilities for reservation form.
 * Shared between server actions and tests.
 */

import type { ReservationInput } from "@/types";

/** Item names/codes accept letters, digits, and common separators. */
const ALPHANUMERIC = /[a-z0-9]/i;
const UNSAFE_ITEM_CHARS = /[<>{}\\]/;

export function validateReservationInput(input: ReservationInput): string | null {
  // Shipping info (customer name, phone, address) is optional and allowed to be empty.

  if (input.items && input.items.length > 0) {
    for (const item of input.items) {
      if (!item.itemName.trim()) return "Item name is required.";
      if (!ALPHANUMERIC.test(item.itemName)) {
        return "Item name must contain at least one letter or number.";
      }
      if (UNSAFE_ITEM_CHARS.test(item.itemName)) {
        return "Item name cannot contain <, >, {, }, or backslash characters.";
      }
      if (item.itemCode && item.itemCode.trim()) {
        if (!ALPHANUMERIC.test(item.itemCode)) {
          return "Item code must contain at least one letter or number.";
        }
        if (UNSAFE_ITEM_CHARS.test(item.itemCode)) {
          return "Item code cannot contain <, >, {, }, or backslash characters.";
        }
      }
      if (!Number.isFinite(item.quantity) || item.quantity < 1) {
        return "Quantity must be at least 1.";
      }
      if (!Number.isFinite(item.unitPrice) || item.unitPrice < 0) {
        return "Price cannot be negative.";
      }
    }
  } else {
    const itemName = input.itemName ?? "";
    const itemCode = input.itemCode ?? "";
    if (!itemName.trim()) return "Item name is required.";
    if (!ALPHANUMERIC.test(itemName)) {
      return "Item name must contain at least one letter or number.";
    }
    if (UNSAFE_ITEM_CHARS.test(itemName)) {
      return "Item name cannot contain <, >, {, }, or backslash characters.";
    }
    if (itemCode.trim()) {
      if (!ALPHANUMERIC.test(itemCode)) {
        return "Item code must contain at least one letter or number.";
      }
      if (UNSAFE_ITEM_CHARS.test(itemCode)) {
        return "Item code cannot contain <, >, {, }, or backslash characters.";
      }
    }
    const qty = input.quantity ?? 1;
    if (!Number.isFinite(qty) || qty < 1) {
      return "Quantity must be at least 1.";
    }
  }

  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return "Amount must be greater than zero.";
  }
  if (!Number.isFinite(input.discount) || input.discount < 0) {
    return "Discount cannot be negative.";
  }
  if (input.discount >= input.amount) {
    return "Discount cannot be equal to or exceed the amount.";
  }
  if (!Number.isFinite(input.shippingFee) || input.shippingFee < 0) {
    return "Shipping fee cannot be negative.";
  }
  if (!Number.isFinite(input.downpayment) || input.downpayment < 0) {
    return "Downpayment cannot be negative.";
  }
  if (input.downpayment > round2(input.amount + input.shippingFee - input.discount)) {
    return "Downpayment cannot exceed the total amount.";
  }
  return null;
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Turns a database/RPC error into a message for staff. Supabase errors are
 * objects with a separate `code` (e.g. "P0001" for a `raise exception` in our
 * functions) — the code is not part of `message`, so it is read separately.
 * The real reason is never hidden behind a generic text.
 */
export function mapRpcError(error: unknown): string {
  if (!error) return "Could not save the reservation.";
  const message = (
    typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error)
  ).trim();
  const code =
    typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const raised = code === "P0001" || message.includes("P0001");
  const text = message.replace(/^.*P0001:\s*/, "");

  if (code === "42501" || /not authorized|row-level security/i.test(message)) {
    return "You are not authorized to create reservations.";
  }
  if (/could not find the function|function .* does not exist|schema cache/i.test(message) || code === "PGRST202" || code === "42883") {
    return "The database is missing the latest updates. Apply the migrations in supabase/migrations (0033 to 0039) in order, then try again.";
  }
  // Only the old (pre-0033) create_reservation rejects a blank recipient name.
  if (/Customer name is required/i.test(message)) {
    return "Recipient name is required by the database because migrations 0033 to 0039 have not been applied yet. Apply them to allow a blank recipient name, or enter a recipient name.";
  }
  if (message.includes("Downpayment cannot be reduced")) {
    return "Downpayment cannot be reduced because payment history is preserved.";
  }
  if (message.includes("valid payment method is required")) {
    return "Select a payment method for the downpayment.";
  }
  if (message.includes("Recorded payments exceed")) {
    return "The edited reservation total cannot be lower than its recorded payments.";
  }
  if (message.includes("Only reserved orders can be edited")) {
    return "Only reserved orders can be edited here. Use View Order to change paid or booked orders.";
  }
  if (message.includes("Item name is required")) return "Item name is required.";
  if (message.includes("Quantity must be")) return "Quantity must be at least 1.";
  if (message.includes("Price cannot be negative")) return "Price cannot be negative.";
  if (message.includes("Discount cannot be negative")) return "Discount cannot be negative.";
  if (message.includes("Discount cannot exceed")) return "Discount cannot exceed the subtotal.";
  if (message.includes("Shipping fee cannot be negative")) return "Shipping fee cannot be negative.";
  if (message.includes("Downpayment cannot be negative")) return "Downpayment cannot be negative.";
  if (/Downpayment (cannot exceed|exceeds)/.test(message)) return "Downpayment cannot exceed the total amount.";
  if (message.includes("Invalid reservation type")) return "Invalid reservation type.";
  if (message.includes("duplicate key") || message.includes("unique constraint")) {
    if (message.includes("order_number")) return "This reservation clashes with an existing record. Please try again.";
    if (message.includes("customers")) return "A customer with this name already exists.";
    if (message.includes("products")) return "An item with this code already exists.";
    return "A record with this value already exists.";
  }
  if (message.includes("foreign key")) return "Referenced record not found.";
  if (message.includes("check constraint")) return `The database rejected a value: ${text}`;
  // A reason raised by our own database functions is already written for staff.
  if (raised && text) return /[.!?]$/.test(text) ? text : `${text}.`;
  return text ? `Could not save the reservation: ${text}` : "Could not save the reservation.";
}
