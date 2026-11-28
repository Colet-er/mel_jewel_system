"use client";

import { useRef, useState, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { CheckCircle2, ClipboardList, Truck, X } from "lucide-react";
import {
  bookOrders,
  claimBranchCollect,
  shipOrders,
  type WorkflowResult,
} from "@/app/(dashboard)/orders/workflow-actions";
import { formatCurrency } from "@/lib/utils/format";
import { Button } from "@/components/ui/button";
import { FieldValue, Input, Label } from "@/components/ui/input";

/** Another entry of the same customer that can go in the same step (same parcel). */
export interface RelatedEntry {
  id: string;
  /** e.g. "[R001] Moissanite Ring" */
  label: string;
  /** e.g. "Order 2026-112803 · ₱500.00" */
  detail: string;
}

function DialogShell({
  title,
  subtitle,
  onClose,
  busy,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-card shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
          <div>
            <h2 className="text-sm font-bold uppercase tracking-[0.14em] text-foreground">{title}</h2>
            {subtitle ? <p className="mt-1 text-xs text-muted">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="rounded-lg p-2 text-muted transition-colors hover:bg-elevated hover:text-foreground disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </header>
        <div className="px-5 py-5">{children}</div>
      </div>
    </div>,
    document.body
  );
}

function ReadOnlyField({ label, value, tone }: { label: string; value: string; tone: "fb" | "shipping" }) {
  return (
    <FieldValue label={label} tone={tone}>
      <span className="block rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2 font-semibold">{value || "—"}</span>
    </FieldValue>
  );
}

/** Checklist of the customer's other entries that belong in the same step. */
function RelatedEntries({
  entries,
  selected,
  onToggle,
  verb,
  disabled,
}: {
  entries: RelatedEntry[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  verb: string;
  disabled: boolean;
}) {
  if (entries.length === 0) return null;
  return (
    <fieldset className="rounded-lg border border-white/[0.07] bg-white/[0.015] p-3">
      <legend className="px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
        Same parcel — also {verb} ({selected.size} of {entries.length})
      </legend>
      <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
        {entries.map((entry) => (
          <li key={entry.id}>
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={selected.has(entry.id)}
                disabled={disabled}
                onChange={() => onToggle(entry.id)}
              />
              <span className="min-w-0">
                <span className="block break-words text-foreground">{entry.label}</span>
                <span className="text-xs text-muted">{entry.detail}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

function useSubmitOnce() {
  const [isPending, startTransition] = useTransition();
  const inFlight = useRef(false);
  function submit(run: () => Promise<void>) {
    if (inFlight.current || isPending) return;
    inFlight.current = true;
    startTransition(async () => {
      try {
        await run();
      } finally {
        inFlight.current = false;
      }
    });
  }
  return { isPending, submit };
}

function ResultError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
      {message}
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* BOOK                                                                */
/* ------------------------------------------------------------------ */

export function BookingDialog({
  orderId,
  fbName,
  related = [],
  again = false,
  returnTo,
  onClose,
  onDone,
}: {
  orderId: string;
  fbName: string;
  /** Other bookable entries of this customer (pre-selected; same LBC booking). */
  related?: RelatedEntry[];
  again?: boolean;
  /** Page to go back to after a successful booking (the result is shown there). */
  returnTo?: string;
  onClose: () => void;
  onDone?: (message: string) => void;
}) {
  const router = useRouter();
  const [reference, setReference] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(related.map((entry) => entry.id)));
  const [error, setError] = useState<string | null>(null);
  const { isPending, submit } = useSubmitOnce();

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reference.trim()) {
      setError("Enter the Booking Reference Number from LBC.");
      return;
    }
    submit(async () => {
      const result: WorkflowResult = await bookOrders([orderId, ...selected], reference);
      if (result.succeeded.length === 0) {
        setError(result.message);
        return;
      }
      onDone?.(result.message);
      if (result.failed.length > 0) {
        // Some entries were not booked: stay here so the reason can be read.
        router.refresh();
        setError(result.message);
        return;
      }
      if (returnTo) {
        router.push(`${returnTo}?notice=${encodeURIComponent(result.message)}`);
        return;
      }
      router.refresh();
      onClose();
    });
  }

  return (
    <DialogShell
      title="Booking Information"
      subtitle={again ? "Re-book this returned order after booking it again in LBC." : "Enter the reference number LBC gave you for this booking."}
      onClose={onClose}
      busy={isPending}
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        <ReadOnlyField label="FB Name" value={fbName} tone="fb" />
        <div>
          <Label htmlFor={`booking-ref-${orderId}`} tone="shipping">
            Booking Reference Number *
          </Label>
          <Input
            id={`booking-ref-${orderId}`}
            variant="filled"
            autoFocus
            required
            maxLength={100}
            value={reference}
            onChange={(event) => {
              setReference(event.target.value);
              setError(null);
            }}
            placeholder="e.g. LBC123456"
            autoComplete="off"
            hasError={Boolean(error) && !reference.trim()}
          />
          <p className="mt-1 text-xs text-muted">
            From the LBC booking system. This is not the tracking number or the claim code.
          </p>
        </div>
        <RelatedEntries
          entries={related}
          selected={selected}
          verb="book"
          disabled={isPending}
          onToggle={(id) =>
            setSelected((current) => {
              const next = new Set(current);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })
          }
        />
        <ResultError message={error} />
        <div className="flex justify-end gap-3 border-t border-white/[0.07] pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={isPending || !reference.trim()}>
            <ClipboardList className="h-4 w-4" aria-hidden />
            {isPending ? "Booking…" : "Book Order"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

/* ------------------------------------------------------------------ */
/* MARK AS SHIPPED                                                     */
/* ------------------------------------------------------------------ */

export function ShipmentDialog({
  orderId,
  fbName,
  bookingReference,
  related = [],
  onClose,
  onDone,
}: {
  orderId: string;
  fbName: string;
  bookingReference: string | null;
  /** Other booked entries with the same booking reference (pre-selected). */
  related?: RelatedEntry[];
  onClose: () => void;
  onDone?: (message: string) => void;
}) {
  const router = useRouter();
  const [tracking, setTracking] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(related.map((entry) => entry.id)));
  const [error, setError] = useState<string | null>(null);
  const { isPending, submit } = useSubmitOnce();

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tracking.trim()) {
      setError("Enter the Tracking Number.");
      return;
    }
    submit(async () => {
      const result = await shipOrders([orderId, ...selected], tracking);
      if (result.succeeded.length === 0) {
        setError(result.message);
        return;
      }
      onDone?.(result.message);
      router.refresh();
      if (result.failed.length > 0) setError(result.message);
      else onClose();
    });
  }

  return (
    <DialogShell title="Shipping Information" subtitle={`${fbName} · the order moves to Shipped.`} onClose={onClose} busy={isPending}>
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        <ReadOnlyField label="Booking Reference Number" value={bookingReference ?? ""} tone="shipping" />
        <div>
          <Label htmlFor={`tracking-${orderId}`} tone="shipping">
            Tracking Number *
          </Label>
          <Input
            id={`tracking-${orderId}`}
            variant="filled"
            autoFocus
            required
            maxLength={100}
            value={tracking}
            onChange={(event) => {
              setTracking(event.target.value);
              setError(null);
            }}
            placeholder="e.g. 1234 5678 9012"
            autoComplete="off"
            hasError={Boolean(error) && !tracking.trim()}
          />
          <p className="mt-1 text-xs text-muted">The courier&apos;s shipment tracking number. The booking reference stays unchanged.</p>
        </div>
        <RelatedEntries
          entries={related}
          selected={selected}
          verb="ship"
          disabled={isPending}
          onToggle={(id) =>
            setSelected((current) => {
              const next = new Set(current);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })
          }
        />
        <ResultError message={error} />
        <div className="flex justify-end gap-3 border-t border-white/[0.07] pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={isPending || !tracking.trim()}>
            <Truck className="h-4 w-4" aria-hidden />
            {isPending ? "Saving…" : "Confirm Shipment"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

/* ------------------------------------------------------------------ */
/* BRANCH COLLECT → CLAIMED                                            */
/* ------------------------------------------------------------------ */

export function ClaimDialog({
  orderId,
  fbName,
  balance,
  bookingReference,
  trackingNumber,
  onClose,
  onDone,
}: {
  orderId: string;
  fbName: string;
  balance: number;
  bookingReference: string | null;
  trackingNumber: string | null;
  onClose: () => void;
  onDone?: (message: string) => void;
}) {
  const router = useRouter();
  const [claimed, setClaimed] = useState(false);
  const [collected, setCollected] = useState(balance <= 0);
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { isPending, submit } = useSubmitOnce();
  const ready = claimed && collected;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) {
      setError("Confirm that the parcel was claimed and the balance was collected.");
      return;
    }
    submit(async () => {
      const result = await claimBranchCollect(orderId, Math.max(balance, 0), reference);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onDone?.(result.message);
      router.refresh();
      onClose();
    });
  }

  return (
    <DialogShell title="Claim Confirmation" subtitle={`${fbName} · moves to Completed.`} onClose={onClose} busy={isPending}>
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <ReadOnlyField label="Booking Ref No." value={bookingReference ?? ""} tone="shipping" />
          <ReadOnlyField label="Tracking No." value={trackingNumber ?? ""} tone="shipping" />
        </div>
        <FieldValue label="Balance to collect" tone={balance > 0 ? "balance" : "downpayment"}>
          <span className={`text-lg font-bold tabular-nums ${balance > 0 ? "text-amber-300" : "text-emerald-300"}`}>
            {formatCurrency(Math.max(balance, 0))}
          </span>
        </FieldValue>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={claimed} disabled={isPending} onChange={(e) => setClaimed(e.target.checked)} />
          The customer claimed the parcel at the branch.
        </label>
        {balance > 0 ? (
          <>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={collected} disabled={isPending} onChange={(e) => setCollected(e.target.checked)} />
              <span>
                The remaining balance of <strong>{formatCurrency(balance)}</strong> was collected. It is recorded as a COD payment.
              </span>
            </label>
            <div>
              <Label htmlFor={`claim-ref-${orderId}`} tone="payment">
                COD reference (optional)
              </Label>
              <Input
                id={`claim-ref-${orderId}`}
                variant="filled"
                maxLength={100}
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                autoComplete="off"
              />
            </div>
          </>
        ) : null}
        <ResultError message={error} />
        <div className="flex justify-end gap-3 border-t border-white/[0.07] pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={isPending || !ready}>
            <CheckCircle2 className="h-4 w-4" aria-hidden />
            {isPending ? "Saving…" : "Mark as Claimed"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

/* ------------------------------------------------------------------ */
/* Buttons that open the dialogs                                       */
/* ------------------------------------------------------------------ */

function useNotice() {
  const [notice, setNotice] = useState<string | null>(null);
  return { notice, setNotice };
}

export function BookButton(props: Omit<Parameters<typeof BookingDialog>[0], "onClose">) {
  const [open, setOpen] = useState(false);
  const { notice, setNotice } = useNotice();
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button size="sm" onClick={() => setOpen(true)}>
        <ClipboardList className="h-4 w-4" aria-hidden />
        {props.again ? "Book Again" : "Book"}
      </Button>
      {notice ? <span className="text-xs text-success">{notice}</span> : null}
      {open ? (
        <BookingDialog
          {...props}
          onClose={() => setOpen(false)}
          onDone={(message) => {
            setNotice(message);
            props.onDone?.(message);
          }}
        />
      ) : null}
    </span>
  );
}

export function ShipButton(props: Omit<Parameters<typeof ShipmentDialog>[0], "onClose">) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Truck className="h-4 w-4" aria-hidden />
        Mark as Shipped
      </Button>
      {open ? <ShipmentDialog {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function ClaimButton(props: Omit<Parameters<typeof ClaimDialog>[0], "onClose">) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <CheckCircle2 className="h-4 w-4" aria-hidden />
        Claimed
      </Button>
      {open ? <ClaimDialog {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* BOOK SELECTED (Paid page selection bar)                             */
/* ------------------------------------------------------------------ */

export interface BulkBookingEntry {
  id: string;
  fbName: string;
  /** e.g. item names, shown under the customer. */
  label: string;
}

/**
 * Books the selected entries. Each customer (FB Name) is one LBC booking, so
 * every customer gets its own required Booking Reference Number.
 */
export function BulkBookingDialog({
  entries,
  onClose,
  onDone,
}: {
  entries: BulkBookingEntry[];
  onClose: () => void;
  onDone: (result: { booked: number; failed: number; message: string }) => void;
}) {
  const router = useRouter();
  const groups = Array.from(
    entries.reduce((map, entry) => {
      const key = entry.fbName.trim().toLowerCase() || entry.id;
      const group = map.get(key) ?? { key, fbName: entry.fbName.trim() || "—", entries: [] as BulkBookingEntry[] };
      group.entries.push(entry);
      map.set(key, group);
      return map;
    }, new Map<string, { key: string; fbName: string; entries: BulkBookingEntry[] }>()).values()
  );
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const { isPending, submit } = useSubmitOnce();
  const missing = groups.filter((group) => !(refs[group.key] ?? "").trim());

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (missing.length > 0) {
      setError(`Enter the Booking Reference Number for ${missing.map((g) => g.fbName).join(", ")}.`);
      return;
    }
    submit(async () => {
      let booked = 0;
      const failures: string[] = [];
      for (const group of groups) {
        const result = await bookOrders(group.entries.map((entry) => entry.id), refs[group.key]);
        booked += result.succeeded.length;
        if (result.failed.length > 0 || result.succeeded.length === 0) failures.push(`${group.fbName}: ${result.message}`);
      }
      router.refresh();
      const message =
        failures.length === 0
          ? `Booked ${booked} entr${booked === 1 ? "y" : "ies"} for ${groups.length} customer${groups.length === 1 ? "" : "s"}.`
          : `Booked ${booked} entr${booked === 1 ? "y" : "ies"}. Not booked — ${failures.join(" · ")}`;
      onDone({ booked, failed: failures.length, message });
      if (failures.length > 0) setError(failures.join(" · "));
      else onClose();
    });
  }

  return (
    <DialogShell
      title="Booking Information"
      subtitle={`${entries.length} selected entr${entries.length === 1 ? "y" : "ies"} · one LBC booking per customer.`}
      onClose={onClose}
      busy={isPending}
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        <ul className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
          {groups.map((group, index) => (
            <li key={group.key} className="rounded-lg border border-white/[0.07] bg-white/[0.015] p-3">
              <ReadOnlyField label="FB Name" value={group.fbName} tone="fb" />
              <ul className="mt-2 space-y-0.5 text-xs text-muted">
                {group.entries.map((entry) => (
                  <li key={entry.id} className="break-words">
                    • {entry.label}
                  </li>
                ))}
              </ul>
              <div className="mt-3">
                <Label htmlFor={`bulk-ref-${group.key}`} tone="shipping">
                  Booking Reference Number *
                </Label>
                <Input
                  id={`bulk-ref-${group.key}`}
                  variant="filled"
                  autoFocus={index === 0}
                  required
                  maxLength={100}
                  value={refs[group.key] ?? ""}
                  onChange={(event) => {
                    setRefs((current) => ({ ...current, [group.key]: event.target.value }));
                    setError(null);
                  }}
                  placeholder="e.g. LBC123456"
                  autoComplete="off"
                />
              </div>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted">From the LBC booking system. This is not the tracking number or the claim code.</p>
        <ResultError message={error} />
        <div className="flex justify-end gap-3 border-t border-white/[0.07] pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={isPending || missing.length > 0}>
            <ClipboardList className="h-4 w-4" aria-hidden />
            {isPending ? "Booking…" : `Book ${entries.length} Order${entries.length === 1 ? "" : "s"}`}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
