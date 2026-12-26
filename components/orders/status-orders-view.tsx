import Link from "next/link";
import { Package } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import type { Order, OrderStatus } from "@/types";
import { describeDbError, fetchOrders, fetchPaidPageOrders, settledDownpayment } from "@/lib/supabase/queries";
import { readSortParams, sortRows, type SortDir } from "@/lib/utils/sort";
import { SortHeaderLink } from "@/components/ui/sort-header";
import { formatCurrency, formatDate, formatReservationType } from "@/lib/utils/format";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable, type Column } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { ExportButton } from "@/components/filters/export-button";
import { SearchInput } from "@/components/filters/search-input";
import { StatusManageMenu } from "@/components/orders/status-manage-menu";
import { FbNameInvoiceLink } from "@/components/orders/invoice-modal";
import { DeliveryStatusChip, DeliveryStatusSelect } from "@/components/orders/delivery-status-select";
import {
  BulkActionBar,
  RowCheckbox,
  SelectAllCheckbox,
  SelectionProvider,
  type BulkAction,
} from "@/components/orders/bulk-selection";
import { fbNameKey } from "@/lib/utils/fb-name-group";
import { DELIVERY_STATUS_CONFIG, isDeliveryStatus, type DeliveryStatus } from "@/lib/utils/delivery-status";
import { TrackingNumberCell } from "@/components/orders/tracking-number-cell";
import { ClaimCodeCell, OrderSourceTag } from "@/components/orders/order-field-cells";
import { isCodType, isPasabuyType } from "@/lib/utils/reservation-type";
import { PAYMENT_STATUS_LABELS, getPaymentStatus } from "@/lib/utils/payment-status";
import { SETTLEMENT_LABELS, classifySettlement, itemEntryCount, type Settlement } from "@/lib/utils/settlement";
import { shippingCompanions } from "@/lib/utils/workflow";
import { ClaimButton, ShipButton, type RelatedEntry } from "@/components/orders/workflow-dialogs";
import { StatCard } from "@/components/ui/stat-card";

export type StatusViewKind = "paid" | "booked" | "shipped" | "completed" | "cancelled" | "rto" | "branch_collect";

export interface StatusOrdersViewProps {
  kind: StatusViewKind;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

interface StatusRow {
  id: string;
  /** Paid Date / Shipped Date / Claimed Date / Cancelled Date / RTO Date depending on the page. */
  date: string;
  orderType: string;
  fbName: string;
  /** Item codes, comma-separated ("—" when none). */
  codes: string;
  /** Reference numbers of the recorded payments, comma-separated. */
  reference: string;
  trackingNumber: string | null;
  deliveryStatus: string | null;
  /** Date Shipped (shipped_at). Shown on the Branch Collect page. */
  shippedDate: string | null;
  /** Raw reservation type (regular / cod / pasabuy / pasabuy_cod) for filtering and sorting. */
  reservationType: string | null;
  isCod: boolean;
  source: "live" | "chat" | null;
  claimCode: string | null;
  phone: string;
  address: string;
  itemName: string;
  qty: number;
  amount: number;
  totalPaid: number;
  balance: number;
  dpPaid: number;
  cancellationReason: string;
  rtoReason: string;
  rtoNotes: string;
  status: OrderStatus;
  /** One entry per order item. The table shows one item per row. */
  items: { code: string; name: string; qty: number }[];
  /** Every item code joined, for the Details panel. */
  allCodes: string;
  /** Unique table key; an order with several items has one row per item. */
  rowKey: string;
  /** First row of its order: order-level money is shown on this row only. */
  firstOfOrder: boolean;
  /** LBC booking reference (not the tracking no. or claim code). */
  bookingReference: string | null;
  /** Individual item entries on the order (identical names counted separately). */
  itemCount: number;
  /** Completed page: how the transaction was settled, from the payment records. */
  settlement: Settlement;
  /** Booked page: other booked entries of this customer with the same booking ref. */
  shipRelated: RelatedEntry[];
}

const META: Record<
  StatusViewKind,
  {
    title: string;
    description: string;
    dateLabel: string;
    emptyTitle: string;
    emptyDescription: string;
  }
> = {
  paid: {
    title: "Paid Orders",
    description: "Fully paid orders and reservations with a downpayment.",
    dateLabel: "Paid Date",
    emptyTitle: "No paid orders",
    emptyDescription: "Reservations with a downpayment or full payment will appear here.",
  },
  booked: {
    title: "Booked",
    description: "Orders booked in LBC. Mark as Shipped and enter the tracking number to move them to Shipped.",
    dateLabel: "Booked Date",
    emptyTitle: "No booked orders",
    emptyDescription: "Paid orders you book for shipping will appear here.",
  },
  shipped: {
    title: "Shipped Orders",
    description: "Orders shipped with a tracking number.",
    dateLabel: "Shipped Date",
    emptyTitle: "No shipped orders",
    emptyDescription: "Booked orders marked as Shipped will appear here.",
  },
  completed: {
    title: "Completed",
    description:
      "Final transaction records: fully paid orders marked Completed, and Branch Collect orders that were claimed (COD).",
    dateLabel: "Completed Date",
    emptyTitle: "No completed transactions",
    emptyDescription: "Fully paid shipped orders marked Completed and claimed Branch Collect orders appear here.",
  },
  branch_collect: {
    title: "Branch Collect",
    description:
      "Shipped orders with a balance, waiting at the branch. When the customer claims the parcel and pays, mark it Claimed.",
    dateLabel: "Branch Collect Date",
    emptyTitle: "No branch collect orders",
    emptyDescription: "Shipped orders with a balance that you move to Branch Collect appear here.",
  },
  cancelled: {
    title: "Cancelled Orders",
    description: "Cancelled order history for auditing and reporting.",
    dateLabel: "Cancelled Date",
    emptyTitle: "No cancelled orders",
    emptyDescription: "Cancelled orders will appear here for record keeping.",
  },
  rto: {
    title: "RTO Orders",
    description: "Return-to-Origin orders requiring attention.",
    dateLabel: "RTO Date",
    emptyTitle: "No RTO orders",
    emptyDescription: "Orders marked as Return to Origin will appear here.",
  },
};

function latestPaymentDate(order: Order): string | null {
  const dates = (order.payments ?? [])
    .map((payment) => payment.created_at)
    .filter((value): value is string => Boolean(value))
    .sort();
  return dates.length > 0 ? dates[dates.length - 1] : null;
}

function buildRow(order: Order, kind: StatusViewKind): StatusRow {
  const itemsList = order.items ?? [];
  const dpPaid = settledDownpayment(order);
  const totalPayments = (order.payments ?? []).reduce(
    (sum, payment) => sum + Number(payment.amount),
    0
  );
  const orderTotal = Math.round(
    ((Number(order.total_amount) + Number(order.shipping_fee ?? 0)) + Number.EPSILON) * 100
  ) / 100;
  const balance = Math.max(0, Math.round((orderTotal - totalPayments + Number.EPSILON) * 100) / 100);

  const itemNameDisplay =
    itemsList.length === 0
      ? "—"
      : itemsList.length === 1
        ? (itemsList[0].product?.name ?? "—")
        : itemsList
            .map((item) => `${item.product?.name ?? "Item"} (x${item.quantity})`)
            .join(", ");

  // Fall back to the last update so legacy rows without a stamped
  // lifecycle timestamp still show a sensible date.
  const date =
    kind === "paid"
      ? (order.paid_at ?? latestPaymentDate(order) ?? order.updated_at)
      : kind === "booked"
        ? (order.booked_at ?? order.updated_at)
      : kind === "branch_collect"
        ? (order.branch_collect_at ?? order.shipped_at ?? order.updated_at)
      : kind === "shipped"
        ? (order.shipped_at ?? order.updated_at)
        : kind === "completed"
          ? (order.completed_at ?? order.claimed_at ?? order.updated_at)
          : kind === "rto"
            ? (order.rto_at ?? order.updated_at)
            : (order.cancelled_at ?? order.updated_at);

  return {
    id: order.id,
    date,
    orderType: formatReservationType(order.reservation_type),
    fbName: order.customer?.fb_name || "—",
    codes:
      itemsList
        .map((item) => item.product?.sku?.trim())
        .filter((code): code is string => Boolean(code))
        .join(", ") || "—",
    reference:
      (order.payments ?? [])
        .map((payment) => payment.reference_number?.trim())
        .filter((ref): ref is string => Boolean(ref))
        .join(", ") || "—",
    trackingNumber: order.tracking_number?.trim() || null,
    deliveryStatus: order.delivery_status ?? null,
    shippedDate: order.shipped_at ?? null,
    reservationType: order.reservation_type ?? null,
    isCod: isCodType(order.reservation_type),
    source: order.order_source ?? null,
    claimCode: order.claim_code?.trim() || null,
    phone: order.customer?.phone || "—",
    address: order.customer?.address || "—",
    itemName: itemNameDisplay,
    qty: (order.items ?? []).reduce((sum, item) => sum + item.quantity, 0),
    items: itemsList.map((item) => ({
      code: item.product?.sku?.trim() || "—",
      name: item.product?.name ?? "Item",
      qty: item.quantity,
    })),
    allCodes:
      itemsList
        .map((item) => item.product?.sku?.trim())
        .filter((code): code is string => Boolean(code))
        .join(", ") || "—",
    rowKey: order.id,
    amount: orderTotal,
    totalPaid: totalPayments,
    balance,
    dpPaid,
    cancellationReason: order.cancellation_reason || "—",
    rtoReason: order.rto_reason || "—",
    rtoNotes: order.rto_notes || "—",
    status: order.status,
    bookingReference: order.booking_reference?.trim() || null,
    itemCount: itemEntryCount(order),
    settlement: classifySettlement(order),
    shipRelated: [],
    firstOfOrder: true,
  };
}

/** Chip shown when an order has no delivery status saved yet. */
const DEFAULT_DELIVERY_STATUS: Partial<Record<StatusViewKind, DeliveryStatus>> = {
  shipped: "shipped",
  completed: "delivered",
  rto: "rto",
  branch_collect: "branch_collect",
};

/** URL of each page (used to clear a one-time notice). */
const PAGE_PATHS: Record<StatusViewKind, string> = {
  paid: "/orders/paid",
  booked: "/orders/booking",
  shipped: "/orders/shipped",
  branch_collect: "/orders/branch-collect",
  completed: "/orders/completed",
  cancelled: "/orders/cancelled",
  rto: "/orders/rto",
};

/** Bulk actions offered (with row checkboxes) on each page. */
const BULK_ACTIONS: Record<StatusViewKind, BulkAction[]> = {
  paid: ["book", "cancel"],
  booked: ["cancel"],
  shipped: ["cancel"],
  completed: [],
  cancelled: [],
  rto: ["cancel"],
  branch_collect: [],
};

type StatusSortKey = "date" | "fbName" | "itemName" | "orderType";
const SORT_KEYS = ["date", "fbName", "itemName", "orderType"] as const;

/** Claimed-page filters, read from the URL (?type=&from=&to=). */
const TYPE_FILTERS = ["all", "regular", "pasabuy"] as const;
type TypeFilter = (typeof TYPE_FILTERS)[number];

/** Calendar day (YYYY-MM-DD) in Manila time, so date filters match what staff see. */
function manilaDay(value: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

function buildColumns(
  kind: StatusViewKind,
  dateLabel: string,
  sort: { key: StatusSortKey; dir: SortDir }
): Column<StatusRow>[] {
  const sortHeader = (label: string, key: StatusSortKey) => (
    <SortHeaderLink label={label} sortKey={key} activeKey={sort.key} activeDir={sort.dir} />
  );
  const dateColumn: Column<StatusRow> = {
    key: "date",
    header: dateLabel,
    headerContent: sortHeader(dateLabel, "date"),
    className: "whitespace-nowrap",
    render: (row) => formatDate(row.date),
  };
  const orderTypeColumn: Column<StatusRow> = {
    key: "orderType",
    header: "Order Type",
    headerContent: sortHeader("Order Type", "orderType"),
    className: "whitespace-nowrap",
    render: (row) => row.orderType,
  };
  const fbNameColumn: Column<StatusRow> = {
    key: "fbName",
    header: "FB Name",
    headerContent: sortHeader("FB Name", "fbName"),
    className: "min-w-[8.5rem]",
    render: (row) => (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <FbNameInvoiceLink orderId={row.id} fbName={row.fbName} />
        <OrderSourceTag orderId={row.id} source={row.source} />
      </div>
    ),
  };
  const itemColumn: Column<StatusRow> = {
    key: "itemName",
    header: "Item",
    headerContent: sortHeader("Item", "itemName"),
    render: (row) => (
      <div className="min-w-[6rem] max-w-[20rem] break-words" title={row.itemName}>{row.itemName}</div>
    ),
  };
  const addressColumn: Column<StatusRow> = {
    key: "address",
    header: "Address",
    render: (row) => (
      <div className="line-clamp-2 min-w-[7rem] max-w-[16rem] break-words text-muted" title={row.address}>{row.address}</div>
    ),
  };
  const qtyColumn: Column<StatusRow> = {
    key: "qty",
    header: "Qty",
    className: "text-right whitespace-nowrap",
    render: (row) => row.qty.toLocaleString("en-US"),
  };
  const amountColumn: Column<StatusRow> = {
    key: "amount",
    header: "Amount",
    className: "text-right whitespace-nowrap",
    render: (row) => formatCurrency(row.amount),
  };
  // The page already says which stage the order is in, so the Status column
  // shows the courier/delivery chip instead (editable except on Cancelled).
  const statusColumn: Column<StatusRow> = {
    key: "status",
    header: "Status",
    className: "whitespace-nowrap",
    render: (row) =>
      kind === "cancelled" ? (
        <DeliveryStatusChip value={row.deliveryStatus} />
      ) : (
        <DeliveryStatusSelect orderId={row.id} value={row.deliveryStatus ?? DEFAULT_DELIVERY_STATUS[kind] ?? null} />
      ),
  };
  // On the Paid page show the payment state instead of the lifecycle status.
  const paymentStateColumn: Column<StatusRow> = {
    key: "paymentState",
    header: "Payment",
    className: "whitespace-nowrap",
    render: (row) =>
      getPaymentStatus(row.amount, row.totalPaid) === "fully_paid" ? (
        <span className="inline-flex items-center whitespace-nowrap rounded-full border border-success/30 bg-success/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-success">
          {PAYMENT_STATUS_LABELS.fully_paid}
        </span>
      ) : (
        <span className="inline-flex items-center whitespace-nowrap rounded-full border border-amber-400/30 bg-amber-400/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-amber-400">
          {PAYMENT_STATUS_LABELS.paid_with_balance}
        </span>
      ),
  };

  const actionColumn: Column<StatusRow> = {
    key: "action",
    header: "Action",
    className: "text-right whitespace-nowrap",
    render: (row) => <StatusManageMenu row={row} kind={kind} />,
  };
  const bookingRefColumn: Column<StatusRow> = {
    key: "bookingReference",
    header: "Booking Ref No.",
    className: "whitespace-nowrap",
    render: (row) =>
      row.bookingReference ? (
        <span className="font-mono text-xs text-sky-200">{row.bookingReference}</span>
      ) : (
        <span className="text-muted">—</span>
      ),
  };
  const itemCountColumn: Column<StatusRow> = {
    key: "itemCount",
    header: "Number of Items",
    className: "text-right whitespace-nowrap tabular-nums",
    render: (row) => row.itemCount.toLocaleString("en-US"),
  };

  const phoneColumn: Column<StatusRow> = {
    key: "phone",
    header: "Phone",
    className: "whitespace-nowrap",
    render: (row) => row.phone,
  };

  // Paid page: no Phone column (the phone stays on the customer record and in the CSV export).
  if (kind === "paid") {
    return [
      dateColumn,
      fbNameColumn,
      itemColumn,
      { ...qtyColumn, hideBelow: "md" },
      amountColumn,
      {
        key: "totalPaid",
        header: "Total Paid",
        className: "text-right whitespace-nowrap text-emerald-300/90",
        hideBelow: "md",
        render: (row) => formatCurrency(row.totalPaid),
      },
      {
        key: "balance",
        header: "Balance",
        className: "text-right whitespace-nowrap",
        render: (row) => (
          <span className={row.balance > 0 ? "font-semibold text-amber-400" : "text-muted"}>
            {formatCurrency(row.balance)}
          </span>
        ),
      },
      { ...orderTypeColumn, hideBelow: "lg" },
      paymentStateColumn,
      actionColumn,
    ];
  }

  // Booking and Shipped share the tracking layout:
  const dpColumn: Column<StatusRow> = {
    key: "dpPaid",
    header: "DP",
    className: "text-right whitespace-nowrap",
    render: (row) => formatCurrency(row.dpPaid),
  };
  const balanceColumn: Column<StatusRow> = {
    key: "balance",
    header: "Balance",
    className: "text-right whitespace-nowrap",
    render: (row) => (
      <span className={row.balance > 0 ? "font-semibold text-amber-400" : undefined}>
        {formatCurrency(row.balance)}
      </span>
    ),
  };
  const trackingColumn: Column<StatusRow> = {
    key: "trackingNumber",
    header: "Tracking No.",
    render: (row) => (
      <TrackingNumberCell
        orderId={row.id}
        value={row.trackingNumber}
        editable={kind === "booked" || kind === "shipped" || kind === "branch_collect"}
      />
    ),
  };
  const claimCodeColumn: Column<StatusRow> = {
    key: "claimCode",
    header: "Claim Code",
    render: (row) => <ClaimCodeCell orderId={row.id} value={row.claimCode} isCod={row.isCod} />,
  };

  // Compact layouts (Shipped, Branch Collect) fit one screen: the money goes under the
  // Amount, and secondary fields move into a Details panel.
  const amountSummaryColumn: Column<StatusRow> = {
    key: "amount",
    header: "Amount",
    className: "text-right whitespace-nowrap",
    render: (row) => (
      <div className="flex flex-col items-end leading-tight">
        <span>{formatCurrency(row.amount)}</span>
        <span className="text-[11px] text-muted">DP {formatCurrency(row.dpPaid)}</span>
        <span className={row.balance > 0 ? "text-[11px] font-semibold text-amber-400" : "text-[11px] text-muted"}>
          Bal {formatCurrency(row.balance)}
        </span>
      </div>
    ),
  };

  // Shipped: focused on shipment tracking. The old Details panel only repeated
  // item codes, order type, and payment references (all on View Order), so it
  // is gone. Next stage is chosen in Status: COMPLETED (fully paid) or BRANCH COLLECT (balance).
  if (kind === "shipped") {
    return [
      dateColumn,
      fbNameColumn,
      bookingRefColumn,
      trackingColumn,
      amountSummaryColumn,
      {
        key: "status",
        header: "Status",
        className: "whitespace-nowrap",
        render: (row) => (
          <DeliveryStatusSelect
            orderId={row.id}
            value={row.deliveryStatus ?? null}
            stageMoves={{ balance: row.balance, fbName: row.fbName }}
          />
        ),
      },
      actionColumn,
    ];
  }

  // Booked: the tracking no. is entered in the Mark as Shipped form, not inline.
  if (kind === "booked") {
    return [
      dateColumn,
      fbNameColumn,
      itemCountColumn,
      bookingRefColumn,
      amountColumn,
      { ...dpColumn, hideBelow: "lg" },
      balanceColumn,
      { ...orderTypeColumn, hideBelow: "xl" },
      {
        key: "action",
        header: "Action",
        className: "text-right whitespace-nowrap",
        render: (row) => (
          <div className="flex items-center justify-end gap-2">
            <ShipButton
              orderId={row.id}
              fbName={row.fbName}
              bookingReference={row.bookingReference}
              related={row.shipRelated}
            />
            <StatusManageMenu row={row} kind={kind} />
          </div>
        ),
      },
    ];
  }

  // Branch Collect: the only action is CLAIMED (collects the balance as COD).
  if (kind === "branch_collect") {
    return [
      dateColumn,
      fbNameColumn,
      amountSummaryColumn,
      bookingRefColumn,
      trackingColumn,
      claimCodeColumn,
      {
        key: "action",
        header: "Action",
        className: "text-right whitespace-nowrap",
        render: (row) => (
          <div className="flex items-center justify-end gap-2">
            <ClaimButton
              orderId={row.id}
              fbName={row.fbName}
              balance={row.balance}
              bookingReference={row.bookingReference}
              trackingNumber={row.trackingNumber}
            />
            <StatusManageMenu row={row} kind={kind} />
          </div>
        ),
      },
    ];
  }

  // Completed: final records with how each was settled (from the payment records).
  if (kind === "completed") {
    return [
      dateColumn,
      fbNameColumn,
      { ...itemCountColumn, hideBelow: "md" },
      amountColumn,
      {
        key: "totalPaid",
        header: "Total Paid",
        className: "text-right whitespace-nowrap",
        hideBelow: "md",
        render: (row) => formatCurrency(row.totalPaid),
      },
      {
        key: "settlement",
        header: "Payment",
        className: "whitespace-nowrap",
        render: (row) => <SettlementBadge settlement={row.settlement} balance={row.balance} />,
      },
      { ...bookingRefColumn, hideBelow: "lg" },
      { ...trackingColumn, hideBelow: "lg", render: (row) => <span className="font-mono text-xs">{row.trackingNumber ?? "—"}</span> },
      { ...orderTypeColumn, hideBelow: "xl" },
      actionColumn,
    ];
  }

  if (kind === "rto") {
    return [
      dateColumn,
      fbNameColumn,
      { ...phoneColumn, hideBelow: "xl" },
      { ...addressColumn, hideBelow: "lg" },
      itemColumn,
      { ...qtyColumn, hideBelow: "sm" },
      amountColumn,
      {
        key: "rtoReason",
        header: "RTO Reason",
        render: (row) => (
          <div className="break-words font-medium text-amber-400">{row.rtoReason}</div>
        ),
      },
      {
        key: "rtoNotes",
        header: "RTO Notes",
        render: (row) => (
          <div className="break-words text-muted">{row.rtoNotes}</div>
        ),
      },
      orderTypeColumn,
      statusColumn,
      actionColumn,
    ];
  }

  return [
    dateColumn,
    fbNameColumn,
    itemColumn,
    qtyColumn,
    amountColumn,
    {
      key: "dpPaid",
      header: "DP",
      className: "text-right whitespace-nowrap",
      render: (row) => formatCurrency(row.dpPaid),
    },
    {
      key: "cancellationReason",
      header: "Cancellation Reason",
      render: (row) => (
        <div className="break-words text-muted">{row.cancellationReason}</div>
      ),
    },
    orderTypeColumn,
    statusColumn,
    actionColumn,
  ];
}

const CSV_BASE_HEADERS = [
  "Date",
  "Order Type",
  "FB Name",
  "Code",
  "Phone",
  "Address",
  "Item",
  "Qty",
  "Amount",
  "Total Paid",
  "Balance",
  "DP",
  "Cancellation Reason",
  "RTO Reason",
  "RTO Notes",
  "Reference",
  "Booking Ref No.",
  "Tracking No.",
  "Source",
  "Claim Code",
  "Status",
  "Number of Items",
  "Payment",
];

function toCsvRow(row: StatusRow): (string | number)[] {
  return [
    formatDate(row.date),
    row.orderType,
    row.fbName,
    row.codes,
    row.phone,
    row.address,
    row.itemName,
    row.qty,
    row.amount,
    row.totalPaid,
    row.balance,
    row.dpPaid,
    row.cancellationReason,
    row.rtoReason,
    row.rtoNotes,
    row.reference,
    row.bookingReference ?? "",
    row.trackingNumber ?? "",
    row.source === "live" ? "Live" : row.source === "chat" ? "Chat" : "",
    row.claimCode ?? "",
    isDeliveryStatus(row.deliveryStatus) ? DELIVERY_STATUS_CONFIG[row.deliveryStatus].label : row.status,
    row.itemCount,
    SETTLEMENT_LABELS[row.settlement],
  ];
}

/**
 * Splits an order into one table row per item. The first row keeps the order's
 * own cells; the later rows only fill the item columns (see the table below).
 */
/**
 * ONE ITEM = ONE ROW: each item of an order is its own, complete table row
 * (date, FB Name, type, action repeated). No merged cells.
 */
function expandItemRows(row: StatusRow): StatusRow[] {
  if (row.items.length <= 1) return [row];
  return row.items.map((item, index) => ({
    ...row,
    rowKey: `${row.id}-${index}`,
    codes: item.code,
    itemName: item.name,
    qty: item.qty,
    firstOfOrder: index === 0,
  }));
}

/** Order-level money columns: shown on the order's first row only, never repeated per item. */
const ORDER_MONEY_KEYS = ["amount", "totalPaid", "balance", "dpPaid"];

/** Totals for the Completed summary cards, split by how each transaction was settled. */
function summarizeCompleted(rows: StatusRow[]) {
  const sumOf = (list: StatusRow[]) => list.reduce((total, row) => total + row.amount, 0);
  const fullyPaid = rows.filter((row) => row.settlement === "fully_paid");
  const cod = rows.filter((row) => row.settlement === "cod");
  const withBalance = rows.filter((row) => row.settlement === "with_balance");
  return {
    count: rows.length,
    amount: sumOf(rows),
    fullyPaid: { count: fullyPaid.length, amount: sumOf(fullyPaid) },
    cod: { count: cod.length, amount: sumOf(cod) },
    withBalance: { count: withBalance.length, amount: withBalance.reduce((t, r) => t + r.balance, 0) },
  };
}

const SETTLEMENT_CLASS: Record<Settlement, string> = {
  fully_paid: "border-success/30 bg-success/10 text-success",
  cod: "border-amber-400/30 bg-amber-400/10 text-amber-300",
  with_balance: "border-danger/30 bg-danger/10 text-danger",
};

function SettlementBadge({ settlement, balance }: { settlement: Settlement; balance: number }) {
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide ${SETTLEMENT_CLASS[settlement]}`}
      title={settlement === "with_balance" ? `Balance still due: ${formatCurrency(balance)}` : undefined}
    >
      {SETTLEMENT_LABELS[settlement]}
    </span>
  );
}

/** Shared list view for the Paid, Shipped, Claimed, Cancelled, RTO, and Branch Collect pages. */
export async function StatusOrdersView({ kind, searchParams }: StatusOrdersViewProps) {
  const meta = META[kind];
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q : undefined;
  // Result of an action done on another page (e.g. booking from View Order → back to Paid).
  const notice = typeof params.notice === "string" ? params.notice.slice(0, 300) : null;
  const dismissParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key !== "notice" && typeof value === "string") dismissParams.set(key, value);
  }
  const dismissHref = `${PAGE_PATHS[kind]}${dismissParams.size > 0 ? `?${dismissParams.toString()}` : ""}`;
  const sort = readSortParams<StatusSortKey>(params, SORT_KEYS, { key: "fbName", dir: "asc" });

  let orders: Order[] | null = null;
  let dbError: { title: string; description: string } | null = null;

  try {
    if (kind === "paid") {
      orders = await fetchPaidPageOrders({ q });
    } else if (kind === "completed") {
      // Final records: fully paid orders marked Completed + claimed Branch Collect orders.
      const [completed, claimed] = await Promise.all([
        fetchOrders({ status: "completed", q }),
        fetchOrders({ status: "claimed", q }),
      ]);
      orders = [...completed, ...claimed];
    } else {
      orders = await fetchOrders({ status: kind, q });
    }
  } catch (error) {
    dbError = describeDbError(error);
  }

  // Completed page filters (Regular / Pasabuy, and a date range). Other pages ignore them.
  const rawType = typeof params.type === "string" ? params.type : "";
  const typeFilter: TypeFilter = (TYPE_FILTERS as readonly string[]).includes(rawType)
    ? (rawType as TypeFilter)
    : "all";
  const from = typeof params.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(params.from) ? params.from : "";
  const to = typeof params.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(params.to) ? params.to : "";

  const allRows = (orders ?? []).map((order) => {
    const row = buildRow(order, kind);
    // Booked: the same parcel's other entries (same customer + booking ref) can ship together.
    if (kind === "booked") row.shipRelated = shippingCompanions(order, orders ?? []);
    return row;
  });
  const visibleRows =
    kind !== "completed"
      ? allRows
      : allRows.filter((row) => {
          // "Pasabuy" includes Pasabuy COD; "Regular" is only the plain Regular type.
          if (typeFilter === "pasabuy" && !isPasabuyType(row.reservationType)) return false;
          if (typeFilter === "regular" && row.reservationType !== "regular") return false;
          const day = manilaDay(row.date);
          if (from && day < from) return false;
          if (to && day > to) return false;
          return true;
        });

  const rows = sortRows(
    visibleRows,
    (row) =>
      sort.key === "date"
        ? row.date
        : sort.key === "itemName"
          ? row.itemName
          : sort.key === "orderType"
            ? row.orderType
            : row.fbName,
    sort.dir
  );
  const summary = kind === "completed" ? summarizeCompleted(rows) : null;
  const bulkActions = BULK_ACTIONS[kind];
  const baseColumns = buildColumns(kind, meta.dateLabel, sort);
  const columns: Column<StatusRow>[] =
    bulkActions.length > 0
      ? [
          {
            key: "select",
            header: "Select",
            headerContent: <SelectAllCheckbox />,
            className: "w-10",
            render: (row) => <RowCheckbox id={row.id} label={`${row.fbName}'s order`} />,
          },
          ...baseColumns,
        ]
      : baseColumns;

  // Item columns fill every row; every other column spans the order's item rows,
  // so one order reads as one row.
  // Flat table: every item row renders every column (no merged cells). Order
  // money appears once per order so it is never read or added up per item.
  const ITEM_COLUMN_KEYS = ["codes", "itemName", "qty"];
  const tableColumns: Column<StatusRow>[] = columns.map((column) =>
    ORDER_MONEY_KEYS.includes(column.key)
      ? {
          ...column,
          render: (row: StatusRow) =>
            row.firstOfOrder ? (
              column.render(row)
            ) : (
              <span className="text-muted" title="Same order as the row above — shown once per order">
                —
              </span>
            ),
        }
      : column
  );
  const showsItemColumns = columns.some((column) => ITEM_COLUMN_KEYS.includes(column.key));
  const tableRows = showsItemColumns ? rows.flatMap(expandItemRows) : rows;

  return (
    <div className="space-y-6">
      <PageHeader
        title={meta.title.toUpperCase()}
        description={meta.description}
        actions={
          <>
            <SearchInput placeholder="Search orders…" />
            <ExportButton
              filename={`${kind}-orders.csv`}
              headers={CSV_BASE_HEADERS}
              rows={rows.map(toCsvRow)}
            />
          </>
        }
      />

      {notice ? (
        <div
          role="status"
          className="flex items-start justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-emerald-400"
        >
          <span>{notice}</span>
          <Link href={dismissHref} replace scroll={false} aria-label="Dismiss" className="rounded px-1 opacity-70 hover:opacity-100">
            ✕
          </Link>
        </div>
      ) : null}

      {summary ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label="Completed transactions"
            value={summary.count.toLocaleString("en-US")}
            hint={`${formatCurrency(summary.amount)} total`}
          />
          <StatCard
            label="Fully Paid"
            value={summary.fullyPaid.count.toLocaleString("en-US")}
            hint={formatCurrency(summary.fullyPaid.amount)}
            variant="success"
          />
          <StatCard
            label="COD (collected at branch)"
            value={summary.cod.count.toLocaleString("en-US")}
            hint={formatCurrency(summary.cod.amount)}
          />
          <StatCard
            label="With balance (needs attention)"
            value={summary.withBalance.count.toLocaleString("en-US")}
            hint={summary.withBalance.count > 0 ? `${formatCurrency(summary.withBalance.amount)} still due` : "None"}
          />
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{meta.title}</CardTitle>
          <CardDescription>{q ? `Filtered by “${q}”.` : meta.description}</CardDescription>
        </CardHeader>
        <CardContent className="px-0 pb-0">
          {kind === "completed" ? (
            <form method="get" className="flex flex-wrap items-end gap-3 px-5 pb-4">
              {q ? <input type="hidden" name="q" value={q} /> : null}
              <input type="hidden" name="sort" value={sort.key} />
              <input type="hidden" name="dir" value={sort.dir} />
              <div>
                <Label htmlFor="claimed-type">Order type</Label>
                <select
                  id="claimed-type"
                  name="type"
                  defaultValue={typeFilter}
                  className="h-10 rounded-lg border border-white/15 bg-background/60 px-3 text-sm text-foreground focus:border-primary"
                >
                  <option value="all">All types</option>
                  <option value="regular">Regular</option>
                  <option value="pasabuy">Pasabuy</option>
                </select>
              </div>
              <div>
                <Label htmlFor="claimed-from">From</Label>
                <Input id="claimed-from" type="date" name="from" defaultValue={from} />
              </div>
              <div>
                <Label htmlFor="claimed-to">To</Label>
                <Input id="claimed-to" type="date" name="to" defaultValue={to} />
              </div>
              <Button type="submit">Apply</Button>
              <Link
                href="/orders/completed"
                className="inline-flex h-10 items-center rounded-lg px-3 text-sm text-muted transition-colors hover:text-foreground"
              >
                Reset
              </Link>
            </form>
          ) : null}
          {dbError ? (
            <div className="px-5 pb-5">
              <ErrorState title={dbError.title} description={dbError.description} />
            </div>
          ) : (
            <SelectionProvider
              ids={rows.map((row) => row.id)}
              groupOf={Object.fromEntries(rows.map((row) => [row.id, fbNameKey(row.fbName)]))}
            >
              {bulkActions.length > 0 ? (
                <BulkActionBar
                  actions={bulkActions}
                  bookingEntries={
                    bulkActions.includes("book")
                      ? Object.fromEntries(rows.map((row) => [row.id, { fbName: row.fbName, label: row.itemName }]))
                      : undefined
                  }
                />
              ) : null}
              <DataTable
                columns={tableColumns}
                rows={tableRows}
                rowKey={(row) => row.rowKey}
                empty={
                  <EmptyState
                    icon={<Package className="h-8 w-8" aria-hidden />}
                    title={meta.emptyTitle}
                    description={meta.emptyDescription}
                  />
                }
              />
            </SelectionProvider>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
