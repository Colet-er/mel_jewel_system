"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Printer, Image as LucideImage, CreditCard, Calendar, BadgeCheck, X } from "lucide-react";
import Image from "next/image";
import type { Order, ReservationType } from "@/types";
import {
  BUSINESS_NAME,
  REGULAR_COPY_BUTTONS,
  buildInvoiceSummary,
  getShippingDetails,
  getInvoiceMessage,
  getInvoiceStatusLabel,
  getInvoiceTransactionLabel,
  resolveInvoiceTemplate,
  type InvoiceSummary,
} from "@/lib/utils/invoice";
import { formatCurrency, formatDate } from "@/lib/utils/format";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { PaymentFormModal } from "@/components/orders/payment-form";
import { PaymentEntryActions } from "@/components/orders/payment-entry-actions";
import { updateOrderTransactionType } from "@/app/(dashboard)/orders/reserved/actions";
import { cn } from "@/lib/utils/cn";
import { cleanupInvoicePrint, prepareInvoicePrint } from "@/lib/utils/invoice-print";

function SummaryRow({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-1 text-xs sm:text-sm">
      <span className="font-medium text-zinc-500">{label}</span>
      <span className="font-semibold tabular-nums text-zinc-800">{value}</span>
    </div>
  );
}

/**
 * FB NAME is the order's identifier; SHIPPING DETAILS are the recipient's own
 * name, contact number, and address (all from the order's customer record).
 * Missing values are shown as "Not provided" rather than left blank or filled
 * with another field.
 */
function InvoiceCustomerBlock({ customer }: { customer: Order["customer"] | null }) {
  const fbName = customer?.fb_name?.trim() || "";
  const shipping = getShippingDetails(customer);
  return (
    <div className="min-w-0 space-y-2.5">
      <p className="text-sm leading-snug">
        <span className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-pink-500">FB Name: </span>
        <span className="break-words font-bold text-zinc-900">{fbName || "—"}</span>
      </p>
      <div>
        <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-pink-500">Shipping Details:</p>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
          <dt className="font-semibold uppercase text-zinc-400">Name:</dt>
          <dd className={shipping.name ? "break-words font-semibold text-zinc-900" : "italic text-zinc-400"}>
            {shipping.name ?? "Not provided"}
          </dd>
          <dt className="font-semibold uppercase text-zinc-400">Contact No:</dt>
          <dd className={shipping.phone ? "break-words text-zinc-800" : "italic text-zinc-400"}>
            {shipping.phone ?? "Not provided"}
          </dd>
          <dt className="font-semibold uppercase text-zinc-400">Address:</dt>
          <dd className={shipping.address ? "max-w-sm break-words text-zinc-800" : "italic text-zinc-400"}>
            {shipping.address ?? "Not provided"}
          </dd>
        </dl>
      </div>
    </div>
  );
}

function CopyButton({ label, message }: { label: string; message: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(message);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = message;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }, [message]);

  return (
    <Button variant="secondary" size="sm" onClick={handleCopy}>
      {copied ? (
        <Check className="h-4 w-4 text-success" aria-hidden />
      ) : (
        <Copy className="h-4 w-4 text-muted" aria-hidden />
      )}
      {copied ? "Copied!" : `COPY ${label}`}
    </Button>
  );
}

function CopyPanel({ order, summary }: { order: Order; summary: InvoiceSummary }) {
  const template = resolveInvoiceTemplate(order);
  const type = (order.reservation_type ?? "regular") as ReservationType;

  if (type === "regular") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {REGULAR_COPY_BUTTONS.map((button) => (
          <CopyButton key={button.id} label={button.label} message={button.message} />
        ))}
      </div>
    );
  }

  return <CopyButton label="Message" message={getInvoiceMessage(template, summary)} />;
}

export function InvoiceView({
  order: initialOrder,
  entries: initialEntries,
  onOrderChanged,
}: {
  /** The invoice: one entry, or several entries of one FB Name combined (lib/utils/invoice-group.ts). */
  order: Order;
  /** The separate entries on this invoice. Omitted → the invoice is just `order`. */
  entries?: Order[];
  /** Called after a payment or type change so a host (e.g. the invoice modal) can reload. */
  onOrderChanged?: () => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [currentOrder, setCurrentOrder] = useState<Order>(initialOrder);
  const order = currentOrder;
  const entries = initialEntries && initialEntries.length > 0 ? initialEntries : [initialOrder];
  const isCombined = entries.length > 1;
  /** Record Payment covers the whole (combined) invoice; see components/orders/payment-form.tsx. */
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const invoiceRef = useRef<HTMLDivElement>(null);

  // Print a clean copy of the invoice (also for Ctrl+P) so long invoices flow onto extra pages.
  useEffect(() => {
    const before = () => {
      prepareInvoicePrint(invoiceRef.current);
    };
    const after = () => cleanupInvoicePrint();
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
      cleanupInvoicePrint();
    };
  }, []);

  function handlePrint() {
    prepareInvoicePrint(invoiceRef.current);
    window.print();
  }
  const [notice, setNotice] = useState<string | null>(null);
  const [isUpdatingType, startTypeTransition] = useTransition();

  // Adopt freshly loaded order data (after a refresh/reload) unless a type change is in flight.
  const [prevInitialOrder, setPrevInitialOrder] = useState<Order>(initialOrder);
  if (initialOrder !== prevInitialOrder) {
    setPrevInitialOrder(initialOrder);
    if (!isUpdatingType) setCurrentOrder(initialOrder);
  }

  const currentType = (currentOrder.reservation_type ?? "regular") as ReservationType;

  async function handleTypeChange(newType: ReservationType) {
    if (newType === currentType || isUpdatingType) return;
    const ok = await confirm({
      title: "Change Transaction Type",
      description: isCombined
        ? `Change the transaction type to ${newType.toUpperCase()} for all ${entries.length} entries on this invoice?`
        : `Are you sure you want to change the transaction type to ${newType.toUpperCase()}?`,
      confirmLabel: "Change Type",
      variant: "primary",
    });
    if (!ok) return;
    const updated = { ...currentOrder, reservation_type: newType };
    setCurrentOrder(updated);

    startTypeTransition(async () => {
      let failed = 0;
      let lastError: string | undefined;
      for (const entry of entries) {
        const res = await updateOrderTransactionType(entry.id, newType);
        if (!res.ok) {
          failed += 1;
          lastError = res.message;
        }
      }
      if (failed === 0) {
        setNotice(`Transaction type successfully updated to ${newType.toUpperCase()}${isCombined ? ` for ${entries.length} entries` : ""}.`);
      } else {
        setNotice(`${failed} of ${entries.length} entries could not be updated: ${lastError ?? "Failed to update transaction type."}`);
      }
      router.refresh();
      onOrderChanged?.();
    });
  }

  const summary = buildInvoiceSummary(currentOrder);
  const transactionLabel = getInvoiceTransactionLabel(currentOrder, summary);
  const statusLabel = getInvoiceStatusLabel(currentOrder, summary);
  const isDeliveryLabel =
    transactionLabel === "COD" ||
    transactionLabel === "CASH ON DELIVERY (COD)";

  const allEvidence = currentOrder.payments?.flatMap((p) => p.evidence ?? []) ?? [];
  const canRecordPayment = currentOrder.status !== "cancelled" && summary.amountDue > 0;
  function handleRecordPayment() {
    setShowPaymentModal(true);
  }

  return (
    <div className="space-y-4">
      {notice ? (
        <div
          role="status"
          className="mx-auto flex max-w-2xl items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs sm:text-sm font-medium text-emerald-400"
        >
          <div className="flex items-center gap-2">
            <BadgeCheck className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-1 text-emerald-400/70 hover:bg-emerald-500/20 hover:text-emerald-400"
            aria-label="Dismiss notice"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      ) : null}

      <div className="invoice-actions mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-3">
        {/* Transaction Type Selector */}
        <div className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-elevated/70 p-1">
          <span className="pl-2 pr-1 text-xs font-semibold text-muted">Type:</span>
          {(
            [
              { value: "regular", label: "Regular" },
              { value: "cod", label: "Regular COD" },
              { value: "pasabuy", label: "Pasabuy" },
              { value: "pasabuy_cod", label: "Pasabuy COD" },
            ] as const
          ).map((t) => (
            <button
              key={t.value}
              type="button"
              disabled={isUpdatingType}
              onClick={() => handleTypeChange(t.value)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-bold transition-all disabled:opacity-50",
                currentType === t.value
                  ? "bg-primary text-white shadow-sm shadow-primary/25"
                  : "text-muted hover:bg-white/[0.06] hover:text-foreground"
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canRecordPayment ? (
            <Button size="sm" onClick={handleRecordPayment}>
              <BadgeCheck className="h-4 w-4" aria-hidden />
              Record Payment
            </Button>
          ) : null}
          <Button variant="secondary" size="sm" onClick={handlePrint}>
            <Printer className="h-4 w-4" aria-hidden />
            Print Invoice
          </Button>
        </div>
      </div>

      {isCombined ? (
        <p className="invoice-actions mx-auto max-w-2xl rounded-lg border border-sky-400/20 bg-sky-400/[0.06] px-3 py-2 text-xs text-sky-200">
          Combined invoice: {entries.length} entries for FB Name <strong>{currentOrder.customer?.fb_name}</strong>. Each entry
          stays a separate order; only this invoice compiles their items.
        </p>
      ) : null}

      <Card
        ref={invoiceRef}
        id="invoice-document"
        className="mx-auto max-w-2xl overflow-hidden rounded-xl border border-pink-300 bg-white text-zinc-800 shadow-lg"
      >
        <div className="h-1.5 bg-pink-500" />

        <header className="flex flex-col gap-4 border-b border-pink-200 px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-6">
          <div className="flex items-center gap-3">
            <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-pink-200 bg-pink-50 p-1">
              <Image
                src="/images/a_clean_graphic_logo_on_a_transparent_background.png"
                alt="Daily Pearls PH Logo"
                width={44}
                height={44}
                className="h-full w-full object-contain"
                priority
              />
            </div>
            <div>
              <p className="text-base font-black tracking-[0.1em] text-pink-600 sm:text-lg">
                {BUSINESS_NAME}
              </p>
              <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-zinc-400">
                Pearls · Jewelry · Gifts
              </p>
            </div>
          </div>

          <h1 className="text-2xl font-light tracking-tight text-pink-500 sm:text-3xl">
            Invoice
          </h1>
        </header>

        <section className="grid gap-4 border-b border-pink-200 px-4 py-3.5 sm:grid-cols-[1fr_auto] sm:px-6">
          <InvoiceCustomerBlock customer={order.customer ?? null} />

          <dl className="grid grid-cols-[auto_auto] content-start gap-x-4 gap-y-1 text-xs sm:min-w-48 sm:text-sm">
            <dt className="font-semibold text-zinc-400">Date</dt>
            <dd className="text-right font-medium text-zinc-800">{summary.date}</dd>
            <dt className="font-semibold text-zinc-400">Status</dt>
            <dd className="text-right font-bold text-pink-600">{statusLabel}</dd>
          </dl>
        </section>

        <div>
          <table className="fit-table text-left text-xs sm:text-sm">
            <thead>
              <tr className="bg-pink-500 text-xs sm:text-sm font-bold uppercase tracking-[0.14em] text-white">
                <th scope="col" className="w-28 px-4 py-2.5 text-left whitespace-nowrap sm:px-6">Code</th>
                <th scope="col" className="px-4 py-2.5 text-center sm:px-6">Items</th>
                <th scope="col" className="w-20 px-4 py-2.5 text-center whitespace-nowrap sm:px-6">Qty</th>
                <th scope="col" className="w-32 px-4 py-2.5 text-right whitespace-nowrap sm:px-6">Amount</th>
              </tr>
            </thead>
            <tbody>
              {summary.items.map((item, index) => (
                <tr
                  key={`${item.sku ?? item.name}-${index}`}
                  className="border-b border-pink-100/80 transition-colors hover:bg-pink-50/20"
                >
                  <td className="px-4 py-2.5 text-left whitespace-nowrap text-xs sm:text-sm font-medium text-zinc-700 sm:px-6">
                    {item.sku ?? "—"}
                  </td>
                  <td className="px-4 py-2.5 text-center text-xs sm:text-sm font-medium text-zinc-900 sm:px-6">
                    {item.name}
                  </td>
                  <td className="px-4 py-2.5 text-center whitespace-nowrap text-xs sm:text-sm font-semibold tabular-nums text-zinc-900 sm:px-6">
                    {item.quantity.toLocaleString("en-US")}
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap text-xs sm:text-sm font-semibold tabular-nums text-zinc-900 sm:px-6">
                    {formatCurrency(item.amount)}
                  </td>
                </tr>
              ))}
              {summary.items.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-6 text-center text-xs sm:text-sm text-zinc-400">
                    No items recorded for this order.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <section className="invoice-keep-together grid gap-4 px-4 py-4 sm:grid-cols-2 sm:px-6">
          <div className="flex flex-col justify-end">
            <p className="text-base font-black tracking-wide text-pink-500">THANK YOU 💗</p>
            <p className="text-xs italic text-zinc-500">for your purchase</p>
          </div>

          <div className="sm:ml-auto sm:w-full">
            <SummaryRow label="Subtotal" value={formatCurrency(summary.subtotal)} />
            <SummaryRow
              label="Less Discount"
              value={`−${formatCurrency(summary.discount)}`}
            />
            {summary.shippingFee > 0 ? (
              <SummaryRow
                label="Shipping Fee"
                value={formatCurrency(summary.shippingFee)}
              />
            ) : null}
            <SummaryRow
              label="Less Payment / Down Payment"
              value={`−${formatCurrency(summary.totalPaid)}`}
            />
            <div className="mt-2 flex items-center justify-between gap-4 rounded-lg bg-pink-500 px-3.5 py-2 text-white">
              <span className="text-xs font-extrabold uppercase tracking-wider">
                Amount Due
              </span>
              <span className="text-base font-black tabular-nums">
                {formatCurrency(summary.amountDue)}
              </span>
            </div>
          </div>
        </section>

        {allEvidence.length > 0 ? (
          <section className="border-t border-pink-200 px-4 py-4 sm:px-6">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 mb-2.5">Proof of Payments</h3>
            <div className="flex flex-wrap gap-2">
              {allEvidence.map((ev) => (
                <a
                  key={ev.id}
                  href={`/api/storage/${ev.storage_path}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group relative h-14 w-14 rounded-lg border border-pink-200 overflow-hidden bg-zinc-50"
                >
                  <Image
                    src={`/api/storage/${ev.storage_path}`}
                    alt={`Payment evidence ${ev.id}`}
                    fill
                    className="object-cover transition-transform duration-200 group-hover:scale-105"
                    loading="lazy"
                    sizes="56px"
                  />
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <LucideImage className="h-4 w-4 text-white" aria-hidden />
                  </div>
                </a>
              ))}
            </div>
          </section>
        ) : null}

        {(order.payments ?? []).length > 0 || canRecordPayment ? (
          <section className="border-t border-pink-200 px-4 py-4 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                <CreditCard className="h-3.5 w-3.5 text-pink-500" aria-hidden />
                Payment Details
              </h3>
            </div>

            {(order.payments ?? []).length === 0 ? (
              <div className="rounded-lg border border-dashed border-pink-200 bg-pink-50/50 p-3 text-xs text-zinc-600">
                <p className="font-semibold text-zinc-700">No advance payment recorded</p>
                <p className="text-[11px] text-zinc-500 mt-0.5">
                  Amount due of <strong className="text-pink-600 font-semibold">{formatCurrency(summary.amountDue)}</strong> is payable upon delivery (Cash on Delivery / COD).
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {(order.payments ?? []).map((payment, index) => (
                  <div
                    key={payment.id ?? index}
                    className="rounded-lg border border-pink-100 bg-pink-50 p-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-zinc-700">
                          {payment.kind === "downpayment" ? "Downpayment" : "Balance Payment"}
                        </span>
                        <span className="text-zinc-400">•</span>
                        <span className="font-medium text-zinc-600">{formatCurrency(payment.amount)}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-1 text-[11px] text-zinc-500">
                          <Calendar className="h-3 w-3" aria-hidden />
                          {payment.created_at ? formatDate(payment.created_at) : "—"}
                        </div>
                        {currentOrder.status !== "cancelled" && payment.id ? (
                          <span className="invoice-actions">
                          <PaymentEntryActions
                            payment={{
                              id: payment.id,
                              amount: Number(payment.amount),
                              payment_method: payment.payment_method ?? "Cash",
                              reference_number: payment.reference_number ?? null,
                              notes: payment.notes ?? null,
                            }}
                            tone="light"
                            onChanged={(msg) => {
                              setNotice(msg);
                              router.refresh();
                              onOrderChanged?.();
                            }}
                          />
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                      <div>
                        <span className="text-zinc-400">Method: </span>
                        <span className="font-medium text-zinc-700">{payment.payment_method}</span>
                      </div>
                      {payment.reference_number ? (
                        <div>
                          <span className="text-zinc-400">Ref: </span>
                          <span className="font-medium text-zinc-700">{payment.reference_number}</span>
                        </div>
                      ) : null}
                    </div>
                    {payment.notes ? (
                      <div className="mt-1 text-[11px]">
                        <span className="text-zinc-400">Notes: </span>
                        <span className="text-zinc-600">{payment.notes}</span>
                      </div>
                    ) : null}
                    {payment.evidence && payment.evidence.length > 0 ? (
                      <div className="mt-2">
                        <span className="text-[10px] font-medium text-zinc-500">Evidence:</span>
                        <div className="flex flex-wrap gap-1.5 mt-1">
                          {payment.evidence.map((ev) => (
                            <a
                              key={ev.id}
                              href={`/api/storage/${ev.storage_path}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="group relative h-12 w-12 rounded-md border border-pink-200 overflow-hidden bg-zinc-100"
                            >
                              <Image
                                src={`/api/storage/${ev.storage_path}`}
                                alt={`Payment evidence ${ev.id}`}
                                fill
                                className="object-cover transition-transform duration-200 group-hover:scale-105"
                                loading="lazy"
                                sizes="48px"
                              />
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                <LucideImage className="h-3.5 w-3.5 text-white" aria-hidden />
                              </div>
                            </a>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ))}
                {summary.amountDue > 0 ? (
                  <div className="rounded-lg border border-dashed border-pink-200 bg-pink-50/40 px-3 py-2 text-xs">
                    <span className="text-[11px] text-zinc-500">
                      Remaining balance: <strong className="text-pink-600 font-semibold">{formatCurrency(summary.amountDue)}</strong>
                    </span>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        ) : null}

        <footer
          className={
            isDeliveryLabel
              ? "bg-amber-400 px-4 py-2.5 text-center text-xs sm:text-sm font-extrabold tracking-[0.16em] text-amber-950 sm:px-6"
              : "bg-pink-500 px-4 py-2.5 text-center text-xs sm:text-sm font-extrabold tracking-[0.16em] text-white sm:px-6"
          }
        >
          {transactionLabel}
        </footer>
      </Card>

      <div className="invoice-actions mx-auto max-w-2xl">
        <CopyPanel order={currentOrder} summary={summary} />
      </div>

      {showPaymentModal ? (
        <PaymentFormModal
          reservation={{
            id: currentOrder.id,
            fbName: currentOrder.customer?.fb_name ?? "",
            amount: summary.totalAmount,
            totalPaid: summary.totalPaid,
            balance: summary.amountDue,
          }}
          onClose={() => setShowPaymentModal(false)}
          onSuccess={(msg) => {
            setShowPaymentModal(false);
            setNotice(msg);
            router.refresh();
            onOrderChanged?.();
          }}
        />
      ) : null}
    </div>
  );
}
