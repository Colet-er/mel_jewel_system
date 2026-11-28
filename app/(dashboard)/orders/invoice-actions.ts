"use server";

import type { Order } from "@/types";
import { describeDbError, fetchInvoiceGroup } from "@/lib/supabase/queries";

export type LoadInvoiceResult =
  | {
      ok: true;
      /** All entries' items and payments combined into one invoice. */
      order: Order;
      /** The separate entries (orders) on this invoice, oldest first. */
      entries: Order[];
    }
  | { ok: false; message: string };

/**
 * Loads the invoice for one entry for the floating invoice modal: every entry
 * with the same FB Name at the same stage, compiled into one invoice (RLS
 * applies via the server client).
 */
export async function loadInvoiceOrder(orderId: string): Promise<LoadInvoiceResult> {
  if (typeof orderId !== "string" || orderId.trim() === "") {
    return { ok: false, message: "Missing order reference." };
  }

  try {
    const group = await fetchInvoiceGroup(orderId);
    if (!group) {
      return { ok: false, message: "This order does not exist or was archived." };
    }
    return { ok: true, order: group.combined, entries: group.entries };
  } catch (error) {
    return { ok: false, message: describeDbError(error).description };
  }
}
