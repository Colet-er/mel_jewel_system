/**
 * Order line helpers shared by server queries and client components.
 *
 * Since migration 0033 every order line stores its own description/code
 * (item_name / item_code) and position (sort_order). Older code reads the
 * product embed for the name and code, so normalizeOrderItems() overlays the
 * line's own values onto `product` and sorts the lines. That keeps every
 * screen (tables, invoice, copy messages, exports) showing exactly what was
 * entered for that order even if the catalog product was renamed later.
 */

export interface RawOrderItem {
  id?: string;
  sort_order?: number | null;
  item_name?: string | null;
  item_code?: string | null;
  created_at?: string | null;
  product?: ({ name?: string | null; sku?: string | null } & Record<string, unknown>) | null;
}

export function normalizeOrderItems<T extends RawOrderItem>(items: T[] | null | undefined): T[] {
  if (!Array.isArray(items)) return [];
  const indexed = items.map((item, index) => ({ item, index }));
  indexed.sort((a, b) => {
    const left = a.item.sort_order ?? Number.MAX_SAFE_INTEGER;
    const right = b.item.sort_order ?? Number.MAX_SAFE_INTEGER;
    if (left !== right) return left - right;
    return a.index - b.index;
  });

  return indexed.map(({ item }) => {
    // Lines saved before 0033 (and not backfilled) have no snapshot.
    if (item.item_name == null) return item;
    const product = item.product ?? {};
    return {
      ...item,
      product: {
        ...product,
        name: item.item_name,
        sku: item.item_code ?? null,
      },
    };
  });
}

/** Applies normalizeOrderItems to every order in a list (mutation-free). */
export function normalizeOrdersItems<O extends { items?: RawOrderItem[] | null }>(orders: O[]): O[] {
  return orders.map((order) => normalizeOrderItem(order));
}

export function normalizeOrderItem<O extends { items?: RawOrderItem[] | null }>(order: O): O {
  if (!order || !Array.isArray(order.items)) return order;
  return { ...order, items: normalizeOrderItems(order.items) };
}

/** Returns a copy of the list with a new entry placed first (newest item on top). */
export function prependItem<T>(items: readonly T[], item: T): T[] {
  return [item, ...items];
}
