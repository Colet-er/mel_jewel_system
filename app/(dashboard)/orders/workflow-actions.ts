"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

/**
 * Booking / shipping / completion workflow (database functions from 0036):
 *   PAID --book--> BOOKED --ship--> SHIPPED --complete--> COMPLETED
 *                                     └--branch collect--> BRANCH COLLECT --claim--> COMPLETED page
 * Every rule (required booking ref / tracking no., balance checks) is enforced
 * in the database; these actions validate input and report results.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ENTRIES = 100;

export interface WorkflowResult {
  ok: boolean;
  message: string;
  succeeded: string[];
  failed: { id: string; message: string }[];
}

function workflowError(error: { code?: string; message?: string } | null, fallback: string): string {
  const message = error?.message ?? "";
  if (error?.code === "42501" || /not authorized/i.test(message)) return "You are not authorized to do this.";
  if (/function .* does not exist|could not find the function/i.test(message)) {
    return "This workflow is not set up in the database yet. Apply migrations 0035 and 0036 first.";
  }
  const known = [
    /Booking reference number is required/i,
    /Booking reference number must be/i,
    /Tracking number is required/i,
    /Tracking number must be/i,
    /Only paid orders \(or RTO orders being re-booked\) can be booked/i,
    /A downpayment is required before booking/i,
    /Only booked orders can be marked as shipped/i,
    /Only shipped orders can be marked as completed/i,
    /outstanding balance of [\d.]+; move it to Branch Collect instead/i,
    /Only shipped orders can be moved to Branch Collect/i,
    /fully paid; mark it as Completed instead/i,
    /Only Branch Collect orders can be marked as claimed/i,
    /collected amount must equal the remaining balance of [\d.]+/i,
  ];
  for (const pattern of known) {
    const match = pattern.exec(message);
    if (match) return `${match[0].charAt(0).toUpperCase()}${match[0].slice(1)}.`;
  }
  if (/not found/i.test(message)) return "This order no longer exists. Refresh and try again.";
  return fallback;
}

function revalidateWorkflow(orderIds: string[]) {
  for (const path of [
    "/orders/paid",
    "/orders/reserved",
    "/orders/booking",
    "/orders/shipped",
    "/orders/branch-collect",
    "/orders/completed",
    "/orders/rto",
    "/orders",
    "/dashboard",
  ]) {
    revalidatePath(path);
  }
  for (const id of orderIds) {
    revalidatePath(`/orders/${id}`);
    revalidatePath(`/orders/${id}/invoice`);
  }
}

function cleanIds(ids: string[]): string[] {
  return Array.from(new Set((Array.isArray(ids) ? ids : []).filter((id) => UUID_PATTERN.test(id)))).slice(0, MAX_ENTRIES);
}

async function runForEach(
  ids: string[],
  call: (id: string) => PromiseLike<{ error: { code?: string; message?: string } | null }>,
  fallback: string
): Promise<Pick<WorkflowResult, "succeeded" | "failed">> {
  const succeeded: string[] = [];
  const failed: WorkflowResult["failed"] = [];
  for (const id of ids) {
    const { error } = await call(id);
    if (error) failed.push({ id, message: workflowError(error, fallback) });
    else succeeded.push(id);
  }
  return { succeeded, failed };
}

function summarize(
  verb: string,
  result: Pick<WorkflowResult, "succeeded" | "failed">
): WorkflowResult {
  const { succeeded, failed } = result;
  const entries = (n: number) => `${n} entr${n === 1 ? "y" : "ies"}`;
  const message =
    failed.length === 0
      ? succeeded.length === 1
        ? `Order ${verb}.`
        : `${entries(succeeded.length)} ${verb}.`
      : succeeded.length === 0
        ? failed[0].message
        : `${entries(succeeded.length)} ${verb}; ${entries(failed.length)} not: ${failed[0].message}`;
  return { ok: failed.length === 0 && succeeded.length > 0, message, succeeded, failed };
}

/** BOOK: saves the LBC booking reference and moves the entries to Booked. */
export async function bookOrders(rawIds: string[], rawBookingReference: string): Promise<WorkflowResult> {
  const ids = cleanIds(rawIds);
  const bookingReference = String(rawBookingReference ?? "").trim();
  if (ids.length === 0) return { ok: false, message: "Select an order to book.", succeeded: [], failed: [] };
  if (!bookingReference) {
    return { ok: false, message: "Enter the Booking Reference Number from LBC.", succeeded: [], failed: [] };
  }
  if (bookingReference.length > 100) {
    return { ok: false, message: "Booking reference number must be 100 characters or fewer.", succeeded: [], failed: [] };
  }

  const supabase = await createClient();
  const result = await runForEach(
    ids,
    (id) => supabase.rpc("book_order", { p_order_id: id, p_booking_reference: bookingReference }),
    "Could not book this order."
  );
  if (result.succeeded.length > 0) revalidateWorkflow(result.succeeded);
  return summarize(`booked with ref ${bookingReference}`, result);
}

/** MARK AS SHIPPED: saves the tracking number and moves the entries to Shipped. */
export async function shipOrders(rawIds: string[], rawTrackingNumber: string): Promise<WorkflowResult> {
  const ids = cleanIds(rawIds);
  const trackingNumber = String(rawTrackingNumber ?? "").trim();
  if (ids.length === 0) return { ok: false, message: "Select an order to ship.", succeeded: [], failed: [] };
  if (!trackingNumber) return { ok: false, message: "Enter the Tracking Number.", succeeded: [], failed: [] };
  if (trackingNumber.length > 100) {
    return { ok: false, message: "Tracking number must be 100 characters or fewer.", succeeded: [], failed: [] };
  }

  const supabase = await createClient();
  const result = await runForEach(
    ids,
    (id) => supabase.rpc("ship_order", { p_order_id: id, p_tracking_number: trackingNumber }),
    "Could not mark this order as shipped."
  );
  if (result.succeeded.length > 0) revalidateWorkflow(result.succeeded);
  return summarize(`shipped with tracking no. ${trackingNumber}`, result);
}

/** SHIPPED → COMPLETED. The database rejects orders with an outstanding balance. */
export async function completeOrder(orderId: string): Promise<WorkflowResult> {
  const ids = cleanIds([orderId]);
  if (ids.length === 0) return { ok: false, message: "Invalid order id.", succeeded: [], failed: [] };
  const supabase = await createClient();
  const result = await runForEach(ids, (id) => supabase.rpc("mark_order_completed", { p_order_id: id }), "Could not complete this order.");
  if (result.succeeded.length > 0) revalidateWorkflow(result.succeeded);
  return summarize("marked as Completed", result);
}

/** SHIPPED → BRANCH COLLECT. The database rejects fully paid orders. */
export async function moveToBranchCollect(orderId: string): Promise<WorkflowResult> {
  const ids = cleanIds([orderId]);
  if (ids.length === 0) return { ok: false, message: "Invalid order id.", succeeded: [], failed: [] };
  const supabase = await createClient();
  const result = await runForEach(
    ids,
    (id) => supabase.rpc("mark_order_branch_collect", { p_order_id: id }),
    "Could not move this order to Branch Collect."
  );
  if (result.succeeded.length > 0) revalidateWorkflow(result.succeeded);
  return summarize("moved to Branch Collect", result);
}

/**
 * BRANCH COLLECT → CLAIMED (listed on Completed). `collectedAmount` must equal
 * the remaining balance; it is recorded as a COD payment in the same step.
 */
export async function claimBranchCollect(
  orderId: string,
  collectedAmount: number,
  rawReference: string
): Promise<WorkflowResult> {
  const ids = cleanIds([orderId]);
  if (ids.length === 0) return { ok: false, message: "Invalid order id.", succeeded: [], failed: [] };
  const amount = Math.round(Number(collectedAmount) * 100) / 100;
  if (!Number.isFinite(amount) || amount < 0) {
    return { ok: false, message: "Enter the amount collected.", succeeded: [], failed: [] };
  }
  const reference = String(rawReference ?? "").trim();
  if (reference.length > 100) {
    return { ok: false, message: "Reference must be 100 characters or fewer.", succeeded: [], failed: [] };
  }

  const supabase = await createClient();
  const result = await runForEach(
    ids,
    (id) =>
      supabase.rpc("claim_branch_collect_order", {
        p_order_id: id,
        p_collected_amount: amount,
        p_reference_number: reference || null,
      }),
    "Could not mark this order as claimed."
  );
  if (result.succeeded.length > 0) {
    revalidateWorkflow(result.succeeded);
    revalidatePath("/collections");
  }
  return summarize("claimed and completed", result);
}
