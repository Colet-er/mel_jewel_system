/**
 * Flat item rows for the order tables: ONE ITEM = ONE ROW.
 *
 * Every item becomes its own table row that repeats its order's identity
 * (date, FB Name, type, …). Nothing is grouped by FB Name, customer, or item
 * name, and no cells are merged. Order-level money (downpayment, balance,
 * totals) belongs to the order, not the item, so it is flagged to be shown on
 * the order's first displayed row only and is never counted per item.
 */

export interface FlatItem {
  code: string | null;
  name: string;
  quantity: number;
  /** quantity × unit price of this item. */
  amount: number;
}

export interface FlatItemRow<O> {
  /** Unique React key. */
  key: string;
  order: O;
  item: FlatItem;
  /** 1-based position of the item within its order, and how many items the order has. */
  itemNumber: number;
  itemCount: number;
  /** True on the first displayed row of each order: show order-level money here only. */
  firstOfOrder: boolean;
}

export function flattenOrderItems<O extends { id: string }>(
  orders: O[],
  itemsOf: (order: O) => FlatItem[]
): FlatItemRow<O>[] {
  const rows: FlatItemRow<O>[] = [];
  for (const order of orders) {
    const items = itemsOf(order);
    items.forEach((item, index) => {
      rows.push({
        key: `${order.id}:${index}`,
        order,
        item,
        itemNumber: index + 1,
        itemCount: items.length,
        firstOfOrder: false,
      });
    });
  }
  return markFirstOfOrder(rows);
}

/** Re-marks firstOfOrder after any re-ordering (e.g. sorting by item). */
export function markFirstOfOrder<O extends { id: string }>(rows: FlatItemRow<O>[]): FlatItemRow<O>[] {
  const seen = new Set<string>();
  return rows.map((row) => {
    const firstOfOrder = !seen.has(row.order.id);
    seen.add(row.order.id);
    return firstOfOrder === row.firstOfOrder ? row : { ...row, firstOfOrder };
  });
}

/** Sum of an order-level amount, counted once per order however many item rows it has. */
export function sumOncePerOrder<O extends { id: string }>(rows: FlatItemRow<O>[], amountOf: (order: O) => number): number {
  const seen = new Set<string>();
  let total = 0;
  for (const row of rows) {
    if (seen.has(row.order.id)) continue;
    seen.add(row.order.id);
    total += amountOf(row.order);
  }
  return Math.round(total * 100) / 100;
}
