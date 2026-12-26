/** Normalised FB Name used to group rows of the same customer ("" = no grouping). */
export function fbNameKey(fbName: string | null | undefined): string {
  const key = (fbName ?? "").trim().toLowerCase();
  return key === "—" ? "" : key;
}

/** Ids sharing `id`'s group (by `groupOf`), or just `id` when it has no group. */
export function groupIdsOf(id: string, ids: string[], groupOf: Record<string, string>): string[] {
  const key = groupOf[id];
  if (!key) return [id];
  return ids.filter((other) => groupOf[other] === key);
}
