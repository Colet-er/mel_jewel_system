"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, X } from "lucide-react";
import {
  loadPaymentGroup,
  recordInvoicePayment,
  type PaymentGroupResult,
} from "@/app/(dashboard)/orders/payment-group-actions";
import { PAYMENT_METHODS, validatePaymentInput } from "@/lib/utils/payment-validation";
import { formatCurrency } from "@/lib/utils/format";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { useConfirm } from "@/components/ui/confirm-dialog";

export interface PaymentReservationSummary {
  id: string;
  fbName: string;
  amount: number;
  totalPaid: number;
  balance: number;
}

interface PaymentFormModalProps {
  /** Any entry on the invoice; the payment covers the whole combined invoice. */
  reservation: PaymentReservationSummary;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

const fieldClass =
  "h-10 w-full rounded-lg border border-white/10 bg-background/55 px-3 text-sm text-foreground shadow-inner shadow-black/5 transition-all duration-200 hover:border-white/20 focus:border-primary focus:bg-background/80 focus:ring-4 focus:ring-primary/10";

type LoadedGroup = Extract<PaymentGroupResult, { ok: true }>;

/**
 * Record Payment for a combined invoice: every entry of the FB Name on the same
 * invoice. The amount is split over the entries that still owe money, oldest
 * first (record_group_payment, migration 0037). One entry = a normal payment.
 */
export function PaymentFormModal({ reservation, onClose, onSuccess }: PaymentFormModalProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const [group, setGroup] = useState<LoadedGroup | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    loadPaymentGroup(reservation.id).then((result) => {
      if (!active) return;
      if (result.ok) setGroup(result);
      else setLoadError(result.message);
    });
    return () => {
      active = false;
    };
  }, [reservation.id]);

  const fbName = group?.fbName || (reservation.fbName && reservation.fbName !== "—" ? reservation.fbName : "");
  const fbLabel = fbName || "this customer";
  const combined = (group?.entryCount ?? 1) > 1;
  const total = group?.total ?? reservation.amount;
  const paid = group?.paid ?? reservation.totalPaid;
  const balance = group?.balance ?? reservation.balance;

  const parsedAmount = Number(amount);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending || !group) return;

    const validationError = validatePaymentInput({
      amount: parsedAmount,
      method,
      remainingBalance: balance,
      evidence: [],
    });
    if (validationError) {
      setError(validationError);
      return;
    }
    if (combined && parsedAmount <= 0) {
      setError("Enter an amount greater than zero.");
      return;
    }

    const ok = await confirm({
      title: "Record Payment",
      description: combined
        ? `Record ${formatCurrency(parsedAmount)} for ${fbLabel}'s combined invoice? It is applied to the invoice's entries, oldest first.`
        : `Record payment of ${formatCurrency(parsedAmount)} for ${fbLabel}'s order?`,
      confirmLabel: "Record Payment",
      variant: "primary",
    });
    if (!ok) return;

    startTransition(async () => {
      const result = await recordInvoicePayment(reservation.id, {
        amount: parsedAmount,
        method,
        reference,
        notes,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onSuccess(result.message);
      router.refresh();
      onClose();
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/65 p-4 py-8"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-form-title"
    >
      <div className="w-full max-w-2xl rounded-xl border border-white/10 bg-background shadow-2xl">
        <header className="flex items-start justify-between border-b border-white/[0.07] px-5 py-4">
          <div>
            <h2 id="payment-form-title" className="text-lg font-semibold text-foreground">
              Record Payment
            </h2>
            <p className="mt-1 text-sm text-muted">
              FB Name: <span className="font-medium text-pink-light">{fbName || "Not provided"}</span>
              {combined ? (
                <span className="ml-2 rounded-full border border-sky-400/25 bg-sky-400/10 px-2 py-0.5 text-[11px] font-semibold text-sky-200">
                  Combined invoice · {group?.entryCount} entries
                </span>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close payment form"
            onClick={onClose}
            className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </header>

        {!group && !loadError ? (
          <div className="flex items-center justify-center gap-2 px-5 py-10 text-sm text-muted">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden />
            Loading the invoice balance…
          </div>
        ) : loadError ? (
          <div className="space-y-4 px-5 py-5">
            <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
              {loadError}
            </p>
            <div className="flex justify-end">
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 border-b border-white/[0.07] bg-white/[0.02] px-5 py-4 sm:grid-cols-3">
              <PaymentMetric label={combined ? "Invoice total" : "Reservation total"} value={total} />
              <PaymentMetric label="Current total paid" value={paid} />
              <PaymentMetric label={combined ? "Invoice balance" : "Current remaining balance"} value={balance} emphasis />
            </div>

            <form onSubmit={handleSubmit} className="space-y-5 px-5 py-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="payment-amount">Payment amount *</Label>
                  <Input
                    id="payment-amount"
                    type="number"
                    min="0"
                    max={balance}
                    step="0.01"
                    required
                    value={amount}
                    onChange={(event) => {
                      setAmount(event.target.value);
                      setError(null);
                    }}
                    placeholder="0.00"
                  />
                  {balance > 0 ? (
                    <button
                      type="button"
                      onClick={() => setAmount(String(balance))}
                      className="mt-1 text-xs text-sky-300 underline-offset-2 hover:underline"
                    >
                      Pay the full {combined ? "invoice " : ""}balance ({formatCurrency(balance)})
                    </button>
                  ) : null}
                </div>

                <div>
                  <Label htmlFor="payment-method">Payment method *</Label>
                  <select
                    id="payment-method"
                    required
                    value={method}
                    onChange={(event) => {
                      setMethod(event.target.value);
                      setError(null);
                    }}
                    className={fieldClass}
                  >
                    <option value="" disabled>
                      Select payment method
                    </option>
                    {PAYMENT_METHODS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <Label htmlFor="payment-reference">Reference number</Label>
                  <Input
                    id="payment-reference"
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                    placeholder="Optional transaction/reference number"
                  />
                </div>

                <div className="sm:col-span-2">
                  <Label htmlFor="payment-notes">Payment notes</Label>
                  <textarea
                    id="payment-notes"
                    rows={3}
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    placeholder="Optional notes"
                    className="mt-1 w-full resize-y rounded-lg border border-white/10 bg-background/55 px-3 py-2 text-sm text-foreground shadow-inner shadow-black/5 transition-all duration-200 hover:border-white/20 focus:border-primary focus:bg-background/80 focus:ring-4 focus:ring-primary/10"
                  />
                </div>
              </div>

              {error ? (
                <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
                  {error}
                </p>
              ) : null}

              <div className="flex justify-end gap-3 border-t border-white/[0.07] pt-4">
                <Button variant="secondary" onClick={onClose} disabled={isPending}>
                  Cancel
                </Button>
                <Button type="submit" disabled={isPending || !method || !amount || balance <= 0}>
                  {isPending ? "Recording…" : "Record Payment"}
                </Button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

function PaymentMetric({
  label,
  value,
  emphasis = false,
}: {
  label: string;
  value: number;
  emphasis?: boolean;
}) {
  return (
    <div className="rounded-lg border border-white/[0.07] bg-background px-3 py-3">
      <p className="text-xs font-semibold uppercase tracking-wider text-muted">{label}</p>
      <p className={`mt-1 text-lg font-bold tabular-nums ${emphasis ? "text-pink-light" : "text-foreground"}`}>
        {formatCurrency(value)}
      </p>
    </div>
  );
}
