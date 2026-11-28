"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Pencil, Trash2, X } from "lucide-react";
import type { Order } from "@/types";
import { deleteOrderItem, updateOrderItem } from "@/app/(dashboard)/orders/order-edit-actions";
import { formatCurrency } from "@/lib/utils/format";
import { lineTotal, validateOrderItemEdit } from "@/lib/utils/order-edit-validation";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils/cn";

type OrderLine = NonNullable<Order["items"]>[number];

interface Draft {
  itemCode: string;
  itemName: string;
  quantity: string;
  unitPrice: string;
}

/**
 * ITEMS section of View Order: CODE | ITEM | AMOUNT, with inline edit and
 * delete. Totals, balance, and paid/reserved state are recalculated by the
 * database (update_order_item / delete_order_item), then the page refreshes.
 */
export function OrderItemsEditor({
  items,
  editable,
  discount,
  shippingFee,
  onNotice,
}: {
  items: OrderLine[];
  /** False once the order is shipped/claimed/cancelled. */
  editable: boolean;
  discount: number;
  shippingFee: number;
  onNotice: (message: string, tone?: "success" | "error") => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const subtotal = Math.round(items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.unit_price), 0) * 100) / 100;

  function startEdit(item: OrderLine) {
    setEditingId(item.id);
    setError(null);
    setDraft({
      itemCode: item.product?.sku ?? "",
      itemName: item.product?.name ?? "",
      quantity: String(item.quantity),
      unitPrice: String(Number(item.unit_price)),
    });
  }

  function cancelEdit() {
    setEditingId(null);
    setDraft(null);
    setError(null);
  }

  function saveEdit(itemId: string) {
    if (!draft || isPending) return;
    const input = {
      itemCode: draft.itemCode,
      itemName: draft.itemName,
      quantity: Number(draft.quantity),
      unitPrice: Number(draft.unitPrice),
    };
    const validation = validateOrderItemEdit(input);
    if (validation) {
      setError(validation);
      return;
    }
    startTransition(async () => {
      const result = await updateOrderItem(itemId, input);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      cancelEdit();
      onNotice(
        `Item saved. New total ${formatCurrency(result.grandTotal)} · balance ${formatCurrency(result.remainingBalance)}.`
      );
      router.refresh();
    });
  }

  async function handleDelete(item: OrderLine) {
    if (isPending) return;
    const name = item.product?.name ?? "this item";
    const ok = await confirm({
      title: "Delete Item",
      description: `Remove “${name}” (${item.quantity} × ${formatCurrency(Number(item.unit_price))}) from this order? The order total and balance will be recalculated. This is recorded in the order history.`,
      confirmLabel: "Delete Item",
      variant: "danger",
    });
    if (!ok) return;
    startTransition(async () => {
      const result = await deleteOrderItem(item.id);
      if (!result.ok) {
        onNotice(result.message, "error");
        return;
      }
      onNotice(`Item removed. New total ${formatCurrency(result.grandTotal)} · balance ${formatCurrency(result.remainingBalance)}.`);
      router.refresh();
    });
  }

  const draftTotal =
    draft && Number.isFinite(Number(draft.quantity)) && Number.isFinite(Number(draft.unitPrice))
      ? lineTotal(Number(draft.quantity), Number(draft.unitPrice))
      : 0;

  return (
    <div className="rounded-lg border border-white/[0.07]">
      <table className="fit-table text-left text-sm">
        <thead>
          <tr className="border-b border-white/[0.07] bg-white/[0.025] text-[11px] font-semibold uppercase tracking-wider text-muted">
            <th scope="col" className="w-[24%] px-3 py-2.5">Code</th>
            <th scope="col" className="px-3 py-2.5">Item</th>
            <th scope="col" className="w-32 px-3 py-2.5 text-right">Amount</th>
            {editable ? <th scope="col" className="w-20 px-2 py-2.5 text-right"><span className="sr-only">Actions</span></th> : null}
          </tr>
        </thead>
        <tbody className="divide-y divide-white/[0.05]">
          {items.map((item) => {
            const amount = lineTotal(Number(item.quantity), Number(item.unit_price));
            if (editable && editingId === item.id && draft) {
              return (
                <tr key={item.id} className="bg-white/[0.03] align-top">
                  <td colSpan={4} className="px-3 py-3">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-12">
                      <label className="col-span-1 sm:col-span-3">
                        <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-zinc-300">Code</span>
                        <Input
                          variant="filled"
                          value={draft.itemCode}
                          onChange={(e) => setDraft({ ...draft, itemCode: e.target.value })}
                          placeholder="Optional"
                          autoComplete="off"
                        />
                      </label>
                      <label className="col-span-2 sm:col-span-5">
                        <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-zinc-300">Item description</span>
                        <Input
                          variant="filled"
                          value={draft.itemName}
                          onChange={(e) => setDraft({ ...draft, itemName: e.target.value })}
                          autoComplete="off"
                          autoFocus
                        />
                      </label>
                      <label className="sm:col-span-2">
                        <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-zinc-300">Qty</span>
                        <Input
                          variant="filled"
                          type="number"
                          min={1}
                          step={1}
                          value={draft.quantity}
                          onChange={(e) => setDraft({ ...draft, quantity: e.target.value })}
                        />
                      </label>
                      <label className="sm:col-span-2">
                        <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-emerald-300/85">Unit price</span>
                        <Input
                          variant="filled"
                          type="number"
                          min={0}
                          step="0.01"
                          value={draft.unitPrice}
                          onChange={(e) => setDraft({ ...draft, unitPrice: e.target.value })}
                        />
                      </label>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-muted">
                        Line total: <strong className="tabular-nums text-foreground">{formatCurrency(draftTotal)}</strong>
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={cancelEdit}
                          disabled={isPending}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-white/10 px-2.5 text-xs text-muted hover:text-foreground"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden /> Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => saveEdit(item.id)}
                          disabled={isPending}
                          className="inline-flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-60"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden /> {isPending ? "Saving…" : "Save"}
                        </button>
                      </div>
                    </div>
                    {error ? (
                      <p role="alert" className="mt-2 text-xs text-danger">
                        {error}
                      </p>
                    ) : null}
                  </td>
                </tr>
              );
            }
            return (
              <tr key={item.id} className="align-top">
                <td className="break-words px-3 py-2.5 font-mono text-xs uppercase text-zinc-300">{item.product?.sku || "—"}</td>
                <td className="px-3 py-2.5">
                  <p className="break-words font-medium uppercase text-foreground">{item.product?.name ?? "Item"}</p>
                  {Number(item.quantity) > 1 ? (
                    <p className="text-xs text-muted">
                      {item.quantity} × {formatCurrency(Number(item.unit_price))}
                    </p>
                  ) : null}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums">{formatCurrency(amount)}</td>
                {editable ? (
                  <td className="whitespace-nowrap px-2 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => startEdit(item)}
                      disabled={isPending || editingId !== null}
                      className="rounded-md p-1.5 text-muted transition-colors hover:bg-white/[0.06] hover:text-foreground disabled:opacity-40"
                      aria-label={`Edit ${item.product?.name ?? "item"}`}
                      title="Edit item"
                    >
                      <Pencil className="h-4 w-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(item)}
                      disabled={isPending || editingId !== null || items.length <= 1}
                      className="rounded-md p-1.5 text-danger/80 transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-30"
                      aria-label={`Delete ${item.product?.name ?? "item"}`}
                      title={items.length <= 1 ? "An order must keep at least one item" : "Delete item"}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
        <tfoot className="border-t border-white/[0.07] text-sm">
          <TotalRow label="Items subtotal" value={formatCurrency(subtotal)} editable={editable} />
          {discount > 0 ? <TotalRow label="Discount" value={`−${formatCurrency(discount)}`} editable={editable} /> : null}
          {shippingFee > 0 ? <TotalRow label="Shipping fee" value={formatCurrency(shippingFee)} editable={editable} /> : null}
          <TotalRow
            label="Total amount"
            value={formatCurrency(Math.round((subtotal - discount + shippingFee) * 100) / 100)}
            editable={editable}
            strong
          />
        </tfoot>
      </table>
    </div>
  );
}

function TotalRow({ label, value, editable, strong }: { label: string; value: string; editable: boolean; strong?: boolean }) {
  return (
    <tr>
      <td colSpan={2} className={cn("px-3 py-1.5 text-right text-xs uppercase tracking-wider", strong ? "font-bold text-foreground" : "text-muted")}>
        {label}
      </td>
      <td className={cn("whitespace-nowrap px-3 py-1.5 text-right tabular-nums", strong ? "text-base font-bold text-pink-light" : "font-medium")}>
        {value}
      </td>
      {editable ? <td /> : null}
    </tr>
  );
}
