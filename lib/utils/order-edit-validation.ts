/** Validation for editing one order line on the View Order page (shared by UI, server, tests). */

const ALPHANUMERIC = /[a-z0-9]/i;
const UNSAFE_ITEM_CHARS = /[<>{}\\]/;

export interface OrderItemEditInput {
  itemCode: string;
  itemName: string;
  quantity: number;
  unitPrice: number;
}

export function validateOrderItemEdit(input: OrderItemEditInput): string | null {
  const name = (input.itemName ?? "").trim();
  const code = (input.itemCode ?? "").trim();
  if (!name) return "Item description is required.";
  if (!ALPHANUMERIC.test(name)) return "Item description must contain at least one letter or number.";
  if (UNSAFE_ITEM_CHARS.test(name)) return "Item description cannot contain <, >, {, }, or backslash characters.";
  if (name.length > 200) return "Item description must be 200 characters or fewer.";
  if (code) {
    if (!ALPHANUMERIC.test(code)) return "Item code must contain at least one letter or number.";
    if (UNSAFE_ITEM_CHARS.test(code)) return "Item code cannot contain <, >, {, }, or backslash characters.";
    if (code.length > 100) return "Item code must be 100 characters or fewer.";
  }
  if (!Number.isInteger(input.quantity) || input.quantity < 1) return "Quantity must be a whole number of at least 1.";
  if (!Number.isFinite(input.unitPrice) || input.unitPrice < 0) return "Unit price cannot be negative.";
  return null;
}

/** Line total as stored by the database (quantity × unit price, 2 decimals). */
export function lineTotal(quantity: number, unitPrice: number): number {
  return Math.round(quantity * unitPrice * 100) / 100;
}
