/**
 * How one payment for a combined invoice is split over its entries. Mirrors
 * record_group_payment (migration 0037), which is authoritative: entries that
 * still owe money are paid oldest first, each at most up to its own balance.
 */

export interface AllocationEntry {
  id: string;
  balance: number;
}

export interface Allocation {
  id: string;
  amount: number;
  /** Balance of the entry after this payment. */
  balanceAfter: number;
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** `entries` must already be in invoice order (oldest first). */
export function allocatePayment(entries: AllocationEntry[], amount: number): Allocation[] {
  let left = round2(Math.max(0, Number.isFinite(amount) ? amount : 0));
  const result: Allocation[] = [];
  for (const entry of entries) {
    if (left <= 0) break;
    const balance = round2(Math.max(0, entry.balance));
    if (balance <= 0) continue;
    const share = round2(Math.min(left, balance));
    left = round2(left - share);
    result.push({ id: entry.id, amount: share, balanceAfter: round2(balance - share) });
  }
  return result;
}

export function combinedBalance(entries: AllocationEntry[]): number {
  return round2(entries.reduce((sum, entry) => sum + Math.max(0, entry.balance), 0));
}
