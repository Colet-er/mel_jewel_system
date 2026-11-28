"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setOrderDeliveryStatus } from "@/app/(dashboard)/orders/reserved/actions";
import { completeOrder, moveToBranchCollect } from "@/app/(dashboard)/orders/workflow-actions";
import { formatCurrency } from "@/lib/utils/format";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  DELIVERY_STATUSES,
  DELIVERY_STATUS_CONFIG,
  isDeliveryStatus,
} from "@/lib/utils/delivery-status";
import { cn } from "@/lib/utils/cn";

/**
 * Statuses no longer offered in the picker. RTO is set from the Manage menu,
 * and Full Paid is already shown by the payment state. Orders already marked
 * with one of these still show it as their current value.
 */
const RETIRED_CHOICES = ["rto", "full_paid"] as const;

/**
 * On the Shipped page the order is already shipped, and Branch Collect is a
 * stage (it moves the order to its own page), so neither is offered as a label.
 */
const SHIPPED_PAGE_HIDDEN = ["shipped", "branch_collect"] as const;

const MOVE_COMPLETED = "__move_completed";
const MOVE_BRANCH_COLLECT = "__move_branch_collect";

function isRetiredChoice(status: string): boolean {
  return (RETIRED_CHOICES as readonly string[]).includes(status);
}

const chipBase =
  "inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold tracking-wide";

/** Read-only delivery chip (or a muted dash when unset). */
export function DeliveryStatusChip({ value }: { value: string | null | undefined }) {
  if (!isDeliveryStatus(value)) return <span className="text-muted">—</span>;
  const config = DELIVERY_STATUS_CONFIG[value];
  return <span className={cn(chipBase, config.className)}>{config.label}</span>;
}

/**
 * Delivery-status chip that doubles as a dropdown. Picking a value saves it
 * immediately; it is a label only and never moves the order to another page.
 */
export function DeliveryStatusSelect({
  orderId,
  value,
  stageMoves,
}: {
  orderId: string;
  value: string | null | undefined;
  /**
   * Shipped page: also offer the next stage. COMPLETED needs a zero balance and
   * BRANCH COLLECT an outstanding one (the database enforces both).
   */
  stageMoves?: { balance: number; fbName: string };
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [current, setCurrent] = useState<string>(isDeliveryStatus(value) ? value : "");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const config = isDeliveryStatus(current) ? DELIVERY_STATUS_CONFIG[current] : null;

  async function handleMove(move: string) {
    if (!stageMoves) return;
    const toCompleted = move === MOVE_COMPLETED;
    const ok = await confirm({
      title: toCompleted ? "Mark as Completed" : "Move to Branch Collect",
      description: toCompleted
        ? `Mark ${stageMoves.fbName}'s fully paid order as Completed? It moves to the Completed page.`
        : `Move ${stageMoves.fbName}'s order to Branch Collect? The balance of ${formatCurrency(stageMoves.balance)} is collected when the parcel is claimed.`,
      confirmLabel: toCompleted ? "Mark as Completed" : "Move to Branch Collect",
      variant: "primary",
    });
    if (!ok) return;
    setError(null);
    startTransition(async () => {
      const result = toCompleted ? await completeOrder(orderId) : await moveToBranchCollect(orderId);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      router.refresh();
    });
  }

  function handleChange(next: string) {
    if (next === MOVE_COMPLETED || next === MOVE_BRANCH_COLLECT) {
      void handleMove(next);
      return;
    }
    const previous = current;
    setCurrent(next);
    setError(null);
    startTransition(async () => {
      const result = await setOrderDeliveryStatus(orderId, next);
      if (!result.ok) {
        setCurrent(previous);
        setError(result.message);
        return;
      }
      router.refresh();
    });
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <select
        value={current}
        disabled={isPending}
        onChange={(event) => handleChange(event.target.value)}
        aria-label="Delivery status"
        className={cn(
          chipBase,
          "cursor-pointer appearance-none border-0 pr-2.5 text-center uppercase focus:ring-2 focus:ring-primary/40 disabled:opacity-60",
          config ? config.className : "border border-dashed border-white/20 bg-transparent font-semibold text-muted"
        )}
      >
        <option value="" className="bg-card text-foreground">
          {current ? "Clear status" : "Set status"}
        </option>
        {DELIVERY_STATUSES.filter(
          (status) =>
            (!isRetiredChoice(status) || status === current) &&
            !(stageMoves && (SHIPPED_PAGE_HIDDEN as readonly string[]).includes(status))
        ).map((status) => (
          <option key={status} value={status} className="bg-card text-foreground">
            {DELIVERY_STATUS_CONFIG[status].label}
          </option>
        ))}
        {stageMoves ? (
          <optgroup label="Move to" className="bg-card text-foreground">
            <option value={MOVE_COMPLETED} disabled={stageMoves.balance > 0.005} className="bg-card text-foreground">
              {stageMoves.balance > 0.005 ? "COMPLETED (needs full payment)" : "COMPLETED"}
            </option>
            <option value={MOVE_BRANCH_COLLECT} disabled={stageMoves.balance <= 0.005} className="bg-card text-foreground">
              {stageMoves.balance <= 0.005 ? "BRANCH COLLECT (only with a balance)" : "BRANCH COLLECT"}
            </option>
          </optgroup>
        ) : null}
      </select>
      {error ? (
        <span role="alert" className="text-[11px] text-danger">
          {error}
        </span>
      ) : null}
    </span>
  );
}
