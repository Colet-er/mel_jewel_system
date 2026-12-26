"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import {
  Archive,
  BadgeCheck,
  Ban,
  MoreHorizontal,
  Pencil,
  X,
} from "lucide-react";
import type { OrderStatus, ReservationType } from "@/types";
import {
  archiveSelectedOrders,
  cancelSelectedOrders,
  type BulkActionResult,
} from "@/app/(dashboard)/orders/reserved/actions";
import { formatCurrency, formatDate, formatReservationType } from "@/lib/utils/format";
import { WithSourceBadge } from "@/components/orders/order-source-badge";
import { dbTypeToForm } from "@/lib/utils/reservation-type";
import { Button } from "@/components/ui/button";
import { SortHeaderButton } from "@/components/ui/sort-header";
import { sortRows, type SortDir } from "@/lib/utils/sort";
import { flattenOrderItems, markFirstOfOrder, type FlatItem } from "@/lib/utils/item-rows";
import { fbNameKey, groupIdsOf } from "@/lib/utils/fb-name-group";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  ReservationFormModal,
  type ReservationFormValues,
} from "@/components/orders/reservation-form";
import { PaymentFormModal } from "@/components/orders/payment-form";
import { FbNameInvoiceLink } from "@/components/orders/invoice-modal";

export interface ReservedRowItem {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  quantity: number;
  unitPrice: number;
}

export interface ReservedItemRow {
  id: string;
  createdAt: string;
  invoiceNumber: string;
  fbName: string;
  customerName: string;
  phone: string | null;
  address: string | null;
  itemName: string;
  items?: ReservedRowItem[];
  itemCode: string | null;
  category: string | null;
  qty: number;
  unitPrice: number;
  amount: number;
  discount: number;
  shippingFee: number;
  dpPaid: number;
  totalPaid: number;
  balance: number;
  status: OrderStatus;
  type: ReservationType;
  /** Live or Chat, when set. */
  source?: "live" | "chat" | null;
}

export interface ReservedSummary {
  totalReserve: number;
  amountToPay: number;
  totalDp: number;
  totalCod: number;
}

interface ReservedItemsTableProps {
  rows: ReservedItemRow[];
  summary: ReservedSummary;
  empty: React.ReactNode;
}

type ReservedSortKey = "createdAt" | "fbName" | "itemName";

const checkboxClass =
  "h-4 w-4 shrink-0 cursor-pointer appearance-none rounded border border-white/20 bg-background/60 transition-colors checked:border-primary checked:bg-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";

const headerCellClass =
  "px-2.5 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted sm:px-3.5 xl:px-4";

function toFormValues(row: ReservedItemRow): ReservationFormValues {
  const formItems = (row.items && row.items.length > 0)
    ? row.items.map((it, idx) => ({
        id: it.id || `row-item-${idx}`,
        itemCode: it.sku ?? "",
        itemName: it.name,
        category: it.category ?? "",
        quantity: String(it.quantity),
        price: String(it.unitPrice),
      }))
    : [
        {
          id: "row-item-1",
          itemCode: row.itemCode ?? "",
          itemName: row.itemName === "—" ? "" : row.itemName,
          category: row.category ?? "",
          quantity: String(row.qty > 0 ? row.qty : 1),
          price: String(row.unitPrice),
        },
      ];

  return {
    invoiceNumber: row.invoiceNumber,
    fbName: row.fbName === "—" ? "" : row.fbName,
    customerName: row.customerName === "—" ? "" : row.customerName,
    customerAddress: row.address ?? "",
    phone: row.phone ?? "",
    items: formItems,
    discount: String(row.discount),
    shippingFee: String(row.shippingFee ?? 0),
    downpayment: String(row.dpPaid),
    downpaymentMethod: "",
    type: dbTypeToForm(row.type),
    orderSource: row.source ?? "",
  };
}

function reservedItemsOf(row: ReservedItemRow): FlatItem[] {
  if (row.items && row.items.length > 0) {
    return row.items.map((item) => ({
      code: item.sku,
      name: item.name,
      quantity: item.quantity,
      amount: Math.round(item.quantity * item.unitPrice * 100) / 100,
    }));
  }
  return [{ code: row.itemCode, name: row.itemName, quantity: row.qty, amount: row.amount }];
}

export function ReservedItemsTable({ rows, summary, empty }: ReservedItemsTableProps) {
  const confirm = useConfirm();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [paymentRow, setPaymentRow] = useState<ReservedItemRow | null>(null);
  const headerCheckboxRef = useRef<HTMLInputElement>(null);

  const allSelected = rows.length > 0 && selected.size === rows.length;
  const someSelected = selected.size > 0 && selected.size < rows.length;

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  const [sort, setSort] = useState<{ key: ReservedSortKey; dir: SortDir }>({ key: "fbName", dir: "asc" });

  // ONE ITEM = ONE ROW: every item is its own row repeating its order's date,
  // FB Name, type, and Manage action. Nothing is grouped or merged.
  const itemRows = useMemo(() => {
    const byOrder =
      sort.key === "createdAt"
        ? sortRows(rows, (row) => row.createdAt, sort.dir)
        : sortRows(rows, (row) => row.fbName, sort.key === "fbName" ? sort.dir : "asc");
    const flat = flattenOrderItems(byOrder, reservedItemsOf);
    return sort.key === "itemName" ? markFirstOfOrder(sortRows(flat, (r) => r.item.name, sort.dir)) : flat;
  }, [rows, sort]);

  function toggleSort(key: ReservedSortKey) {
    setSort((current) =>
      current.key === key
        ? { key, dir: current.dir === "asc" ? "desc" : "asc" }
        : { key, dir: key === "createdAt" ? "desc" : "asc" }
    );
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)));
    setNotice(null);
  }

  // Selecting one FB Name selects every row of that same FB Name.
  const groupOf = useMemo(
    () => Object.fromEntries(rows.map((row) => [row.id, fbNameKey(row.fbName)])),
    [rows]
  );

  function toggleOne(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      const group = groupIdsOf(id, rows.map((row) => row.id), groupOf);
      if (next.has(id)) {
        group.forEach((member) => next.delete(member));
      } else {
        group.forEach((member) => next.add(member));
      }
      return next;
    });
    setNotice(null);
  }

  async function runBulkAction(
    title: string,
    confirmMessage: string,
    action: (ids: string[]) => Promise<BulkActionResult>,
    describe: (result: BulkActionResult) => string,
    variant: "primary" | "danger" = "primary"
  ) {
    const ids = Array.from(selected);
    if (ids.length === 0 || isPending) return;
    const ok = await confirm({
      title,
      description: confirmMessage.replace("{count}", String(ids.length)),
      confirmLabel: "Confirm",
      variant,
    });
    if (!ok) return;

    startTransition(async () => {
      try {
        const result = await action(ids);
        setSelected(new Set());
        setNotice(describe(result));
      } catch (error) {
        setNotice(
          error instanceof Error
            ? `Action failed: ${error.message}`
            : "Action failed. Please try again."
        );
      }
    });
  }

  function handleRecordPayment() {
    if (selected.size !== 1) {
      setNotice("Select exactly one reservation to record a payment.");
      return;
    }
    const row = rows.find((candidate) => selected.has(candidate.id));
    if (row) setPaymentRow(row);
  }

  function handleCancelSelected() {
    runBulkAction(
      "Cancel Reservations",
      `Cancel {count} reservation(s)? This cannot be undone.`,
      (ids) => cancelSelectedOrders(ids),
      (result) =>
        `Cancelled ${result.succeeded.length} reservation(s).` +
        (result.failed.length > 0 ? ` ${result.failed.length} could not be cancelled.` : ""),
      "danger"
    );
  }

  function handleDelete() {
    runBulkAction(
      "Archive Reservations",
      `Archive {count} reservation(s)? They will be removed from active lists but kept in the database for historical records.`,
      archiveSelectedOrders,
      (result) =>
        `Archived ${result.succeeded.length} reservation(s).` +
        (result.failed.length > 0
          ? ` ${result.failed.length} skipped (not permitted or already archived).`
          : ""),
      "danger"
    );
  }

  return (
    <div>
      {paymentRow ? (
        <PaymentFormModal
          reservation={paymentRow}
          onClose={() => setPaymentRow(null)}
          onSuccess={(msg) => {
            setSelected(new Set());
            setNotice(msg);
            setPaymentRow(null);
          }}
        />
      ) : null}

      {selected.size > 0 ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.07] bg-white/[0.03] px-5 py-3">
          <span className="text-sm text-muted">
            {selected.size} selected
          </span>
          <Button size="sm" variant="secondary" onClick={handleRecordPayment} disabled={isPending}>
            <BadgeCheck className="h-4 w-4" aria-hidden />
            Record Payment
          </Button>
          <Button size="sm" variant="danger" onClick={handleCancelSelected} disabled={isPending}>
            <Ban className="h-4 w-4" aria-hidden />
            Cancel Selected
          </Button>
          <Button size="sm" variant="danger" onClick={handleDelete} disabled={isPending}>
            <Archive className="h-4 w-4" aria-hidden />
            Delete
          </Button>
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            className="text-sm text-muted hover:text-foreground"
            disabled={isPending}
          >
            Clear selection
          </button>
        </div>
      ) : null}

      {notice ? (
        <div
          className="mx-4 my-3 flex items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-emerald-400"
          role="status"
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

      {rows.length === 0 ? (
        <>{empty}</>
      ) : (
        <div className="fit-wrap rounded-b-2xl">
          <table className="fit-table stack-960 text-left text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-white/[0.07] bg-white/[0.025]">
                <th scope="col" className="w-10 px-2.5 py-3 sm:px-3">
                  <input
                    ref={headerCheckboxRef}
                    type="checkbox"
                    aria-label="Select all visible reservations"
                    checked={allSelected}
                    onChange={toggleAll}
                    className={checkboxClass}
                  />
                </th>
                <th scope="col" className={`${headerCellClass} whitespace-nowrap`} aria-sort={sort.key === "createdAt" ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                  <SortHeaderButton label="Reserve Date" active={sort.key === "createdAt"} dir={sort.dir} onSort={() => toggleSort("createdAt")} />
                </th>
                <th scope="col" className={headerCellClass} aria-sort={sort.key === "fbName" ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                  <SortHeaderButton label="FB Name" active={sort.key === "fbName"} dir={sort.dir} onSort={() => toggleSort("fbName")} />
                </th>
                <th scope="col" className={headerCellClass} aria-sort={sort.key === "itemName" ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                  <SortHeaderButton label="Item" active={sort.key === "itemName"} dir={sort.dir} onSort={() => toggleSort("itemName")} />
                </th>
                <th scope="col" className={`${headerCellClass} text-right`}>Qty</th>
                <th scope="col" className={`${headerCellClass} text-right`}>Amount</th>
                <th scope="col" className={`${headerCellClass} text-right`}>DP</th>
                <th scope="col" className={`${headerCellClass} text-right`}>Balance</th>
                <th scope="col" className={`${headerCellClass} whitespace-nowrap`}>Order Type</th>
                <th scope="col" className={`${headerCellClass} text-right`}>Action</th>
              </tr>
            </thead>
            <tbody>
              {itemRows.map(({ key, order: row, item, itemNumber, itemCount, firstOfOrder }) => {
                const isSelected = selected.has(row.id);
                const cell = "px-2.5 py-3 align-middle sm:px-3.5 sm:py-3.5 xl:px-4";
                // Order-level money is shown on the order's first row only (never counted per item).
                const orderMoney = (value: number) =>
                  firstOfOrder ? (
                    formatCurrency(value)
                  ) : (
                    <span className="text-muted" title={`Same order as the row above (${itemCount} items) — shown once per order`}>
                      —
                    </span>
                  );
                return (
                  <tr
                    key={key}
                    className={`border-b border-white/[0.055] transition-colors hover:bg-primary/[0.045] ${isSelected ? "bg-primary/5" : ""}`}
                  >
                    <td className="px-2.5 py-3 align-middle sm:px-3 sm:py-3.5">
                      <input
                        type="checkbox"
                        aria-label={`Select ${row.fbName}'s order (item ${itemNumber} of ${itemCount})`}
                        checked={isSelected}
                        onChange={() => toggleOne(row.id)}
                        className={checkboxClass}
                      />
                    </td>
                    <td data-label="Reserve Date" className={`whitespace-nowrap ${cell}`}>
                      {formatDate(row.createdAt)}
                    </td>
                    <td data-label="FB Name" className={cell}>
                      <WithSourceBadge source={row.source}>
                        <FbNameInvoiceLink orderId={row.id} fbName={row.fbName} />
                      </WithSourceBadge>
                    </td>
                    <td data-label="Item" className={cell}>
                      <div className="max-w-[22rem] break-words" title={item.code ? `${item.code} · ${item.name}` : item.name}>
                        {item.code ? (
                          <span className="mr-1.5 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">{item.code}</span>
                        ) : null}
                        {item.name}
                      </div>
                    </td>
                    <td data-label="Qty" className={`text-right ${cell}`}>
                      {item.quantity.toLocaleString("en-US")}
                    </td>
                    <td data-label="Amount" className={`whitespace-nowrap text-right ${cell}`}>
                      {formatCurrency(item.amount)}
                    </td>
                    <td data-label="DP" className={`whitespace-nowrap text-right ${cell}`}>{orderMoney(row.dpPaid)}</td>
                    <td data-label="Balance" className={`whitespace-nowrap text-right ${cell}`}>{orderMoney(row.balance)}</td>
                    <td data-label="Order Type" className={`whitespace-nowrap ${cell}`}>
                      {formatReservationType(row.type)}
                    </td>
                    <td data-label="Action" className={`whitespace-nowrap text-right ${cell}`}>
                      <ManageMenu row={row} disabled={isPending} onNotice={setNotice} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-white/[0.07] bg-white/[0.02] text-sm font-semibold">
                <td colSpan={2} className="px-3 py-3 text-xs font-semibold uppercase tracking-wider text-muted">
                  Total Reserve: <span className="font-bold text-foreground ml-1">{summary.totalReserve.toLocaleString("en-US")}</span>
                </td>
                <td colSpan={2} className="px-3 py-3 text-right text-xs uppercase tracking-wider text-muted">
                  Amount to Pay
                </td>
                <td className="px-3 py-3 xl:px-4">{formatCurrency(summary.amountToPay)}</td>
                <td className="px-3 py-3 text-xs uppercase tracking-wider text-muted xl:px-4">
                  Total DP
                </td>
                <td className="px-3 py-3 xl:px-4">{formatCurrency(summary.totalDp)}</td>
                <td className="px-3 py-3 text-xs uppercase tracking-wider text-muted xl:px-4">Total COD</td>
                <td colSpan={2} className="px-3 py-3 xl:px-4">
                  {formatCurrency(summary.totalCod)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

function ManageMenu({
  row,
  disabled,
  onNotice,
}: {
  row: ReservedItemRow;
  disabled: boolean;
  onNotice?: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node) && buttonRef.current && !buttonRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    function handleScroll() {
      setOpen(false);
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open]);

  const itemClass =
    "flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-white/[0.05] hover:text-foreground";

  function handleToggle() {
    if (buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      setMenuPos({
        top: rect.bottom + 4,
        left: rect.left - 180 + rect.width,
      });
    }
    setOpen((current) => !current);
  }

  const confirm = useConfirm();
  const orderLabel = row.fbName && row.fbName !== "—" ? `${row.fbName}'s reservation` : "this reservation";

  function handleEdit() {
    setOpen(false);
    setShowEditModal(true);
  }

  function handlePayment() {
    setOpen(false);
    setShowPaymentModal(true);
  }

  async function handleCancel() {
    setOpen(false);
    const ok = await confirm({
      title: "Cancel Reservation",
      description: `Are you sure you want to cancel ${orderLabel}? This action cannot be undone.`,
      confirmLabel: "Cancel Reservation",
      variant: "danger",
    });
    if (!ok) return;

    cancelSelectedOrders([row.id])
      .then(() => onNotice?.(`${orderLabel.charAt(0).toUpperCase()}${orderLabel.slice(1)} has been cancelled.`))
      .catch((err) => console.error("Cancel failed:", err));
  }

  const menuContent = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Manage ${orderLabel}`}
      style={{ top: menuPos?.top, left: menuPos?.left }}
      className="fixed z-50 w-44 overflow-hidden rounded-lg border border-white/10 bg-background/95 py-1 shadow-2xl backdrop-blur-xl"
    >
      {row.status === "reserved" ? (
        <>
          <button role="menuitem" type="button" className={itemClass} onClick={handleEdit}>
            <Pencil className="h-4 w-4 text-muted" aria-hidden />
            Edit
          </button>
          <button role="menuitem" type="button" className={itemClass} onClick={handlePayment}>
            <BadgeCheck className="h-4 w-4 text-muted" aria-hidden />
            Record Payment
          </button>
          <button
            role="menuitem"
            type="button"
            className={`${itemClass} text-danger`}
            onClick={handleCancel}
          >
            <Ban className="h-4 w-4" aria-hidden />
            Cancel
          </button>
        </>
      ) : null}
    </div>
  );

  const editModal = showEditModal ? createPortal(
    <ReservationFormModal
      mode="edit"
      orderId={row.id}
      initial={toFormValues(row)}
      onClose={() => setShowEditModal(false)}
      onSuccess={(msg) => onNotice?.(msg)}
    />,
    document.body
  ) : null;

  const paymentModal = showPaymentModal ? createPortal(
    <PaymentFormModal
      reservation={{
        id: row.id,
        fbName: row.fbName,
        amount: row.amount,
        totalPaid: row.totalPaid,
        balance: row.balance,
      }}
      onClose={() => setShowPaymentModal(false)}
      onSuccess={(msg) => {
        setShowPaymentModal(false);
        onNotice?.(msg);
      }}
    />,
    document.body
  ) : null;

  return (
    <>
      <Button
        ref={buttonRef}
        size="sm"
        variant="secondary"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={handleToggle}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden />
        <span className="hidden xl:inline">Manage</span>
      </Button>
      {open && menuPos ? createPortal(menuContent, document.body) : null}
      {editModal}
      {paymentModal}
    </>
  );
}
