import type { OrderStatus, Order, Commission, MoissaniteSku, Collection } from "@/types";
import { manilaDayRange } from "@/lib/utils/date-filter";
import { buildInvoiceGroup, invoiceStage, invoiceStageStatuses, type InvoiceGroup } from "@/lib/utils/invoice-group";
import { normalizeOrderItem, normalizeOrdersItems } from "@/lib/utils/order-items";
import { statusesMatchingTerm } from "@/lib/utils/payment-status";
import { createClient } from "./server";

/** Required downpayment is this fraction of the order total. */
export const DOWNPAYMENT_RATE = 0.5;

export interface OrdersFilter {
  status?: OrderStatus;
  month?: number;
  year?: number;
  q?: string;
  limit?: number;
  /** Only COD orders (Regular COD and Pasabuy COD). */
  cod?: boolean;
  /** Only orders with this courier/delivery label. */
  deliveryStatus?: string;
  /** One Manila calendar day (YYYY-MM-DD). Takes precedence over month/year. */
  date?: string;
}

export interface DashboardTotals {
  orderCount: number;
  itemsSold: number;
  revenue: number;
  profit: number;
}

export interface CommissionFilter {
  month?: number;
  year?: number;
  q?: string;
  status?: "paid" | "unpaid";
}

export interface MoissaniteSkuFilter {
  q?: string;
  status?: "active" | "low_stock" | "out_of_stock" | "archived";
}

export interface CollectionsFilter {
  month?: number;
  year?: number;
  q?: string;
}

function monthRange(year: number, month: number): { start: string; end: string } {
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 1));
  return { start: start.toISOString(), end: end.toISOString() };
}

/**
 * Maps low-level database errors to friendly copy. A missing relation means
 * the latest migration has not been applied yet.
 */
export function describeDbError(error: unknown): { title: string; description: string } {
  const isTimeout =
    error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
  if (isTimeout) {
    return {
      title: "Request timed out",
      description:
        "The database took too long to respond. Check your connection or Supabase project status, then try again.",
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("does not exist") || message.includes("schema cache")) {
    return {
      title: "Database not set up yet",
      description:
        "The required tables are missing. Apply the latest migration in supabase/migrations to your Supabase project, then reload this page.",
    };
  }
  return {
    title: "Something went wrong",
    description: "We could not load the data right now. Please try again.",
  };
}

/**
 * Upper bound for Supabase queries so a slow/unreachable project can never
 * leave the page hanging forever — the timeout surfaces as an error the
 * caller renders as an error state.
 */
const QUERY_TIMEOUT_MS = 10_000;

/**
 * PostgREST''s raw `or` syntax treats these characters as filter grammar.
 * Remove them before interpolating a user-entered search term.
 */
function searchTerm(value: string): string {
  return value.replace(/[%,()"''\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}

const ORDER_SELECT = `
  id,
  order_number,
  status,
  total_amount,
  discount,
  shipping_fee,
  reservation_type,
  reserved_until,
  paid_at,
  booked_at,
  tracking_number,
  booking_reference,
  branch_collect_at,
  completed_at,
  delivery_status,
  shipped_at,
  claimed_at,
  cancelled_at,
  cancellation_reason,
  rto_at,
  rto_reason,
  rto_notes,
  order_source,
  claim_code,
  notes,
  created_at,
  updated_at,
  customer:customers ( name, fb_name, phone, address ),
  items:order_items ( id, quantity, unit_price, line_total, sort_order, item_name, item_code, product:products ( name, sku, cost, category:categories ( name ) ) ),
  payments:order_payments ( id, kind, amount, payment_method, reference_number, notes, created_at, evidence:payment_evidence ( id, storage_path, mime_type ) )
`;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Search text for the search_order_ids RPC (escaping happens in SQL). */
function rpcSearchTerm(value: string): string {
  return value.replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
}

/** IDs per `.in()` request: keeps the PostgREST URL well under its length limit. */
const ID_CHUNK_SIZE = 150;

/**
 * Orders matching the filter. A search term is resolved by the
 * search_order_ids RPC (item code/description, FB name, customer name, phone,
 * order number, status label) over the whole database, not just loaded rows.
 */
export async function fetchOrders(filter: OrdersFilter = {}): Promise<Order[]> {
  const supabase = await createClient();

  const range = filter.date
    ? manilaDayRange(filter.date)
    : filter.month && filter.year
      ? monthRange(filter.year, filter.month)
      : null;

  let matchedIds: string[] | null = null;
  if (filter.q) {
    const term = rpcSearchTerm(filter.q);
    if (term) {
      const { data, error } = await supabase
        .rpc("search_order_ids", {
          p_term: term,
          p_statuses: statusesMatchingTerm(term),
          p_status: filter.status ?? null,
          p_from: range?.start ?? null,
          p_to: range?.end ?? null,
        })
        .abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));
      if (error) throw new Error(error.message);
      matchedIds = ((data ?? []) as unknown[]).map(String);
      if (matchedIds.length === 0) return [];
    }
  }

  const buildQuery = () => {
    let query = supabase
      .from("orders")
      .select(ORDER_SELECT)
      .is("archived_at", null)
      .order("created_at", { ascending: false });

    if (filter.status) query = query.eq("status", filter.status);
    if (filter.cod) query = query.in("reservation_type", ["cod", "pasabuy_cod"]);
    if (filter.deliveryStatus) query = query.eq("delivery_status", filter.deliveryStatus);
    if (range) query = query.gte("created_at", range.start).lt("created_at", range.end);
    return query;
  };

  if (matchedIds === null) {
    let query = buildQuery();
    if (filter.limit) query = query.limit(filter.limit);
    const { data, error } = await query.abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));
    if (error) throw new Error(error.message);
    return normalizeOrdersItems((data ?? []) as unknown as Order[]);
  }

  const chunks: string[][] = [];
  for (let i = 0; i < matchedIds.length; i += ID_CHUNK_SIZE) {
    chunks.push(matchedIds.slice(i, i + ID_CHUNK_SIZE));
  }
  const results = await Promise.all(
    chunks.map((ids) => buildQuery().in("id", ids).abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS)))
  );
  const merged: Order[] = [];
  for (const { data, error } of results) {
    if (error) throw new Error(error.message);
    merged.push(...((data ?? []) as unknown as Order[]));
  }
  merged.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  return normalizeOrdersItems(filter.limit ? merged.slice(0, filter.limit) : merged);
}

/**
 * True once any money (> 0) has been recorded on the order. Reservations with
 * a downpayment are listed on the Paid page instead of Reserved.
 */
export function hasRecordedPayment(order: Pick<Order, "payments">): boolean {
  return (order.payments ?? []).some((payment) => Number(payment.amount) > 0);
}

/**
 * Paid page data: fully paid orders plus reservations that already have a
 * downpayment (status still "reserved" in the database).
 */
export async function fetchPaidPageOrders(filter: Omit<OrdersFilter, "status"> = {}): Promise<Order[]> {
  const [paid, reserved] = await Promise.all([
    fetchOrders({ ...filter, status: "paid" }),
    fetchOrders({ ...filter, status: "reserved" }),
  ]);
  return [...paid, ...reserved.filter(hasRecordedPayment)];
}

/** Totals exclude cancelled orders; profit uses product cost via order items. */
export function computeTotals(orders: Order[]): DashboardTotals {
  let itemsSold = 0;
  let revenue = 0;
  let profit = 0;
  let orderCount = 0;

  for (const order of orders) {
    if (order.status === "cancelled") continue;
    orderCount += 1;
    revenue += Number(order.total_amount);

    for (const item of order.items ?? []) {
      itemsSold += item.quantity;
      const cost = item.product ? Number(item.product.cost) : 0;
      profit += (Number(item.unit_price) - cost) * item.quantity;
    }
  }

  return { orderCount, itemsSold, revenue, profit };
}

/** Required downpayment amount for an order total. Mirrors required_downpayment() in SQL. */
export function requiredDownpayment(totalAmount: number): number {
  return Math.round(totalAmount * DOWNPAYMENT_RATE * 100) / 100;
}

/** Sum of recorded downpayment payments on an order. */
export function settledDownpayment(order: Order): number {
  return (order.payments ?? [])
    .filter((payment) => payment.kind === "downpayment")
    .reduce((sum, payment) => sum + Number(payment.amount), 0);
}

/** A downpayment is settled once payments cover the required amount. */
export function isDownpaymentSettled(order: Order): boolean {
  return settledDownpayment(order) >= requiredDownpayment(Number(order.total_amount));
}

/**
 * Orders whose required downpayment is not yet fully settled, based on
 * recorded order_payments. Only open orders are monitored: paid/shipped
 * orders are settled by definition and cancelled orders are excluded.
 */
export async function fetchPendingDownpaymentOrders(filter?: {
  month?: number;
  year?: number;
}): Promise<Order[]> {
  const supabase = await createClient();

  let query = supabase
    .from("orders")
    .select(ORDER_SELECT)
    .is("archived_at", null)
    .eq("status", "reserved")
    .order("created_at", { ascending: false });

  if (filter?.year && filter?.month) {
    const range = monthRange(filter.year, filter.month);
    query = query.gte("created_at", range.start).lt("created_at", range.end);
  }

  const { data, error } = await query.abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));

  if (error) {
    throw new Error(error.message);
  }

  const orders = normalizeOrdersItems((data ?? []) as unknown as Order[]);
  // Reservations with any payment live on the Paid page now.
  return orders.filter((order) => !hasRecordedPayment(order));
}

export interface OrderStatusCounts {
  reserved: number;
  paid: number;
  shipped: number;
  claimed: number;
  cancelled: number;
  rto: number;
  booked: number;
  branch_collect: number;
  completed: number;
}

/** Count of non-archived orders per status using lightweight head queries. */
export async function fetchOrderStatusCounts(filter?: {
  month?: number;
  year?: number;
}): Promise<OrderStatusCounts> {
  const supabase = await createClient();

  const statuses = ["reserved", "paid", "shipped", "claimed", "cancelled", "rto", "booked", "branch_collect", "completed"] as const;

  const counts = await Promise.all(
    statuses.map(async (status) => {
      let query = supabase
        .from("orders")
        .select("id", { count: "exact", head: true })
        .is("archived_at", null)
        .eq("status", status);

      if (filter?.year && filter?.month) {
        const range = monthRange(filter.year, filter.month);
        query = query.gte("created_at", range.start).lt("created_at", range.end);
      }

      const { count, error } = await query.abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));

      if (error) {
        throw new Error(error.message);
      }

      return count ?? 0;
    })
  );

  // Reservations that already have a downpayment count as Paid, not Reserved.
  let reservedWithPayment = 0;
  if (counts[0] > 0) {
    let reservedQuery = supabase
      .from("orders")
      .select("id, payments:order_payments ( amount )")
      .is("archived_at", null)
      .eq("status", "reserved");
    if (filter?.year && filter?.month) {
      const range = monthRange(filter.year, filter.month);
      reservedQuery = reservedQuery.gte("created_at", range.start).lt("created_at", range.end);
    }
    const { data, error } = await reservedQuery.abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));
    if (error) throw new Error(error.message);
    reservedWithPayment = (data ?? []).filter((row) =>
      hasRecordedPayment(row as unknown as Pick<Order, "payments">)
    ).length;
  }

  return {
    reserved: counts[0] - reservedWithPayment,
    paid: counts[1] + reservedWithPayment,
    shipped: counts[2],
    claimed: counts[3],
    cancelled: counts[4],
    rto: counts[5],
    booked: counts[6],
    branch_collect: counts[7],
    completed: counts[8],
  };
}

/** Total available Moissanite stones (active/in-stock Moissanite SKUs). */
export async function fetchAvailableStock(): Promise<number> {
  const supabase = await createClient();

  const { count, error } = await supabase
    .from("moissanite_skus")
    .select("id", { count: "exact", head: true })
    .neq("status", "archived")
    .abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));

  if (error) {
    throw new Error(error.message);
  }

  return count ?? 0;
}

/** Fetch a single order with full item/product/payment details, or null. */
export async function fetchOrderById(id: string): Promise<Order | null> {
  if (!UUID_PATTERN.test(id)) {
    return null;
  }

  const supabase = await createClient();

  const { data, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT)
    .is("archived_at", null)
    .eq("id", id)
    .abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS))
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data ? normalizeOrderItem(data as unknown as Order) : null;
}

/**
 * The invoice for one entry: every non-archived entry with the same FB Name at
 * the same stage (see lib/utils/invoice-group.ts). The database query is only
 * a coarse pre-filter; buildInvoiceGroup applies the exact rule, so another
 * customer's orders can never be included.
 */
export async function fetchInvoiceGroup(orderId: string): Promise<InvoiceGroup | null> {
  const primary = await fetchOrderById(orderId);
  if (!primary) return null;

  const fbName = primary.customer?.fb_name?.trim();
  if (!fbName || primary.status === "cancelled") return buildInvoiceGroup(primary, []);

  const supabase = await createClient();
  // Words joined by % so different spacing still matches; LIKE wildcards in the name are escaped.
  const pattern = fbName
    .split(/\s+/)
    .map((word) => word.replace(/[\\%_]/g, (ch) => `\\${ch}`))
    .join("%");
  const { data: customers, error: customerError } = await supabase
    .from("customers")
    .select("id")
    .ilike("fb_name", pattern)
    .abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));
  if (customerError) throw new Error(customerError.message);

  const customerIds = (customers ?? []).map((customer) => String(customer.id));
  if (customerIds.length === 0) return buildInvoiceGroup(primary, []);

  const { data, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT)
    .is("archived_at", null)
    .in("customer_id", customerIds.slice(0, 100))
    .in("status", invoiceStageStatuses(invoiceStage(primary.status)))
    .order("created_at", { ascending: true })
    .abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));
  if (error) throw new Error(error.message);

  return buildInvoiceGroup(primary, normalizeOrdersItems((data ?? []) as unknown as Order[]));
}

// ============================================================
// Commission queries
// ============================================================

const COMMISSION_SELECT = `
  id,
  worker_name,
  date,
  related_order_id,
  description,
  amount,
  status,
  notes,
  created_by,
  created_at,
  updated_at,
  related_order:orders (
    id,
    order_number,
    status,
    total_amount,
    customer:customers ( name, fb_name ),
    items:order_items (
      id,
      quantity,
      unit_price,
      line_total,
      sort_order,
      item_name,
      item_code,
      product:products ( name, sku )
    )
  )
`;

export async function fetchCommissions(filter: CommissionFilter = {}): Promise<Commission[]> {
  const supabase = await createClient();

  let query = supabase
    .from("commissions")
    .select(COMMISSION_SELECT)
    .order("date", { ascending: false })
    .order("created_at", { ascending: false });

  if (filter.month && filter.year) {
    const { start, end } = monthRange(filter.year, filter.month);
    query = query.gte("date", start).lt("date", end);
  }

  if (filter.status) {
    query = query.eq("status", filter.status);
  }

  if (filter.q) {
    const term = searchTerm(filter.q);
    if (term) {
      query = query.or(`worker_name.ilike.%${term}%,description.ilike.%${term}%`);
    }
  }

  const { data, error } = await query.abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));

  if (error) {
    throw new Error(error.message);
  }

  return ((data ?? []) as unknown as Commission[]).map((commission) =>
    commission.related_order
      ? { ...commission, related_order: normalizeOrderItem(commission.related_order) }
      : commission
  );
}

export interface CommissionSummary {
  totalCommission: number;
  paidCommission: number;
  unpaidCommission: number;
}

export function computeCommissionSummary(commissions: Commission[]): CommissionSummary {
  let totalCommission = 0;
  let paidCommission = 0;
  let unpaidCommission = 0;

  for (const c of commissions) {
    const amount = Number(c.amount);
    totalCommission += amount;
    if (c.status === "paid") {
      paidCommission += amount;
    } else {
      unpaidCommission += amount;
    }
  }

  return { totalCommission, paidCommission, unpaidCommission };
}

// ============================================================
// Moissanite SKU queries
// ============================================================

const MOISSANITE_SKU_SELECT = `
  id,
  sku,
  item_name,
  description,
  setting,
  cost,
  selling_price,
  status,
  category_id,
  created_by,
  created_at,
  updated_at,
  category:categories ( name )
`;

export async function fetchMoissaniteSkus(filter: MoissaniteSkuFilter = {}): Promise<MoissaniteSku[]> {
  const supabase = await createClient();

  let query = supabase
    .from("moissanite_skus")
    .select(MOISSANITE_SKU_SELECT)
    .order("created_at", { ascending: false });

  if (filter.status) {
    query = query.eq("status", filter.status);
  } else {
    query = query.neq("status", "archived");
  }

  if (filter.q) {
    const term = filter.q.replace(/[%,()]/g, "");
    if (term) {
      query = query.or(`sku.ilike.%${term}%,item_name.ilike.%${term}%,description.ilike.%${term}%,setting.ilike.%${term}%`);
    }
  }

  const { data, error } = await query.abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []) as unknown as MoissaniteSku[];
}

// ============================================================
// Collections queries
// ============================================================

const COLLECTIONS_SELECT = `
  id,
  order_id,
  customer_id,
  amount,
  payment_method,
  reference_number,
  notes,
  collected_by,
  collected_at,
  created_at,
  order:orders ( id, order_number, status, reservation_type, order_source, total_amount, customer:customers ( name, fb_name ) ),
  customer:customers ( name, fb_name, phone, address )
`;

export async function fetchCollections(filter: CollectionsFilter = {}): Promise<Collection[]> {
  const supabase = await createClient();

  let query = supabase
    .from("collections")
    .select(COLLECTIONS_SELECT)
    .order("collected_at", { ascending: false });

  if (filter.month && filter.year) {
    const { start, end } = monthRange(filter.year, filter.month);
    query = query.gte("collected_at", start).lt("collected_at", end);
  }

  if (filter.q) {
    const term = searchTerm(filter.q);
    if (term) {
      query = query.or(`reference_number.ilike.%${term}%`);
    }
  }

  const { data, error } = await query.abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS));

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []) as unknown as Collection[];
}
