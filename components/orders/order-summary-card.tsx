"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { BadgeCheck, Check, CreditCard, FileText, Hash, Image as LucideImage, Pencil, X } from "lucide-react";
import type { Order } from "@/types";
import { formatDateTime, formatCurrency, formatDate, formatReservationType } from "@/lib/utils/format";
import { getShippingDetails } from "@/lib/utils/invoice";
import { PAYMENT_STATUS_LABELS, getPaymentPosition, type PaymentStatus } from "@/lib/utils/payment-status";
import { PAYMENT_METHODS } from "@/lib/utils/payment-validation";
import { setOrderDownpayment } from "@/app/(dashboard)/orders/order-edit-actions";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { FieldSection, FieldValue, Input, filledFieldClass } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { BookButton, ShipButton } from "@/components/orders/workflow-dialogs";
import { bookingCompanions, canBook as canBookEntry, canShip as canShipEntry, shippingCompanions } from "@/lib/utils/workflow";
import { PaymentFormModal } from "@/components/orders/payment-form";
import { PaymentEntryActions } from "@/components/orders/payment-entry-actions";
import { OrderSourceBadge } from "@/components/orders/order-source-badge";
import { OrderItemsEditor } from "@/components/orders/order-items-editor";
import { cn } from "@/lib/utils/cn";

const PAYMENT_STATUS_CLASS: Record<PaymentStatus, string> = {
  fully_paid: "border-success/30 bg-success/10 text-success",
  paid_with_balance: "border-amber-400/30 bg-amber-400/10 text-amber-300",
  unpaid: "border-zinc-500/30 bg-zinc-500/10 text-zinc-300",
};

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider",
        PAYMENT_STATUS_CLASS[status]
      )}
    >
      {PAYMENT_STATUS_LABELS[status]}
    </span>
  );
}

/** Statuses whose items/downpayment can still be changed (shipping not started). */
const EDITABLE_STATUSES = new Set(["reserved", "paid", "booked"]);

export function OrderSummaryCard({
  order,
  relatedEntries = [],
}: {
  order: Order;
  /** This customer's other entries on the same invoice (offered when booking/shipping one parcel). */
  relatedEntries?: Order[];
}) {
  const router = useRouter();
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [notice, setNotice] = useState<{ message: string; tone: "success" | "error" } | null>(null);

  // orders.total_amount is already net of the discount; do not subtract it twice.
  const money = getPaymentPosition(order);
  const discount = Number(order.discount ?? 0);
  const shippingFee = Number(order.shipping_fee ?? 0);
  const downpayment = (order.payments ?? [])
    .filter((payment) => payment.kind === "downpayment")
    .reduce((sum, payment) => sum + Number(payment.amount), 0);
  const balancePayments = Math.round((money.totalPaid - downpayment) * 100) / 100;

  // Booking needs at least a downpayment: plain reservations must record a payment first.
  const canBook = canBookEntry(order);
  const canShip = canShipEntry(order);
  const canRecordPayment = order.status !== "cancelled" && money.balance > 0;
  const editable = EDITABLE_STATUSES.has(order.status);
  // Reserved/Paid are payment states; later stages are shown as a separate fulfilment status.
  const showFulfilment = !["reserved", "paid"].includes(order.status);
  const shipping = getShippingDetails(order.customer);

  function showNotice(message: string, tone: "success" | "error" = "success") {
    setNotice({ message, tone });
  }

  return (
    <>
      {notice ? (
        <div
          role="status"
          className={cn(
            "flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm font-medium",
            notice.tone === "success"
              ? "border-success/30 bg-success/10 text-success"
              : "border-danger/30 bg-danger/10 text-danger"
          )}
        >
          <span>{notice.message}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="rounded p-0.5 opacity-70 hover:opacity-100">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      ) : null}

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <CardTitle>Order Summary</CardTitle>
            <CardDescription>Order no. {order.order_number}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* BOOK after reviewing this order and booking it in LBC: asks for the Booking Reference Number. */}
            {canBook ? (
              <BookButton
                orderId={order.id}
                fbName={order.customer?.fb_name ?? "—"}
                again={order.status === "rto"}
                related={bookingCompanions(order, relatedEntries)}
                returnTo={order.status === "rto" ? "/orders/rto" : "/orders/paid"}
                onDone={(message) => showNotice(message)}
              />
            ) : null}
            {canShip ? (
              <ShipButton
                orderId={order.id}
                fbName={order.customer?.fb_name ?? "—"}
                bookingReference={order.booking_reference ?? null}
                related={shippingCompanions(order, relatedEntries)}
                onDone={(message) => showNotice(message)}
              />
            ) : null}
            {canRecordPayment ? (
              <Button size="sm" onClick={() => setShowPaymentModal(true)}>
                <BadgeCheck className="h-4 w-4" aria-hidden />
                Record Payment
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="space-y-4 pt-0">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <FieldValue label="Payment Status" tone={money.status === "fully_paid" ? "downpayment" : money.status === "paid_with_balance" ? "balance" : "neutral"}>
              <PaymentStatusBadge status={money.status} />
            </FieldValue>
            {showFulfilment ? (
              <FieldValue label="Order Status" tone="neutral">
                <StatusBadge status={order.status} />
              </FieldValue>
            ) : null}
            <FieldValue label="Type" tone="neutral">{formatReservationType(order.reservation_type)}</FieldValue>
            {/* One date: when the order was recorded (the only order date stored). */}
            <FieldValue label="Order Date" tone="neutral">{formatDateTime(order.created_at)}</FieldValue>
          </div>

          <FieldSection title="Customer" tone="fb">
            <div className="space-y-3">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-xs font-bold uppercase tracking-wider text-sky-300">FB:</span>
                <span className="break-words text-base font-semibold text-sky-100">{order.customer?.fb_name?.trim() || "—"}</span>
                <OrderSourceBadge source={order.order_source} />
              </p>
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-slate-300">Shipping Details:</p>
                <div className="mt-1 space-y-0.5 text-sm uppercase">
                  <p className={shipping.name ? "break-words font-semibold text-foreground" : "normal-case italic text-muted"}>
                    {shipping.name ?? "No recipient name"}
                  </p>
                  <p className={shipping.phone ? "break-words text-secondary" : "normal-case italic text-muted"}>
                    {shipping.phone ?? "No contact number"}
                  </p>
                  <p className={shipping.address ? "break-words text-secondary" : "normal-case italic text-muted"}>
                    {shipping.address ?? "No address"}
                  </p>
                </div>
              </div>
            </div>
          </FieldSection>

          {/* Three separate identifiers: LBC booking, courier tracking, and the COD claim code. */}
          {order.booking_reference || order.tracking_number || order.claim_code ? (
            <FieldSection title="Shipping" tone="shipping">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <FieldValue label="Booking Ref No." tone="shipping">
                  <span className="font-mono">{order.booking_reference || "—"}</span>
                </FieldValue>
                <FieldValue label="Tracking No." tone="shipping">
                  <span className="font-mono">{order.tracking_number || "—"}</span>
                </FieldValue>
                <FieldValue label="Claim Code" tone="shipping">
                  <span className="font-mono">{order.claim_code || "—"}</span>
                </FieldValue>
              </div>
            </FieldSection>
          ) : null}

          <FieldSection title={`Items (${(order.items ?? []).length})`} tone="neutral">
            {(order.items ?? []).length > 0 ? (
              <OrderItemsEditor
                items={order.items ?? []}
                editable={editable}
                discount={discount}
                shippingFee={shippingFee}
                onNotice={showNotice}
              />
            ) : (
              <p className="text-sm text-muted">No items recorded for this order.</p>
            )}
            {!editable && order.status !== "cancelled" ? (
              <p className="mt-2 text-xs text-muted">Items can no longer be changed because the order has shipped.</p>
            ) : null}
          </FieldSection>

          <FieldSection title="Payment" tone="payment">
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <FieldValue label="Total Amount" tone="neutral">
                <span className="font-semibold tabular-nums text-pink-light">{formatCurrency(money.grandTotal)}</span>
              </FieldValue>
              <DownpaymentField
                orderId={order.id}
                downpayment={downpayment}
                maxDownpayment={Math.max(money.grandTotal - balancePayments, 0)}
                hasDownpaymentRecord={(order.payments ?? []).some((payment) => payment.kind === "downpayment")}
                editable={order.status !== "cancelled"}
                onNotice={showNotice}
              />
              <FieldValue label="Total Paid" tone="payment">
                <span className="font-semibold tabular-nums text-emerald-300">{formatCurrency(money.totalPaid)}</span>
              </FieldValue>
              <FieldValue label="Balance" tone={money.balance > 0 ? "balance" : "downpayment"}>
                <span className={cn("font-bold tabular-nums", money.balance > 0 ? "text-amber-300" : "text-emerald-300")}>
                  {formatCurrency(money.balance)}
                </span>
              </FieldValue>
            </div>
          </FieldSection>

          <div className="border-t border-white/10 pt-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-semibold uppercase tracking-wider text-muted">Payment History</p>
              <span className="text-xs text-muted">Total Paid: {formatCurrency(money.totalPaid)}</span>
            </div>

            {(order.payments ?? []).length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.03] p-4 text-sm text-muted">
                <p className="font-medium text-foreground">No advance payment recorded</p>
                <p className="mt-0.5 text-xs text-muted">
                  Remaining balance of <span className="font-semibold text-pink-light">{formatCurrency(money.balance)}</span> is payable upon delivery (Cash on Delivery / COD).
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {(order.payments ?? []).map((payment, index) => (
                  <div key={`${payment.id}-${index}`} className="rounded-lg border border-white/10 bg-white/5 p-4">
                    <div className="mb-2 flex flex-wrap items-start justify-between gap-4">
                      <div className="flex items-center gap-2 text-sm">
                        <span className="font-semibold capitalize text-foreground">
                          {payment.kind === "downpayment" ? "Downpayment" : "Balance Payment"}
                        </span>
                        <span className="text-muted">•</span>
                        <span className="font-medium text-emerald-300">{formatCurrency(Number(payment.amount))}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2 text-xs text-muted">
                          <CreditCard className="h-3 w-3" aria-hidden />
                          {payment.created_at ? formatDate(payment.created_at) : "—"}
                        </div>
                        {order.status !== "cancelled" && payment.id ? (
                          <PaymentEntryActions
                            payment={{
                              id: payment.id,
                              amount: Number(payment.amount),
                              payment_method: payment.payment_method ?? "Cash",
                              reference_number: payment.reference_number ?? null,
                              notes: payment.notes ?? null,
                            }}
                            onChanged={(msg) => {
                              showNotice(msg);
                              router.refresh();
                            }}
                          />
                        ) : null}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                      <div className="flex items-center gap-2">
                        <Hash className="h-3.5 w-3.5 text-muted" aria-hidden />
                        <span className="text-muted">Payment Method:</span>
                        <span className="font-medium text-foreground">{payment.payment_method}</span>
                      </div>
                      {payment.reference_number ? (
                        <div className="flex min-w-0 items-center gap-2">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
                          <span className="text-muted">Reference:</span>
                          <span className="break-all font-mono font-medium text-foreground">{payment.reference_number}</span>
                        </div>
                      ) : null}
                    </div>
                    {payment.notes ? (
                      <div className="mt-2 break-words text-sm">
                        <span className="text-muted">Notes: </span>
                        <span className="text-foreground">{payment.notes}</span>
                      </div>
                    ) : null}
                    {payment.evidence && payment.evidence.length > 0 ? (
                      <div className="mt-3">
                        <span className="text-xs font-medium text-muted">Proof of Payment:</span>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {payment.evidence.map((ev) => (
                            <a
                              key={ev.id}
                              href={`/api/storage/${ev.storage_path}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="group relative h-20 w-20 overflow-hidden rounded-lg border border-white/10 bg-white/5"
                            >
                              <Image
                                src={`/api/storage/${ev.storage_path}`}
                                alt={`Payment evidence ${ev.id}`}
                                fill
                                className="object-cover transition-transform duration-200 group-hover:scale-105"
                                loading="lazy"
                                sizes="80px"
                              />
                              <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                                <LucideImage className="h-5 w-5 text-white" aria-hidden />
                              </div>
                            </a>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {showPaymentModal ? (
        <PaymentFormModal
          reservation={{
            id: order.id,
            fbName: order.customer?.fb_name ?? "",
            amount: money.grandTotal,
            totalPaid: money.totalPaid,
            balance: money.balance,
          }}
          onClose={() => setShowPaymentModal(false)}
          onSuccess={(msg) => {
            setShowPaymentModal(false);
            showNotice(msg);
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Downpayment with an inline editor. Saving adjusts the existing downpayment
 * record (with an audit note) or records one; balance payments are untouched.
 */
function DownpaymentField({
  orderId,
  downpayment,
  maxDownpayment,
  hasDownpaymentRecord,
  editable,
  onNotice,
}: {
  orderId: string;
  downpayment: number;
  maxDownpayment: number;
  hasDownpaymentRecord: boolean;
  editable: boolean;
  onNotice: (message: string, tone?: "success" | "error") => void;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(String(downpayment));
  const [method, setMethod] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function save() {
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 0) {
      setError("Downpayment cannot be negative.");
      return;
    }
    if (value > maxDownpayment + 0.005) {
      setError(`Downpayment cannot be more than ${formatCurrency(maxDownpayment)}.`);
      return;
    }
    if (!hasDownpaymentRecord && value > 0 && !method) {
      setError("Select how the downpayment was paid.");
      return;
    }
    startTransition(async () => {
      const result = await setOrderDownpayment(orderId, value, method);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setEditing(false);
      setError(null);
      onNotice(`Downpayment saved. Balance is now ${formatCurrency(result.remainingBalance)}.`);
      router.refresh();
    });
  }

  if (!editing) {
    return (
      <FieldValue label="Downpayment" tone="downpayment">
        <span className="inline-flex items-center gap-2">
          <span className="font-semibold tabular-nums text-emerald-300">{formatCurrency(downpayment)}</span>
          {editable ? (
            <button
              type="button"
              onClick={() => {
                setAmount(String(downpayment));
                setMethod("");
                setError(null);
                setEditing(true);
              }}
              className="rounded p-1 text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground"
              aria-label="Edit downpayment"
              title="Edit downpayment"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : null}
        </span>
      </FieldValue>
    );
  }

  const value = Number(amount);
  const projectedBalance = Number.isFinite(value) ? Math.max(maxDownpayment - value, 0) : null;

  return (
    <div className="col-span-2 space-y-2 rounded-lg border border-emerald-500/20 bg-emerald-500/[0.04] p-3">
      <label className="block">
        <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-emerald-300">Downpayment</span>
        <Input
          variant="filled"
          type="number"
          min={0}
          step="0.01"
          max={maxDownpayment}
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          autoFocus
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-emerald-300/85">
          Payment method {hasDownpaymentRecord ? "(optional — keeps current)" : "*"}
        </span>
        <select value={method} onChange={(event) => setMethod(event.target.value)} className={filledFieldClass}>
          <option value="">{hasDownpaymentRecord ? "Keep current method" : "Select method…"}</option>
          {PAYMENT_METHODS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      {projectedBalance !== null ? (
        <p className="text-xs text-muted">
          Balance after saving: <strong className="text-amber-300">{formatCurrency(projectedBalance)}</strong>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => setEditing(false)}
          disabled={isPending}
          className="inline-flex h-8 items-center gap-1 rounded-md border border-white/10 px-2.5 text-xs text-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" aria-hidden /> Cancel
        </button>
        <button
          type="button"
          onClick={save}
          disabled={isPending}
          className="inline-flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-60"
        >
          <Check className="h-3.5 w-3.5" aria-hidden /> {isPending ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}
