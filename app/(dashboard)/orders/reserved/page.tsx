import type { Order } from "@/types";
import { describeDbError, fetchOrders, hasRecordedPayment } from "@/lib/supabase/queries";
import { calculatePaymentBalance } from "@/lib/utils/payment-validation";
import { isCodType } from "@/lib/utils/reservation-type";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { ExportButton } from "@/components/filters/export-button";
import { DateFilter } from "@/components/filters/date-filter";
import { formatDate } from "@/lib/utils/format";
import { parseDayParam } from "@/lib/utils/date-filter";
import { SearchInput } from "@/components/filters/search-input";
import {
  ReservedItemsTable,
  type ReservedItemRow,
  type ReservedSummary,
} from "@/components/orders/reserved-items-view";
import { AddReservationButton } from "@/components/orders/add-reservation-button";
import { ImportReservationsButton } from "@/components/orders/import-reservations-button";

interface ReservedItemsPageProps {
  searchParams: Promise<{ q?: string; date?: string }>;
}

export const metadata = { title: "Reserved Items" };

function buildRow(order: Order): ReservedItemRow {
  const firstItem = (order.items ?? [])[0];
  const itemsList = (order.items ?? []).map((item) => ({
    id: item.id,
    name: item.product?.name ?? "—",
    sku: item.product?.sku ?? null,
    category: item.product?.category?.name ?? null,
    quantity: item.quantity,
    unitPrice: Number(item.unit_price),
  }));

  const itemNameDisplay =
    itemsList.length === 0
      ? "—"
      : itemsList.length === 1
        ? itemsList[0].name
        : itemsList.map((it) => `${it.name} (x${it.quantity})`).join(", ");

  const reservationTotal =
    Number(order.total_amount) + Number(order.shipping_fee ?? 0);
  const paymentSummary = calculatePaymentBalance(
    reservationTotal,
    (order.payments ?? []).map((payment) => ({ amount: Number(payment.amount) }))
  );
  const downpayment = (order.payments ?? [])
    .filter((payment) => payment.kind === "downpayment")
    .reduce((sum, payment) => sum + Number(payment.amount), 0);

  return {
    id: order.id,
    createdAt: order.created_at,
    invoiceNumber: order.order_number,
    fbName: order.customer?.fb_name || "—",
    customerName: order.customer?.name ?? "—",
    phone: order.customer?.phone ?? null,
    address: order.customer?.address ?? null,
    itemName: itemNameDisplay,
    items: itemsList,
    itemCode: firstItem?.product?.sku ?? null,
    category: firstItem?.product?.category?.name ?? null,
    qty: (order.items ?? []).reduce((sum, item) => sum + item.quantity, 0),
    unitPrice: Number(firstItem?.unit_price ?? 0),
    amount: reservationTotal,
    discount: Number(order.discount ?? 0),
    shippingFee: Number(order.shipping_fee ?? 0),
    dpPaid: downpayment,
    totalPaid: paymentSummary.totalPaid,
    balance: paymentSummary.remainingBalance,
    status: order.status,
    type: order.reservation_type ?? "regular",
    source: order.order_source ?? null,
  };
}

function buildSummary(rows: ReservedItemRow[], amountToPay: number): ReservedSummary {
  return {
    totalReserve: rows.length,
    amountToPay,
    totalDp: rows.reduce((sum, row) => sum + row.dpPaid, 0),
    totalCod: rows.reduce((sum, row) => sum + (isCodType(row.type) ? row.amount : 0), 0),
  };
}

export default async function ReservedItemsPage({ searchParams }: ReservedItemsPageProps) {
  const params = await searchParams;
  // No date selected = all reservation dates.
  const date = parseDayParam(params.date) ?? undefined;
  const q = params.q?.trim() || undefined;

  let orders: Order[] | null = null;
  let dbError: { title: string; description: string } | null = null;

  try {
    orders = await fetchOrders({ status: "reserved", date, q });
  } catch (error) {
    dbError = describeDbError(error);
  }

  // Reservations with any downpayment/payment are listed on the Paid page.
  const rows = (orders ?? []).filter((order) => !hasRecordedPayment(order)).map(buildRow);
  const summary = buildSummary(
    rows,
    rows.reduce((sum, row) => sum + row.balance, 0)
  );

  const csvRows = rows.map((row) => [
    row.createdAt,
    row.type,
    row.fbName,
    row.itemName,
    row.qty,
    row.amount,
    row.dpPaid,
    row.balance,
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="RESERVED ITEMS"
        description={date ? `Reservations made on ${formatDate(`${date}T12:00:00+08:00`)}.` : "All open reservations."}
        actions={
          <>
            <DateFilter value={date ?? null} />
            <SearchInput placeholder="Code, item, FB name, customer, status…" className="w-full sm:w-auto" />
            <ExportButton
              filename={`reserved-items-${date ?? "all"}.csv`}
              headers={[
                "Reserve Date",
                "Order Type",
                "FB Name",
                "Item",
                "Qty",
                "Amount",
                "DP",
                "Balance",
              ]}
              rows={csvRows}
            />
          </>
        }
      />

      <Card>
        <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Reserved Items</CardTitle>
            <CardDescription>
              {q || date
                ? `${rows.length} result${rows.length === 1 ? "" : "s"}${q ? ` for “${q}”` : ""}${date ? ` on ${formatDate(`${date}T12:00:00+08:00`)}` : ""}.`
                : "Select reservations to record a payment, cancel, or archive them."}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ImportReservationsButton />
            <AddReservationButton />
          </div>
        </CardHeader>
        <CardContent className="px-0 pb-0">
          {dbError ? (
            <div className="px-5 pb-5">
              <ErrorState title={dbError.title} description={dbError.description} />
            </div>
          ) : (
            <ReservedItemsTable
              rows={rows}
              summary={summary}
              empty={
                <EmptyState
                  title="No reserved items"
                  description={
                    q || date
                      ? "No reservations match this search/date. Clear the date or search to see all reservations."
                      : "No open reservations yet."
                  }
                />
              }
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
